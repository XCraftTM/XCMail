use crate::i18n::tr;
use crate::html_sanitize::{decode_basic_entities, html_to_plain_text};
use crate::models::{ComposeRequest, MailAttachment, MailMessage};
use crate::oauth::GoogleAuth;
use base64::Engine;
use lettre::message::{Attachment, Mailbox, MultiPart, SinglePart};
use lettre::Message;
use reqwest::Client;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::Semaphore;

const GMAIL_ROOT: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
const GMAIL_UPLOAD_ROOT: &str = "https://gmail.googleapis.com/upload/gmail/v1/users/me";
const MAX_ATTACHMENT_BYTES: u64 = 25 * 1024 * 1024;
/// `mediaUpload.maxSize` of messages.send / drafts.create in Gmail's discovery document.
const MAX_UPLOAD_BYTES: u64 = 36_700_160;

pub struct GmailClient {
    http: Client,
    auth: Arc<GoogleAuth>,
}

impl GmailClient {
    pub fn new(http: Client, auth: Arc<GoogleAuth>) -> Self {
        Self { http, auth }
    }

    pub async fn get_profile(&self, account_id: &str) -> Result<(String, String), String> {
        let json = self.get_json(account_id, &format!("{GMAIL_ROOT}/profile")).await?;
        Ok((
            json["emailAddress"].as_str().unwrap_or("").to_string(),
            json["historyId"].as_str().unwrap_or("").to_string(),
        ))
    }

    /// Lists messages and fetches them. Messages that could not be fetched are left out
    /// (fine for searches; sync uses `list_message_ids` + `fetch_messages` to detect gaps).
    pub async fn list_messages(
        &self,
        account_id: &str,
        label_id: Option<&str>,
        query: Option<&str>,
        max_results: u32,
    ) -> Result<Vec<MailMessage>, String> {
        let ids = self.list_message_ids(account_id, label_id, query, max_results).await?;
        let (messages, _failed) = self.fetch_messages(account_id, ids).await;
        Ok(messages)
    }

    pub async fn list_message_ids(
        &self,
        account_id: &str,
        label_id: Option<&str>,
        query: Option<&str>,
        max_results: u32,
    ) -> Result<Vec<String>, String> {
        let mut url = format!("{GMAIL_ROOT}/messages?maxResults={}", max_results.clamp(1, 100));
        if let Some(l) = label_id {
            if !l.is_empty() {
                url.push_str("&labelIds=");
                url.push_str(&url::form_urlencoded::byte_serialize(l.as_bytes()).collect::<String>());
                // Gmail leaves spam and trash out of every listing unless asked for.
                if matches!(l, "SPAM" | "TRASH") {
                    url.push_str("&includeSpamTrash=true");
                }
            }
        }
        if let Some(q) = query {
            if !q.trim().is_empty() {
                url.push_str("&q=");
                url.push_str(&url::form_urlencoded::byte_serialize(q.trim().as_bytes()).collect::<String>());
            }
        }

        let list = self.get_json(account_id, &url).await?;
        Ok(list["messages"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .filter_map(|m| m["id"].as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default())
    }

    pub async fn get_message(&self, account_id: &str, message_id: &str) -> Result<Option<MailMessage>, String> {
        let url = format!("{GMAIL_ROOT}/messages/{}?format=full", encode_path(message_id));
        let resp = self
            .get_with_backoff(account_id, &url, "Gmail Fehler", "Gmail error")
            .await?;

        if resp.status().as_u16() == 404 {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(http_error("Gmail Fehler", "Gmail error", resp).await);
        }
        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        Ok(Some(parse_message(account_id, &json)))
    }

    pub async fn list_history(
        &self,
        account_id: &str,
        start_history_id: &str,
    ) -> Result<(String, Vec<String>, Vec<String>, Vec<String>, bool), String> {
        let mut added = HashSet::new();
        let mut deleted = HashSet::new();
        let mut changed = HashSet::new();
        let mut latest = start_history_id.to_string();
        let mut page_token: Option<String> = None;

        loop {
            let mut url = format!("{GMAIL_ROOT}/history?startHistoryId={start_history_id}&maxResults=100");
            if let Some(ref pt) = page_token {
                url.push_str("&pageToken=");
                url.push_str(&encode_path(pt));
            }
            let resp = self.get_with_backoff(account_id, &url, "Gmail History Fehler", "Gmail history error").await?;
            if resp.status().as_u16() == 404 {
                return Ok((start_history_id.to_string(), vec![], vec![], vec![], true));
            }
            if !resp.status().is_success() {
                return Err(http_error("Gmail History Fehler", "Gmail history error", resp).await);
            }
            let json: Value = resp.json().await.map_err(|e| e.to_string())?;
            if let Some(hid) = json["historyId"].as_str() {
                latest = hid.to_string();
            }

            if let Some(entries) = json["history"].as_array() {
                for entry in entries {
                    for m in entry["messagesAdded"].as_array().into_iter().flatten() {
                        if let Some(id) = m["message"]["id"].as_str() {
                            added.insert(id.to_string());
                        }
                    }
                    for m in entry["messagesDeleted"].as_array().into_iter().flatten() {
                        if let Some(id) = m["message"]["id"].as_str() {
                            deleted.insert(id.to_string());
                        }
                    }
                    for key in ["labelsAdded", "labelsRemoved"] {
                        for m in entry[key].as_array().into_iter().flatten() {
                            if let Some(id) = m["message"]["id"].as_str() {
                                changed.insert(id.to_string());
                            }
                        }
                    }
                }
            }

            page_token = json["nextPageToken"].as_str().map(|s| s.to_string());
            if page_token.is_none() {
                break;
            }
        }

        let added_vec: Vec<String> = added.difference(&deleted).cloned().collect();
        let changed_vec: Vec<String> = changed
            .difference(&deleted)
            .filter(|id| !added.contains(*id))
            .cloned()
            .collect();
        let deleted_vec: Vec<String> = deleted.into_iter().collect();

        Ok((latest, added_vec, deleted_vec, changed_vec, false))
    }

    pub async fn modify_labels(
        &self,
        account_id: &str,
        message_id: &str,
        add: &[&str],
        remove: &[&str],
    ) -> Result<(), String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .post(format!("{GMAIL_ROOT}/messages/{}/modify", encode_path(message_id)))
            .bearer_auth(token)
            .json(&json!({ "addLabelIds": add, "removeLabelIds": remove }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(http_error("Label-Änderung fehlgeschlagen", "Changing labels failed", resp).await);
        }
        Ok(())
    }

    pub async fn trash_message(&self, account_id: &str, message_id: &str) -> Result<(), String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .post(format!("{GMAIL_ROOT}/messages/{}/trash", encode_path(message_id)))
            .bearer_auth(token)
            .json(&json!({}))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(http_error("Löschen fehlgeschlagen", "Deleting failed", resp).await);
        }
        Ok(())
    }

