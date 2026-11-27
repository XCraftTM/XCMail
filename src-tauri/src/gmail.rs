use crate::html_sanitize::{decode_basic_entities, html_to_plain_text};
use crate::models::{ComposeRequest, MailAttachment, MailMessage};
use crate::oauth::GoogleAuth;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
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
const MAX_ATTACHMENT_BYTES: u64 = 25 * 1024 * 1024;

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
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .get(format!("{GMAIL_ROOT}/messages/{message_id}?format=full"))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if resp.status().as_u16() == 404 {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(format!("Gmail Fehler ({})", resp.status()));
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
                url.push_str(pt);
            }
            let token = self.auth.get_valid_access_token(account_id).await?;
            let resp = self.http.get(&url).bearer_auth(token).send().await.map_err(|e| e.to_string())?;
            if resp.status().as_u16() == 404 {
                return Ok((start_history_id.to_string(), vec![], vec![], vec![], true));
            }
            if !resp.status().is_success() {
                return Err(format!("Gmail History Fehler ({})", resp.status()));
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
            .post(format!("{GMAIL_ROOT}/messages/{message_id}/modify"))
            .bearer_auth(token)
            .json(&json!({ "addLabelIds": add, "removeLabelIds": remove }))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Label-Änderung fehlgeschlagen ({})", resp.status()));
        }
        Ok(())
    }

    pub async fn trash_message(&self, account_id: &str, message_id: &str) -> Result<(), String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .post(format!("{GMAIL_ROOT}/messages/{message_id}/trash"))
            .bearer_auth(token)
            .json(&json!({}))
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Löschen fehlgeschlagen ({})", resp.status()));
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
                &format!("{GMAIL_ROOT}/messages/{message_id}/attachments/{attachment_id}"),
            )
            .await?;
        let data = json["data"].as_str().unwrap_or("");
        decode_base64url(data)
    }

    pub async fn send_message(&self, from_email: &str, from_name: &str, req: &ComposeRequest) -> Result<String, String> {
        let raw = build_mime_raw(from_email, from_name, req)?;
        let token = self.auth.get_valid_access_token(&req.account_id).await?;
        let body = if let Some(ref tid) = req.thread_id {
            json!({ "raw": raw, "threadId": tid })
        } else {
            json!({ "raw": raw })
        };

        let resp = self
            .http
            .post(format!("{GMAIL_ROOT}/messages/send"))
            .bearer_auth(token)
            .json(&body)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("Senden fehlgeschlagen ({status}): {text}"));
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
        let raw = build_mime_raw(from_email, from_name, &draft_req)?;
        let token = self.auth.get_valid_access_token(&req.account_id).await?;
        let msg_obj = if let Some(ref tid) = req.thread_id {
            json!({ "raw": raw, "threadId": tid })
        } else {
            json!({ "raw": raw })
        };
        let resp = self
            .http
            .post(format!("{GMAIL_ROOT}/drafts"))
            .bearer_auth(token)
            .json(&json!({ "message": msg_obj }))
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!("Entwurf speichern fehlgeschlagen ({status}): {text}"));
        }
        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        Ok(json["message"]["id"].as_str().unwrap_or("").to_string())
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
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .get(format!("{GMAIL_ROOT}/messages/{}?format=minimal", encode_path(message_id)))
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if resp.status().as_u16() == 404 {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(format!("Gmail Fehler ({})", resp.status()));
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
            return Err(format!("Label-Änderung fehlgeschlagen ({})", resp.status()));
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
            return Err(format!("Löschen fehlgeschlagen ({})", resp.status()));
        }
        Ok(())
    }

    async fn get_json(&self, account_id: &str, url: &str) -> Result<Value, String> {
        let token = self.auth.get_valid_access_token(account_id).await?;
        let resp = self
            .http
            .get(url)
            .bearer_auth(token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !resp.status().is_success() {
            return Err(format!("Gmail API Fehler ({})", resp.status()));
        }
        resp.json().await.map_err(|e| e.to_string())
    }
}