    pub async fn download_attachment(
        &self,
        account_id: &str,
        message_id: &str,
        attachment_id: &str,
    ) -> Result<Vec<u8>, String> {
        let json = self
            .get_json(
                account_id,
                &format!(
                    "{GMAIL_ROOT}/messages/{}/attachments/{}",
                    encode_path(message_id),
                    encode_path(attachment_id)
                ),
            )
            .await?;
        let data = json["data"].as_str().unwrap_or("");
        decode_base64url(data)
    }

    /// The complete RFC 822 source of a message as Gmail stores it ("Original anzeigen").
    pub async fn get_raw_message(&self, account_id: &str, message_id: &str) -> Result<Vec<u8>, String> {
        let json = self
            .get_json(
                account_id,
                &format!("{GMAIL_ROOT}/messages/{}?format=raw", encode_path(message_id)),
            )
            .await?;
        let raw = json["raw"]
            .as_str()
            .ok_or_else(|| tr("Gmail hat keinen Quelltext geliefert.", "Gmail didn't return the message source."))?;
        decode_base64url(raw)
    }

    /// Sends a message through the media upload endpoint (raw RFC 822 bytes instead of a
    /// base64 string inside JSON), which accepts messages up to 35 MiB. The JSON endpoint
    /// rejects requests above a few MB, although attachments of up to 25 MiB are allowed.
    pub async fn send_message(&self, from_email: &str, from_name: &str, req: &ComposeRequest) -> Result<String, String> {
        let raw = build_mime_blocking(from_email, from_name, req.clone()).await?;
        // `threadId` must be in the metadata part for a reply to stay in its conversation.
        let metadata = match req.thread_id.as_deref().filter(|t| !t.is_empty()) {
            Some(tid) => json!({ "threadId": tid }),
            None => json!({}),
        };
        let resp = self
            .upload_message(&req.account_id, &format!("{GMAIL_UPLOAD_ROOT}/messages/send"), &metadata, raw)
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("{} ({status}): {text}", tr("Senden fehlgeschlagen", "Sending failed")));
        }
        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        Ok(json["id"].as_str().unwrap_or("").to_string())
    }

    pub async fn create_draft(&self, from_email: &str, from_name: &str, req: &ComposeRequest) -> Result<String, String> {
        let mut draft_req = req.clone();
        if draft_req.to.trim().is_empty() && draft_req.cc.as_deref().unwrap_or("").trim().is_empty() && draft_req.bcc.as_deref().unwrap_or("").trim().is_empty() {
            // Allow saving drafts without a recipient yet by using sender as placeholder only if needed
            draft_req.to = from_email.to_string();
        }
        let raw = build_mime_blocking(from_email, from_name, draft_req).await?;
        let metadata = match req.thread_id.as_deref().filter(|t| !t.is_empty()) {
            Some(tid) => json!({ "message": { "threadId": tid } }),
            None => json!({ "message": {} }),
        };
        let resp = self
            .upload_message(&req.account_id, &format!("{GMAIL_UPLOAD_ROOT}/drafts"), &metadata, raw)
            .await?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("{} ({status}): {text}", tr("Entwurf speichern fehlgeschlagen", "Saving the draft failed")));
        }
        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        Ok(json["message"]["id"].as_str().unwrap_or("").to_string())
    }

    /// Posts JSON metadata plus the raw message as one `multipart/related` upload
    /// (`uploadType=multipart`, media part `message/rfc822`).
    async fn upload_message(
        &self,
        account_id: &str,
        url: &str,
        metadata: &Value,
        raw: Vec<u8>,
    ) -> Result<reqwest::Response, String> {
        if raw.len() as u64 > MAX_UPLOAD_BYTES {
            return Err(tr(
                "Die Nachricht ist zu groß (Gmail erlaubt höchstens 35 MiB inklusive Anhängen).",
                "The message is too large (Gmail allows at most 35 MiB including attachments).",
            ));
        }
        let size = raw.len() as u64;
        let (content_type, body) = multipart_related_body(metadata, raw);
        let token = self.auth.get_valid_access_token(account_id).await?;
        self.http
            .post(format!("{url}?uploadType=multipart"))
            .bearer_auth(token)
            .header(reqwest::header::CONTENT_TYPE, content_type)
            .body(body)
            // The shared client's 30 s limit is too short for a 30 MB upload on a slow line:
            // allow 60 s plus one second per 64 KiB.
            .timeout(std::time::Duration::from_secs(60 + size / (64 * 1024)))
            .send()
            .await
            .map_err(|e| e.to_string())
    }

    /// Fetches messages concurrently (max 6 in flight). Messages that fail (rate limit,
    /// 5xx, timeout) are retried once after a short pause. Returns the fetched messages and
    /// the IDs that still failed. Messages that no longer exist (404) count as done, not failed.
    pub async fn fetch_messages(&self, account_id: &str, ids: Vec<String>) -> (Vec<MailMessage>, Vec<String>) {
        self.fetch_with_retry(account_id, ids, |client, acc, id| async move {
            client.get_message(&acc, &id).await
        })
        .await
    }

    /// Current label IDs of a message (`format=minimal`, no body); None if it no longer exists.
    pub async fn get_message_labels(&self, account_id: &str, message_id: &str) -> Result<Option<Vec<String>>, String> {
        let url = format!("{GMAIL_ROOT}/messages/{}?format=minimal", encode_path(message_id));
        let resp = self
            .get_with_backoff(account_id, &url, "Gmail Fehler", "Gmail error")
            .await?;
        if resp.status().as_u16() == 404 {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(http_error("Gmail Fehler", "Gmail error", resp).await);
        }
        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        Ok(Some(
            json["labelIds"]
                .as_array()
                .map(|arr| arr.iter().filter_map(|l| l.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default(),
        ))
    }

    /// Like `fetch_messages`, but only the label sets: (message id, label IDs).
    pub async fn fetch_label_sets(
        &self,
        account_id: &str,
        ids: Vec<String>,
    ) -> (Vec<(String, Vec<String>)>, Vec<String>) {
        self.fetch_with_retry(account_id, ids, |client, acc, id| async move {
            client
                .get_message_labels(&acc, &id)
                .await
                .map(|labels| labels.map(|l| (id, l)))
        })
        .await
    }

    /// Runs `fetch` for every ID (max 6 in flight) and retries the failed ones once after a
    /// short pause. `Ok(None)` means the item no longer exists and counts as done.
    async fn fetch_with_retry<T, F, Fut>(&self, account_id: &str, ids: Vec<String>, fetch: F) -> (Vec<T>, Vec<String>)
    where
        T: Send + 'static,
        F: Fn(GmailClient, String, String) -> Fut,
        Fut: std::future::Future<Output = Result<Option<T>, String>> + Send + 'static,
    {
        if ids.is_empty() {
            return (Vec::new(), Vec::new());
        }
        let (mut items, failed) = self.fetch_concurrently(account_id, ids, &fetch).await;
        if failed.is_empty() {
            return (items, failed);
        }
        tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
        let (retried, still_failed) = self.fetch_concurrently(account_id, failed, &fetch).await;
        items.extend(retried);
        (items, still_failed)
    }

    async fn fetch_concurrently<T, F, Fut>(&self, account_id: &str, ids: Vec<String>, fetch: &F) -> (Vec<T>, Vec<String>)
    where
        T: Send + 'static,
        F: Fn(GmailClient, String, String) -> Fut,
        Fut: std::future::Future<Output = Result<Option<T>, String>> + Send + 'static,
    {
        let sem = Arc::new(Semaphore::new(6));
        let mut handles = Vec::with_capacity(ids.len());

        for id in ids {
            let sem = sem.clone();
            let client = GmailClient {
                http: self.http.clone(),
                auth: self.auth.clone(),
            };
            // Futures are lazy: nothing is sent before the permit is acquired below.
            let fut = fetch(client, account_id.to_string(), id.clone());
            handles.push(tokio::spawn(async move {
                let Ok(_permit) = sem.acquire_owned().await else {
                    return (id, Err("Semaphore geschlossen".to_string()));
                };
                (id, fut.await)
            }));
        }

        let mut items = Vec::new();
        let mut failed = Vec::new();
        for h in handles {
            match h.await {
                Ok((_, Ok(Some(item)))) => items.push(item),
                Ok((_, Ok(None))) => {} // deleted on the server meanwhile
                Ok((id, Err(_))) => failed.push(id),
                Err(_) => {} // task panicked; its id is unknown here
            }
        }
        (items, failed)
    }

    pub async fn modify_thread_labels(
        &self,
        account_id: &str,
        thread_id: &str,
        add: &[&str],
        remove: &[&str],
    ) -> Result<(), String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .post(format!("{GMAIL_ROOT}/threads/{}/modify", encode_path(thread_id)))
            .bearer_auth(token)
            .json(&json!({ "addLabelIds": add, "removeLabelIds": remove }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(http_error("Label-Änderung fehlgeschlagen", "Changing labels failed", resp).await);
        }
        Ok(())
    }

    pub async fn trash_thread(&self, account_id: &str, thread_id: &str) -> Result<(), String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .post(format!("{GMAIL_ROOT}/threads/{}/trash", encode_path(thread_id)))
            .bearer_auth(token)
            .json(&json!({}))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(http_error("Löschen fehlgeschlagen", "Deleting failed", resp).await);
        }
        Ok(())
    }

    pub async fn untrash_thread(&self, account_id: &str, thread_id: &str) -> Result<(), String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .post(format!("{GMAIL_ROOT}/threads/{}/untrash", encode_path(thread_id)))
            .bearer_auth(token)
            .json(&json!({}))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(http_error("Wiederherstellen fehlgeschlagen", "Restoring failed", resp).await);
        }
        Ok(())
    }

    /// GET that waits and tries again (twice) when Google reports a rate limit; a rate limit
    /// that persists, or another 403, is an error with Google's message. Other responses are
    /// returned as they are.
    async fn get_with_backoff(&self, account_id: &str, url: &str, de: &str, en: &str) -> Result<reqwest::Response, String> {
        let mut attempt = 0u64;
        loop {
            let token = self.auth.get_valid_access_token(account_id).await?;
            let resp = self.http.get(url).bearer_auth(token).send().await.map_err(|e| e.to_string())?;
            let status = resp.status();
            if !matches!(status.as_u16(), 403 | 429) {
                return Ok(resp);
            }
            let body = resp.text().await.unwrap_or_default();
            if !is_rate_limited(status, &body) || attempt == 2 {
                return Err(error_text(de, en, status, &body));
            }
            attempt += 1;
            tokio::time::sleep(std::time::Duration::from_secs(2 * attempt)).await;
        }
    }

    async fn get_json(&self, account_id: &str, url: &str) -> Result<Value, String> {
        let resp = self.get_with_backoff(account_id, url, "Gmail API Fehler", "Gmail API error").await?;
        if !resp.status().is_success() {
            return Err(http_error("Gmail API Fehler", "Gmail API error", resp).await);
        }
        resp.json().await.map_err(|e| e.to_string())
    }
}

/// "<text> (<HTTP status>)" for a failed Google API request.
async fn http_error(de: &str, en: &str, resp: reqwest::Response) -> String {
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    error_text(de, en, status, &body)
}

/// "<text> (<status>: <Google's message>)", the message taken from Google's JSON error body.
fn error_text(de: &str, en: &str, status: reqwest::StatusCode, body: &str) -> String {
    let message = serde_json::from_str::<Value>(body)
        .ok()
        .and_then(|v| v["error"]["message"].as_str().map(str::to_string))
        .filter(|m| !m.is_empty());
    match message {
        Some(m) => format!("{} ({status}: {m})", tr(de, en)),
        None => format!("{} ({status})", tr(de, en)),
    }
}

/// Google's answer to too many requests in a short time: 429, or 403 with a rate-limit reason
/// (other 403s, like a missing permission, are real errors).
fn is_rate_limited(status: reqwest::StatusCode, body: &str) -> bool {
    status.as_u16() == 429 || (status.as_u16() == 403 && body.contains("ateLimitExceeded"))
}

fn invalid_sender(e: &impl std::fmt::Display) -> String {
    format!("{}: {e}", tr("Ungültiger Absender", "Invalid sender"))
}

fn attachment_unreadable(e: &std::io::Error) -> String {
    format!("{}: {e}", tr("Anhang konnte nicht gelesen werden", "Couldn't read the attachment"))
}