pub fn build_mime_raw(from_email: &str, from_name: &str, req: &ComposeRequest) -> Result<String, String> {
    if req.subject.contains('\r') || req.subject.contains('\n') {
        return Err("Betreff darf keine Zeilenumbrüche enthalten.".to_string());
    }

    let from_mb: Mailbox = if from_name.is_empty() {
        from_email.parse().map_err(|e| format!("Ungültiger Absender: {e}"))?
    } else {
        format!("\"{}\" <{}>", from_name.replace('"', ""), from_email)
            .parse()
            .map_err(|e| format!("Ungültiger Absender: {e}"))?
    };

    let mut builder = Message::builder().from(from_mb).subject(req.subject.trim());

    let mut has_recipient = false;
    for addr in req.to.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
        let mb: Mailbox = addr.parse().map_err(|e| format!("Ungültige Empfängeradresse '{addr}': {e}"))?;
        builder = builder.to(mb);
        has_recipient = true;
    }
    if let Some(ref cc) = req.cc {
        for addr in cc.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
            let mb: Mailbox = addr.parse().map_err(|e| format!("Ungültige CC-Adresse '{addr}': {e}"))?;
            builder = builder.cc(mb);
            has_recipient = true;
        }
    }
    if let Some(ref bcc) = req.bcc {
        for addr in bcc.split([',', ';']).map(str::trim).filter(|s| !s.is_empty()) {
            let mb: Mailbox = addr.parse().map_err(|e| format!("Ungültige BCC-Adresse '{addr}': {e}"))?;
            builder = builder.bcc(mb);
            has_recipient = true;
        }
    }

    if !has_recipient {
        return Err("Bitte mindestens einen gültigen Empfänger angeben.".to_string());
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

    let alt = MultiPart::alternative()
        .singlepart(SinglePart::plain(req.body_text.clone()))
        .singlepart(SinglePart::html(html));

    let email = if req.attachment_paths.is_empty() {
        builder.multipart(alt).map_err(|e| e.to_string())?
    } else {
        let mut mixed = MultiPart::mixed().multipart(alt);
        let mut total: u64 = 0;
        for p in &req.attachment_paths {
            let path = Path::new(p);
            let bytes = fs::read(path).map_err(|e| format!("Anhang konnte nicht gelesen werden: {e}"))?;
            total += bytes.len() as u64;
            if total > MAX_ATTACHMENT_BYTES {
                return Err("Anhänge dürfen insgesamt maximal 25 MiB groß sein.".to_string());
            }
            let file_name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("anhang.bin")
                .to_string();
            let ct = lettre::message::header::ContentType::parse("application/octet-stream").unwrap();
            mixed = mixed.singlepart(Attachment::new(file_name).body(bytes, ct));
        }
        builder.multipart(mixed).map_err(|e| e.to_string())?
    };

    Ok(URL_SAFE_NO_PAD.encode(email.formatted()))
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

    let from_raw = header("From", "Unbekannter Absender");
    let (from_name, from_email) = parse_from_header(&from_raw);
    let to_raw = header("To", "");
    let cc_raw = header("Cc", "");
    let subject = header("Subject", "(Kein Betreff)");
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

/// Decodes a text part using its declared charset. The Gmail API removes the transfer
/// encoding (base64 / quoted-printable) but keeps the original charset bytes, so
/// ISO-8859-1 / windows-1252 mail must be converted here or umlauts turn into "�".
/// Without a usable charset: UTF-8 if the bytes are valid UTF-8, otherwise windows-1252.
pub fn decode_text_bytes(bytes: &[u8], charset: Option<&str>) -> String {
    if let Some(enc) = charset.and_then(|c| encoding_rs::Encoding::for_label(c.as_bytes())) {
        let (text, _, _) = enc.decode(bytes);
        return text.into_owned();
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => s.to_string(),
        Err(_) => encoding_rs::WINDOWS_1252.decode(bytes).0.into_owned(),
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