/// Builds the message on the blocking pool: attachments are read from disk (up to 25 MiB).
async fn build_mime_blocking(from_email: &str, from_name: &str, req: ComposeRequest) -> Result<Vec<u8>, String> {
    let (from_email, from_name) = (from_email.to_string(), from_name.to_string());
    tokio::task::spawn_blocking(move || build_mime_raw(&from_email, &from_name, &req))
        .await
        .map_err(|e| format!("{}: {e}", tr("Nachricht konnte nicht erstellt werden", "Couldn't create the message")))?
}

/// Builds the complete RFC 822 message (raw bytes, not base64).
pub fn build_mime_raw(from_email: &str, from_name: &str, req: &ComposeRequest) -> Result<Vec<u8>, String> {
    if req.subject.contains('\r') || req.subject.contains('\n') {
        return Err(tr("Betreff darf keine Zeilenumbrüche enthalten.", "The subject can't contain line breaks."));
    }

    let from_addr: lettre::Address = from_email.parse().map_err(|e| invalid_sender(&e))?;
    let clean_from_name: String = from_name
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .collect();
    let from_mb = Mailbox::new(
        (!clean_from_name.trim().is_empty()).then_some(clean_from_name),
        from_addr,
    );

    // keep_bcc: lettre drops the Bcc header by default (it only goes into the SMTP envelope).
    // The Gmail API takes no envelope and reads the recipients from the headers, so without it
    // Bcc recipients got nothing. For SMTP, `strip_bcc_header` removes it before sending.
    let mut builder = Message::builder().keep_bcc().from(from_mb).subject(req.subject.trim());

    let mut has_recipient = false;
    for mb in parse_address_list(&req.to, &tr("Ungültige Empfängeradresse", "Invalid recipient address"))? {
        builder = builder.to(mb);
        has_recipient = true;
    }
    for mb in parse_address_list(req.cc.as_deref().unwrap_or(""), &tr("Ungültige CC-Adresse", "Invalid Cc address"))? {
        builder = builder.cc(mb);
        has_recipient = true;
    }
    for mb in parse_address_list(req.bcc.as_deref().unwrap_or(""), &tr("Ungültige BCC-Adresse", "Invalid Bcc address"))? {
        builder = builder.bcc(mb);
        has_recipient = true;
    }

    if !has_recipient {
        return Err(tr(
            "Bitte mindestens einen gültigen Empfänger angeben.",
            "Please enter at least one valid recipient.",
        ));
    }

    if let Some(ref reply_to) = req.in_reply_to {
        if !reply_to.trim().is_empty() {
            builder = builder.in_reply_to(reply_to.trim().to_string());
        }
    }
    if let Some(ref refs) = req.references {
        if !refs.trim().is_empty() {
            builder = builder.references(refs.trim().to_string());
        }
    }

    let html = if req.body_html.trim().is_empty() {
        format!(
            "<div style=\"font-family:'Segoe UI',sans-serif;font-size:14px;white-space:pre-wrap;\">{}</div>",
            crate::html_sanitize::html_escape(&req.body_text)
        )
    } else {
        req.body_html.clone()
    };

    // Images pasted/dropped into the editor arrive as data: URLs; turn them into inline parts
    // (cid:) so mail clients that block data: images still show them.
    let (html, inline_images) = crate::inline_images::extract_inline_images(&html)?;

    let alt = MultiPart::alternative()
        .singlepart(SinglePart::plain(req.body_text.clone()))
        .singlepart(SinglePart::html(html));

    // multipart/related { alternative { text, html }, inline images... }
    let body = if inline_images.is_empty() {
        alt
    } else {
        let mut related = MultiPart::related().multipart(alt);
        for img in inline_images {
            let ct = lettre::message::header::ContentType::parse(&img.content_type)
                .map_err(|e| format!("{} {}: {e}", tr("Ungültiger Bildtyp", "Invalid image type"), img.content_type))?;
            related = related.singlepart(Attachment::new_inline_with_name(img.content_id, img.file_name).body(img.bytes, ct));
        }
        related
    };

    let email = if req.attachment_paths.is_empty() {
        builder.multipart(body).map_err(|e| e.to_string())?
    } else {
        let mut mixed = MultiPart::mixed().multipart(body);
        let mut total: u64 = 0;
        for p in &req.attachment_paths {
            let path = Path::new(p);
            let meta = fs::metadata(path).map_err(|e| attachment_unreadable(&e))?;
            if !meta.is_file() {
                return Err(format!("{}: {p}", tr("Anhang ist keine Datei", "Attachment is not a file")));
            }
            // Check the size before reading, so a huge file is never loaded into memory.
            total += meta.len();
            if total > MAX_ATTACHMENT_BYTES {
                return Err(tr(
                    "Anhänge dürfen insgesamt maximal 25 MiB groß sein.",
                    "Attachments can be at most 25 MiB in total.",
                ));
            }
            let bytes = fs::read(path).map_err(|e| attachment_unreadable(&e))?;
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("anhang.bin")
                .to_string();
            let ct = lettre::message::header::ContentType::parse(mime_type_for_filename(&file_name))
                .unwrap_or_else(|_| lettre::message::header::ContentType::parse("application/octet-stream").unwrap());
            mixed = mixed.singlepart(Attachment::new(file_name).body(bytes, ct));
        }
        builder.multipart(mixed).map_err(|e| e.to_string())?
    };

    Ok(email.formatted())
}

/// SMTP envelope of a message: the sender and every To, Cc and Bcc recipient.
pub fn smtp_envelope(from_email: &str, req: &ComposeRequest) -> Result<lettre::address::Envelope, String> {
    let from: lettre::Address = from_email.parse().map_err(|e| invalid_sender(&e))?;
    let mut to = Vec::new();
    for (field, label) in [
        (req.to.as_str(), tr("Ungültige Empfängeradresse", "Invalid recipient address")),
        (req.cc.as_deref().unwrap_or(""), tr("Ungültige CC-Adresse", "Invalid Cc address")),
        (req.bcc.as_deref().unwrap_or(""), tr("Ungültige BCC-Adresse", "Invalid Bcc address")),
    ] {
        for mb in parse_address_list(field, &label)? {
            if !to.contains(&mb.email) {
                to.push(mb.email);
            }
        }
    }
    lettre::address::Envelope::new(Some(from), to).map_err(|e| format!("{}: {e}", tr("Empfänger", "Recipients")))
}

/// The message as recipients get it over SMTP: without the Bcc header (including folded
/// continuation lines). Only the header block is touched.
pub fn strip_bcc_header(raw: &[u8]) -> Vec<u8> {
    let header_end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|p| p + 2)
        .unwrap_or(raw.len());
    let (head, body) = raw.split_at(header_end);
    let mut out = Vec::with_capacity(raw.len());
    let mut skipping = false;
    for line in head.split_inclusive(|b| *b == b'\n') {
        let continuation = line.first().is_some_and(|b| *b == b' ' || *b == b'\t');
        if continuation {
            if !skipping {
                out.extend_from_slice(line);
            }
            continue;
        }
        skipping = line.len() >= 4 && line[..4].eq_ignore_ascii_case(b"bcc:");
        if !skipping {
            out.extend_from_slice(line);
        }
    }
    out.extend_from_slice(body);
    out
}

/// Parses a recipient field (`a@x.de, "Doe, John" <john@x.de>; b@y.de`) into mailboxes.
/// Commas and semicolons separate addresses only outside quotes, `<...>` and comments.
fn parse_address_list(field: &str, error_label: &str) -> Result<Vec<Mailbox>, String> {
    split_address_list(field)
        .into_iter()
        .map(|addr| {
            addr.parse::<Mailbox>()
                .map_err(|e| format!("{error_label} '{addr}': {e}"))
        })
        .collect()
}

/// Splits an address list on `,` / `;` that are not inside a quoted string, angle brackets
/// or a (comment). Entries are trimmed and empty ones dropped.
fn split_address_list(field: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    let (mut in_quotes, mut escaped) = (false, false);
    let (mut angle, mut paren) = (0usize, 0usize);
    for (i, c) in field.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        match c {
            '\\' if in_quotes || paren > 0 => escaped = true,
            '"' if paren == 0 => in_quotes = !in_quotes,
            '<' if !in_quotes && paren == 0 => angle += 1,
            '>' if !in_quotes && paren == 0 => angle = angle.saturating_sub(1),
            '(' if !in_quotes => paren += 1,
            ')' if !in_quotes => paren = paren.saturating_sub(1),
            ',' | ';' if !in_quotes && angle == 0 && paren == 0 => {
                out.push(&field[start..i]);
                start = i + c.len_utf8();
            }
            _ => {}
        }
    }
    out.push(&field[start..]);
    out.into_iter().map(str::trim).filter(|s| !s.is_empty()).collect()
}

/// Body of a `multipart/related` upload: JSON metadata first, then the raw message.
/// Returns (Content-Type header value, body).
fn multipart_related_body(metadata: &Value, raw: Vec<u8>) -> (String, Vec<u8>) {
    // The boundary must not occur in the message. A random one practically never does,
    // but check anyway.
    let mut boundary = format!("xcmail_{}", uuid::Uuid::new_v4().simple());
    while raw.windows(boundary.len()).any(|w| w == boundary.as_bytes()) {
        boundary = format!("xcmail_{}", uuid::Uuid::new_v4().simple());
    }
    let mut body = Vec::with_capacity(raw.len() + 512);
    body.extend_from_slice(
        format!(
            "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{metadata}\r\n\
             --{boundary}\r\nContent-Type: message/rfc822\r\n\r\n"
        )
        .as_bytes(),
    );
    body.extend_from_slice(&raw);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    (format!("multipart/related; boundary={boundary}"), body)
}

fn parse_message(account_id: &str, json: &Value) -> MailMessage {
    let id = json["id"].as_str().unwrap_or("").to_string();
    let thread_id = json["threadId"].as_str().unwrap_or(&id).to_string();
    let snippet = decode_basic_entities(json["snippet"].as_str().unwrap_or(""));
    let label_ids: Vec<String> = json["labelIds"]
        .as_array()
        .map(|a| a.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();

    let headers = json["payload"]["headers"].as_array();
    let header = |name: &str, fallback: &str| -> String {
        headers
            .and_then(|arr| {
                arr.iter().find(|h| {
                    h["name"]
                        .as_str()
                        .map(|n| n.eq_ignore_ascii_case(name))
                        .unwrap_or(false)
                })
            })
            .and_then(|h| h["value"].as_str())
            .unwrap_or(fallback)
            .to_string()
    };

    let from_raw = header("From", &tr("Unbekannter Absender", "Unknown sender"));
    let (from_name, from_email) = parse_from_header(&from_raw);
    let to_raw = header("To", "");
    let cc_raw = header("Cc", "");
    let subject = header("Subject", &tr("(Kein Betreff)", "(No subject)"));
    let msg_id_hdr = header("Message-ID", "");

    let date_unix_ms = json["internalDate"]
        .as_str()
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());

    let mut plain_text: Option<String> = None;
    let mut html_text: Option<String> = None;
    let mut attachments = Vec::new();
    extract_parts(account_id, &id, &json["payload"], &mut plain_text, &mut html_text, &mut attachments);

    let body_html = html_text.unwrap_or_default();
    let body_text = match plain_text {
        Some(t) if !t.trim().is_empty() => t,
        _ => html_to_plain_text(&body_html),
    };

    let is_unread = label_ids.iter().any(|l| l == "UNREAD");
    let is_starred = label_ids.iter().any(|l| l == "STARRED");

    // Mark any attachment whose Content-ID (or filename) is referenced via cid: in body_html as inline
    for att in &mut attachments {
        if let Some(ref cid) = att.content_id {
            if body_html.contains(&format!("cid:{cid}")) {
                att.is_inline = true;
            }
        }
        if !att.file_name.is_empty() && att.mime_type.starts_with("image/") && body_html.contains(&format!("cid:{}", att.file_name)) {
            att.is_inline = true;
        }
    }

    let has_downloadable_attachments = attachments.iter().any(|a| !a.is_inline);

    MailMessage {
        id,
        thread_id,
        account_id: account_id.to_string(),
        from_raw,
        from_name,
        from_email,
        to_raw,
        cc_raw,
        subject,
        snippet,
        body_text,
        body_html,
        date_unix_ms,
        is_unread,
        is_starred,
        has_attachments: has_downloadable_attachments,
        label_ids,
        message_id_header: if msg_id_hdr.is_empty() { None } else { Some(msg_id_hdr) },
        attachments,
    }
}

fn extract_parts(
    account_id: &str,
    message_id: &str,
    part: &Value,
    plain: &mut Option<String>,
    html: &mut Option<String>,
    attachments: &mut Vec<MailAttachment>,
) {
    let mime = part["mimeType"].as_str().unwrap_or("");
    let filename = part["filename"].as_str().unwrap_or("");
    let body = &part["body"];
    let att_id = body["attachmentId"].as_str().unwrap_or("");
    let data = body["data"].as_str().unwrap_or("");
    let size = body["size"].as_i64().unwrap_or(0);

    let part_headers = part["headers"].as_array();
    let get_part_header = |name: &str| -> Option<String> {
        part_headers
            .and_then(|arr| {
                arr.iter().find(|h| {
                    h["name"]
                        .as_str()
                        .map(|n| n.eq_ignore_ascii_case(name))
                        .unwrap_or(false)
                })
            })
            .and_then(|h| h["value"].as_str())
            .map(|s| s.to_string())
    };

    let content_id = get_part_header("Content-ID")
        .map(|s| s.trim().trim_start_matches('<').trim_end_matches('>').to_string())
        .filter(|s| !s.is_empty());
    let disposition = get_part_header("Content-Disposition").unwrap_or_default().to_lowercase();
    let is_inline = disposition.starts_with("inline") || (content_id.is_some() && mime.starts_with("image/"));

    if (!filename.is_empty() || content_id.is_some()) && !att_id.is_empty() {
        attachments.push(MailAttachment {
            id: att_id.to_string(),
            message_id: message_id.to_string(),
            account_id: account_id.to_string(),
            file_name: if filename.is_empty() {
                content_id.clone().unwrap_or_else(|| "inline.bin".to_string())
            } else {
                filename.to_string()
            },
            mime_type: mime.to_string(),
            size_bytes: size,
            content_id,
            is_inline,
        });
    } else if mime.eq_ignore_ascii_case("text/plain") && !data.is_empty() && plain.is_none() {
        if let Ok(bytes) = decode_base64url(data) {
            let charset = get_part_header("Content-Type").and_then(|ct| charset_from_content_type(&ct));
            *plain = Some(decode_text_bytes(&bytes, charset.as_deref()));
        }
    } else if mime.eq_ignore_ascii_case("text/html") && !data.is_empty() && html.is_none() {
        if let Ok(bytes) = decode_base64url(data) {
            let charset = get_part_header("Content-Type").and_then(|ct| charset_from_content_type(&ct));
            *html = Some(decode_text_bytes(&bytes, charset.as_deref()));
        }
    }

    if let Some(parts) = part["parts"].as_array() {
        for child in parts {
            extract_parts(account_id, message_id, child, plain, html, attachments);
        }
    }
}

fn parse_from_header(raw: &str) -> (String, String) {
    if let (Some(lt), Some(gt)) = (raw.rfind('<'), raw.rfind('>')) {
        if lt < gt {
            let email = raw[lt + 1..gt].trim().to_string();
            let name = raw[..lt].trim().trim_matches('"').trim().to_string();
            return (if name.is_empty() { email.clone() } else { name }, email);
        }
    }
    (raw.trim().to_string(), raw.trim().to_string())
}

/// Percent-encodes a single URL path segment (Gmail IDs are hex, but never trust that).
fn encode_path(segment: &str) -> String {
    url::form_urlencoded::byte_serialize(segment.as_bytes()).collect()
}

fn mime_type_for_filename(name: &str) -> &'static str {
    let ext = name
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "pdf" => "application/pdf",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "svg" => "image/svg+xml",
        "txt" | "log" | "md" => "text/plain",
        "csv" => "text/csv",
        "html" | "htm" => "text/html",
        "json" => "application/json",
        "xml" => "application/xml",
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "7z" => "application/x-7z-compressed",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "odt" => "application/vnd.oasis.opendocument.text",
        "ods" => "application/vnd.oasis.opendocument.spreadsheet",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "mp4" => "video/mp4",
        "eml" => "message/rfc822",
        "ics" => "text/calendar",
        "vcf" => "text/vcard",
        _ => "application/octet-stream",
    }
}

/// Extracts the `charset` parameter from a Content-Type header value,
/// e.g. `text/plain; charset="ISO-8859-1"` -> `ISO-8859-1`.
fn charset_from_content_type(content_type: &str) -> Option<String> {
    content_type.split(';').skip(1).find_map(|param| {
        let (key, value) = param.split_once('=')?;
        if !key.trim().eq_ignore_ascii_case("charset") {
            return None;
        }
        let value = value.trim().trim_matches('"').trim_matches('\'').trim();
        (!value.is_empty()).then(|| value.to_string())
    })
}

/// Decodes a text part. The Gmail API removes the transfer encoding (base64 /
/// quoted-printable) and usually also converts the text to UTF-8, while the part's
/// Content-Type still names the original charset (e.g. ISO-8859-1). Decoding those UTF-8
/// bytes as Latin-1 again turns "ü" into "Ã¼", so:
/// - bytes that are valid UTF-8 and contain non-ASCII characters are UTF-8, whatever the
///   header says (real Latin-1 umlauts are never valid UTF-8);
/// - otherwise the declared charset (pure ASCII stays decodable as e.g. ISO-2022-JP);
/// - without a usable charset: UTF-8 if valid, else windows-1252 instead of "�".
pub fn decode_text_bytes(bytes: &[u8], charset: Option<&str>) -> String {
    let utf8 = std::str::from_utf8(bytes).ok();
    if let Some(s) = utf8.filter(|s| !s.is_ascii()) {
        return s.to_string();
    }
    if let Some(enc) = charset.and_then(|c| encoding_rs::Encoding::for_label(c.as_bytes())) {
        let (text, _, _) = enc.decode(bytes);
        return text.into_owned();
    }
    match utf8 {
        Some(s) => s.to_string(),
        None => encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(),
    }
}

/// Undoes the double decoding described at `decode_text_bytes` in text stored by older
/// versions: "SchÃ¼tze" becomes "Schütze". Returns `None` when `text` is not such text, i.e.
/// unless all of it maps back to windows-1252 bytes that form valid UTF-8 with non-ASCII
/// characters. Correct text with umlauts never qualifies ("ü" alone is not valid UTF-8).
pub fn repair_double_decoded(text: &str) -> Option<String> {
    if text.is_ascii() {
        return None;
    }
    let (bytes, _, had_errors) = encoding_rs::WINDOWS_1252.encode(text);
    if had_errors {
        return None;
    }
    let fixed = std::str::from_utf8(&bytes).ok()?;
    (fixed != text).then(|| fixed.to_string())
}

#[cfg(test)]
mod mime_tests {
    use super::*;

    #[test]
    fn bcc_header_kept_for_gmail_and_stripped_for_smtp() {
        let raw = build_mime_raw("me@x.de", "Ich", &req("a@x.de", Some("c@x.de"), Some("Geheim <b@y.de>, d@y.de"))).unwrap();
        let text = String::from_utf8_lossy(&raw).to_string();
        assert!(text.contains("Bcc: "), "Gmail needs the Bcc header: {text}");
        let smtp = strip_bcc_header(&raw);
        let smtp_text = String::from_utf8_lossy(&smtp).to_string();
        assert!(!smtp_text.to_ascii_lowercase().contains("bcc:"), "{smtp_text}");
        assert!(!smtp_text.contains("b@y.de") && !smtp_text.contains("d@y.de"));
        assert!(smtp_text.contains("To: a@x.de") && smtp_text.contains("Hallo"));

        let env = smtp_envelope("me@x.de", &req("a@x.de", Some("c@x.de"), Some("Geheim <b@y.de>, d@y.de"))).unwrap();
        let rcpt: Vec<String> = env.to().iter().map(|a| a.to_string()).collect();
        assert_eq!(rcpt, vec!["a@x.de", "c@x.de", "b@y.de", "d@y.de"]);
    }

    fn req(to: &str, cc: Option<&str>, bcc: Option<&str>) -> ComposeRequest {
        ComposeRequest {
            account_id: "a1".into(),
            to: to.into(),
            cc: cc.map(Into::into),
            bcc: bcc.map(Into::into),
            subject: "Test".into(),
            body_text: "Hallo".into(),
            body_html: "".into(),
            attachment_paths: vec![],
            in_reply_to: None,
            references: None,
            thread_id: None,
        }
    }

    /// Value of a (possibly folded) header in the formatted message.
    fn header(raw: &str, name: &str) -> String {
        let mut lines = raw.split("\r\n");
        let prefix = format!("{name}: ");
        let mut value = match lines.by_ref().find_map(|l| l.strip_prefix(prefix.as_str())) {
            Some(v) => v.to_string(),
            None => return String::new(),
        };
        for l in lines {
            if l.starts_with(' ') || l.starts_with('\t') {
                value.push_str(l);
            } else {
                break;
            }
        }
        value
    }

    #[test]
    fn splitter_respects_quotes_brackets_and_comments() {
        assert_eq!(
            split_address_list(r#""Doe, John" <john@x.de>, b@y.de; "Semi; Colon" <s@z.de>"#),
            vec![r#""Doe, John" <john@x.de>"#, "b@y.de", r#""Semi; Colon" <s@z.de>"#]
        );
        assert_eq!(
            split_address_list(r#""Escaped \" quote, still name" <e@x.de>;;  , c@x.de ,"#),
            vec![r#""Escaped \" quote, still name" <e@x.de>"#, "c@x.de"]
        );
        assert_eq!(
            split_address_list("a@x.de (Büro, Raum 2), b@x.de"),
            vec!["a@x.de (Büro, Raum 2)", "b@x.de"]
        );
        assert!(split_address_list(" ,; ").is_empty());
    }

    #[test]
    fn quoted_names_with_commas_and_semicolons_are_one_recipient() {
        let r = req(
            r#""Doe, John" <john@x.de>, plain@y.de"#,
            Some(r#""Müller; Anna" <anna@z.de>"#),
            Some("geheim@x.de"),
        );
        let raw = String::from_utf8(build_mime_raw("me@x.de", "Ich", &r).expect("mime")).unwrap();
        let to = header(&raw, "To");
        assert!(to.contains("<john@x.de>") && to.contains("plain@y.de"), "To: {to}");
        // lettre writes names with special characters as RFC 2047 encoded words.
        assert!(to.contains("=?utf-8?b?RG9lLCBKb2hu?="), "display name kept: {to}"); // "Doe, John"
        assert!(header(&raw, "Cc").contains("<anna@z.de>"), "{raw}");

        let to = parse_address_list(&r.to, "x").unwrap();
        assert_eq!(to.len(), 2);
        assert_eq!(to[0].name.as_deref(), Some("Doe, John"));
        assert_eq!(to[0].email.to_string(), "john@x.de");
        let cc = parse_address_list(r.cc.as_deref().unwrap(), "x").unwrap();
        assert_eq!(cc.len(), 1);
        assert_eq!(cc[0].name.as_deref(), Some("Müller; Anna"));
    }

    #[test]
    fn invalid_or_missing_recipients_keep_their_errors() {
        let err = build_mime_raw("me@x.de", "", &req("Doe, John <john@x.de>", None, None)).unwrap_err();
        assert!(err.starts_with("Ungültige Empfängeradresse 'Doe'"), "{err}");
        let err = build_mime_raw("me@x.de", "", &req("a@x.de", Some("kaputt"), None)).unwrap_err();
        assert!(err.starts_with("Ungültige CC-Adresse 'kaputt'"), "{err}");
        let err = build_mime_raw("me@x.de", "", &req("a@x.de", None, Some("@@"))).unwrap_err();
        assert!(err.starts_with("Ungültige BCC-Adresse '@@'"), "{err}");
        let err = build_mime_raw("me@x.de", "", &req(" ; , ", Some(""), None)).unwrap_err();
        assert_eq!(err, "Bitte mindestens einen gültigen Empfänger angeben.");
    }

    #[test]
    fn attachment_must_be_a_regular_file() {
        let mut r = req("a@x.de", None, None);
        r.attachment_paths = vec![std::env::temp_dir().to_string_lossy().to_string()];
        let err = build_mime_raw("me@x.de", "", &r).unwrap_err();
        assert!(err.starts_with("Anhang ist keine Datei"), "{err}");
    }

    #[test]
    fn multipart_upload_body_has_metadata_then_message() {
        let raw = b"Subject: x\r\n\r\nHallo".to_vec();
        let (ct, body) = multipart_related_body(&json!({ "threadId": "t1" }), raw);
        let boundary = ct.strip_prefix("multipart/related; boundary=").unwrap();
        let body = String::from_utf8(body).unwrap();
        assert!(body.starts_with(&format!(
            "--{boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n{{\"threadId\":\"t1\"}}\r\n--{boundary}\r\n"
        )));
        assert!(body.contains("Content-Type: message/rfc822\r\n\r\nSubject: x\r\n\r\nHallo\r\n"));
        assert!(body.ends_with(&format!("\r\n--{boundary}--\r\n")));
    }
}

#[cfg(test)]
mod charset_tests {
    use super::*;

    #[test]
    fn declared_latin1_is_decoded() {
        // "Grüße" in ISO-8859-1
        let bytes = [0x47, 0x72, 0xFC, 0xDF, 0x65];
        assert_eq!(decode_text_bytes(&bytes, Some("ISO-8859-1")), "Grüße");
        assert_eq!(decode_text_bytes(&bytes, Some("windows-1252")), "Grüße");
    }

    #[test]
    fn utf8_and_undeclared_fallbacks() {
        assert_eq!(decode_text_bytes("Grüße".as_bytes(), Some("utf-8")), "Grüße");
        assert_eq!(decode_text_bytes("Grüße".as_bytes(), None), "Grüße");
        // No charset and not valid UTF-8 -> windows-1252 instead of replacement characters
        assert_eq!(decode_text_bytes(&[0x47, 0x72, 0xFC, 0xDF, 0x65], None), "Grüße");
        // Unknown label behaves like no charset
        assert_eq!(decode_text_bytes("ok".as_bytes(), Some("x-unknown")), "ok");
    }

    #[test]
    fn utf8_converted_by_gmail_despite_latin1_header() {
        // Kleinanzeigen: Content-Type says iso-8859-1, the Gmail API hands out UTF-8.
        let text = "Schütze dich – Verstöße, Übermittlung";
        assert_eq!(decode_text_bytes(text.as_bytes(), Some("iso-8859-1")), text);
        assert_eq!(decode_text_bytes(text.as_bytes(), Some("windows-1252")), text);
        // Pure ASCII still goes through the declared charset (7-bit ISO-2022-JP: "日本").
        assert_eq!(decode_text_bytes(b"\x1b$BF|K\\\x1b(B", Some("iso-2022-jp")), "日本");
    }

    #[test]
    fn repairs_double_decoded_text_only() {
        assert_eq!(
            repair_double_decoded("SchÃ¼tze dich, VerstÃ¶ÃŸen, Ãœbermittlung").as_deref(),
            Some("Schütze dich, Verstößen, Übermittlung")
        );
        assert_eq!(repair_double_decoded("â‚¬ 5").as_deref(), Some("€ 5"));
        // Correct text, ASCII and text outside windows-1252 stay as they are.
        assert_eq!(repair_double_decoded("Schütze dich"), None);
        assert_eq!(repair_double_decoded("plain"), None);
        assert_eq!(repair_double_decoded("日本 Ã¼"), None);
    }

    #[test]
    fn google_error_body_is_shown_and_rate_limits_are_told_apart() {
        let limited = r#"{"error":{"code":403,"message":"User-rate limit exceeded","errors":[{"reason":"userRateLimitExceeded"}]}}"#;
        let scope = r#"{"error":{"code":403,"message":"Request had insufficient authentication scopes.","errors":[{"reason":"insufficientPermissions"}]}}"#;
        let forbidden = reqwest::StatusCode::FORBIDDEN;
        assert!(is_rate_limited(forbidden, limited));
        assert!(!is_rate_limited(forbidden, scope));
        assert!(is_rate_limited(reqwest::StatusCode::TOO_MANY_REQUESTS, ""));
        assert!(error_text("x", "x", forbidden, scope).ends_with("Request had insufficient authentication scopes.)"));
        assert!(error_text("x", "x", forbidden, "<html>").ends_with("(403 Forbidden)"));
    }

    #[test]
    fn charset_parameter_parsing() {
        assert_eq!(
            charset_from_content_type(r#"text/plain; charset="ISO-8859-1""#).as_deref(),
            Some("ISO-8859-1")
        );
        assert_eq!(
            charset_from_content_type("text/html;format=flowed; CHARSET=utf-8").as_deref(),
            Some("utf-8")
        );
        assert_eq!(charset_from_content_type("text/plain"), None);
    }
}

pub fn decode_base64url(data: &str) -> Result<Vec<u8>, String> {
    let cleaned = data.trim().replace('-', "+").replace('_', "/");
    let padded = match cleaned.len() % 4 {
        2 => format!("{cleaned}=="),
        3 => format!("{cleaned}="),
        _ => cleaned,
    };
    base64::engine::general_purpose::STANDARD
        .decode(padded)
        .map_err(|e| e.to_string())
}
