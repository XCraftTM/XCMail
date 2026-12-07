pub mod calendar;
pub mod contacts;
pub mod db;
pub mod dpapi;
pub mod gmail;
pub mod html_sanitize;
pub mod i18n;
pub mod imap;
pub mod imap_idle;
pub mod img_bg;
pub mod inline_images;
pub mod models;
pub mod oauth;
pub mod paths;

use calendar::CalendarClient;
use contacts::ContactsClient;
use db::Database;
use gmail::GmailClient;
use models::*;
use oauth::GoogleAuth;
use paths::AppPaths;
use std::fs;
use std::sync::Arc;
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, State, WindowEvent,
};
use tauri_plugin_notification::NotificationExt;

pub struct AppState {
    pub paths: AppPaths,
    pub db: Arc<Database>,
    pub auth: Arc<GoogleAuth>,
    pub gmail: Arc<GmailClient>,
    pub calendar: Arc<CalendarClient>,
    pub contacts: Arc<ContactsClient>,
    /// The shared HTTP client (30 s timeout) the API clients use.
    pub http: reqwest::Client,
    /// Short-timeout client for remote images in `render_mail_html` (shared so connections
    /// and TLS sessions are reused).
    pub image_http: reqwest::Client,
    pub sync_lock: Arc<tokio::sync::Mutex<()>>,
    /// When calendar + contacts were last synced, per account (see SECONDARY_SYNC_INTERVAL).
    pub last_secondary_sync: std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
    /// IMAP IDLE watchers (instant delivery) and their status per account.
    pub idle: Arc<imap_idle::IdleHub>,
    /// Last background poll of each IMAP account (see `imap_poll_due`).
    pub last_imap_poll: std::sync::Mutex<std::collections::HashMap<String, std::time::Instant>>,
    /// Asks for a (debounced) sync of an account; set up in `run` together with IDLE.
    pub imap_resync: std::sync::OnceLock<tokio::sync::mpsc::UnboundedSender<String>>,
}

/// Runs blocking database work on Tokio's blocking pool, so neither the main thread
/// (non-async commands) nor the async workers wait on SQLite.
async fn db_call<T, F>(db: &Arc<Database>, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&Database) -> Result<T, String> + Send + 'static,
{
    let db = db.clone();
    tauri::async_runtime::spawn_blocking(move || f(&db))
        .await
        .map_err(|e| {
            if i18n::is_en() { format!("Database task failed: {e}") } else { format!("Datenbank-Task fehlgeschlagen: {e}") }
        })?
}

impl AppState {
    fn load_settings(&self) -> AppSettings {
        fs::read_to_string(&self.paths.settings_path)
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
        fs::write(&self.paths.settings_path, json).map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn get_config_status(state: State<'_, AppState>) -> serde_json::Value {
    serde_json::json!({
        "hasClientConfig": state.auth.has_client_config(),
        "clientSource": state.auth.client_source(),
        "hasEmbeddedClient": state.auth.has_embedded_client(),
        "clientConfigPath": state.auth.client_config_path(),
        "dataDir": state.paths.root.to_string_lossy().to_string()
    })
}

#[tauri::command]
fn remove_imported_client_config(state: State<'_, AppState>) -> Result<(), String> {
    state.auth.remove_imported_client()
}

#[tauri::command]
fn import_client_config(state: State<'_, AppState>, path: String) -> Result<(), String> {
    state.auth.import_client_config(&path)
}

#[tauri::command]
async fn list_accounts(state: State<'_, AppState>) -> Result<Vec<Account>, String> {
    db_call(&state.db, |db| db.list_accounts()).await
}

#[tauri::command]
async fn connect_google_account(state: State<'_, AppState>, login_hint: Option<String>) -> Result<Account, String> {
    let account = state.auth.connect_account(login_hint.as_deref()).await?;
    // Start (or restart) instant delivery for this account right away.
    state.idle.kick();
    Ok(account)
}

/// Instant-delivery (IMAP IDLE) state of each account, for the settings page.
#[tauri::command]
fn get_idle_status(state: State<'_, AppState>) -> Vec<imap_idle::IdleStatus> {
    state.idle.statuses()
}

#[tauri::command]
async fn disconnect_google_account(state: State<'_, AppState>, account_id: String) -> Result<(), String> {
    let auth = state.auth.clone();
    let result = tauri::async_runtime::spawn_blocking(move || auth.disconnect_account(&account_id))
        .await
        .map_err(|e| e.to_string())?;
    state.idle.kick();
    result
}

#[tauri::command]
async fn get_folder_counts(state: State<'_, AppState>, account_id: Option<String>) -> Result<FolderCounts, String> {
    db_call(&state.db, move |db| db.get_folder_counts(account_id.as_deref())).await
}

#[tauri::command]
async fn list_threads(
    state: State<'_, AppState>,
    account_id: Option<String>,
    folder: String,
    search_query: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<MailThreadSummary>, String> {
    db_call(&state.db, move |db| {
        db.list_threads(account_id.as_deref(), &folder, search_query.as_deref(), limit.unwrap_or(100))
    })
    .await
}

#[tauri::command]
async fn search_gmail_remote(
    state: State<'_, AppState>,
    account_id: String,
    query: String,
) -> Result<usize, String> {
    if imap_context(&state, &account_id).await?.is_some() {
        // The local search already covers the synced mail of IMAP accounts.
        return Ok(0);
    }
    let msgs = state.gmail.list_messages(&account_id, None, Some(&query), 30).await?;
    let count = msgs.len();
    db_call(&state.db, move |db| db.upsert_messages(&msgs)).await?;
    Ok(count)
}

/// Messages fetched per account each time the list is scrolled to its end.
const OLDER_MAIL_BATCH: u32 = 50;

/// Infinite scroll: loads mail older than what is stored locally for a folder view from the
/// server (all inboxes: every account's inbox). Returns how many messages were added; 0 means
/// there is nothing older.
#[tauri::command]
async fn load_older_mail(
    state: State<'_, AppState>,
    account_id: Option<String>,
    folder: String,
) -> Result<usize, String> {
    let account_ids: Vec<String> = match (&account_id, folder.as_str()) {
        (Some(id), f) if f != "ALL_INBOXES" => vec![id.clone()],
        _ => db_call(&state.db, |db| db.list_accounts()).await?.into_iter().map(|a| a.id).collect(),
    };
    let folder = if folder == "ALL_INBOXES" { "INBOX".to_string() } else { folder };
    let mut added = 0;
    let mut first_error = None;
    for id in account_ids {
        match load_older_for_account(&state, &id, &folder).await {
            Ok(n) => added += n,
            Err(e) => {
                first_error.get_or_insert(e);
            }
        }
    }
    match first_error {
        Some(e) if added == 0 => Err(e),
        _ => Ok(added),
    }
}

async fn load_older_for_account(state: &AppState, account_id: &str, folder: &str) -> Result<usize, String> {
    let (acc, f) = (account_id.to_string(), folder.to_string());
    let oldest = db_call(&state.db, move |db| db.oldest_date_in_folder(&acc, &f)).await?;

    if let Some((config, password)) = imap_context(state, account_id).await? {
        let Some(server_folder) = imap::folders::folder_for_label(folder, &config.folders) else {
            return Ok(0);
        };
        let label = imap::folders::label_for_folder(&server_folder, &config.folders);
        let mut session = imap_open(&config, &password).await?;
        let result = imap::sync::load_older(
            &mut session,
            &state.db,
            account_id,
            &server_folder,
            &label,
            OLDER_MAIL_BATCH as usize,
        )
        .await;
        let _ = session.logout().await;
        return result;
    }

    let Some((label, mut query)) = gmail_folder_query(folder) else { return Ok(0) };
    if let Some(ms) = oldest {
        // `before:` takes epoch seconds; +1 keeps mail from the same second (filtered below).
        query.push_str(&format!(" before:{}", ms / 1000 + 1));
    }
    let ids = state.gmail.list_message_ids(account_id, label, Some(&query), OLDER_MAIL_BATCH).await?;
    let (acc, listed) = (account_id.to_string(), ids.clone());
    let known = db_call(&state.db, move |db| db.known_message_ids(&acc, &listed)).await?;
    let missing: Vec<String> = ids.iter().filter(|id| !known.contains(*id)).cloned().collect();
    let (messages, _failed) = state.gmail.fetch_messages(account_id, missing).await;
    let count = messages.len();
    let (acc, is_primary) = (account_id.to_string(), folder == "PRIMARY");
    db_call(&state.db, move |db| {
        db.upsert_messages(&messages)?;
        if is_primary {
            db.mark_gmail_primary(&acc, &ids)?;
        }
        Ok(())
    })
    .await?;
    if count > 0 {
        return Ok(count);
    }
    // Nothing new, but listed mail that was stored already can now show in this folder
    // (Primary marks). Report progress only if the folder reaches further back now, so the
    // list doesn't ask for the same page forever.
    let (acc, f) = (account_id.to_string(), folder.to_string());
    let now_oldest = db_call(&state.db, move |db| db.oldest_date_in_folder(&acc, &f)).await?;
    let reaches_further = match (oldest, now_oldest) {
        (None, Some(_)) => true,
        (Some(before), Some(after)) => after < before,
        _ => false,
    };
    Ok(usize::from(reaches_further))
}

/// Newest Primary results compared on each refresh.
const PRIMARY_REFRESH_COUNT: u32 = 100;

/// Gmail's tabs don't follow the CATEGORY_* labels alone (security alerts labelled
/// CATEGORY_UPDATES show in Primary), but its `category:primary` search matches the tab:
/// records which stored inbox messages it lists.
async fn refresh_gmail_primary(state: &AppState, account_id: &str) -> Result<(), String> {
    let ids = state
        .gmail
        .list_message_ids(account_id, Some("INBOX"), Some("category:primary"), PRIMARY_REFRESH_COUNT)
        .await?;
    let complete = ids.len() < PRIMARY_REFRESH_COUNT as usize;
    let acc_id = account_id.to_string();
    db_call(&state.db, move |db| {
        db.set_gmail_primary(&acc_id, &ids, complete)?;
        db.set_sync_cursor(&acc_id, "mail_primary", "1")
    })
    .await
}

/// Gmail label and search query listing a folder view's mail.
fn gmail_folder_query(folder: &str) -> Option<(Option<&str>, String)> {
    let category = |c: &str| Some((Some("INBOX"), format!("category:{c} -category:primary")));
    match folder {
        "PRIMARY" => Some((Some("INBOX"), "category:primary".to_string())),
        "CATEGORY_PROMOTIONS" => category("promotions"),
        "CATEGORY_SOCIAL" => category("social"),
        "CATEGORY_UPDATES" => category("updates"),
        "CATEGORY_FORUMS" => category("forums"),
        "ALL" => Some((None, String::new())),
        "INBOX" | "STARRED" | "IMPORTANT" | "SENT" | "DRAFT" | "TRASH" | "SPAM" => Some((Some(folder), String::new())),
        _ => None,
    }
}

#[tauri::command]
async fn get_thread_messages(
    state: State<'_, AppState>,
    account_id: String,
    thread_id: String,
) -> Result<Vec<MailMessage>, String> {
    db_call(&state.db, move |db| db.get_thread_messages(&account_id, &thread_id)).await
}

/// Largest remote image that is downloaded for dark-mode background removal.
const MAX_REMOTE_IMAGE_BYTES: usize = 1_500_000;
/// How many remote images per message get their white background removed.
const MAX_REMOTE_IMAGES: usize = 8;

#[tauri::command]
async fn render_mail_html(
    state: State<'_, AppState>,
    account_id: String,
    message_id: String,
    allow_remote_images: bool,
    dark_canvas: bool,
) -> Result<SanitizedHtmlResult, String> {
    let (acc, mid) = (account_id.clone(), message_id.clone());
    let mut msg = db_call(&state.db, move |db| db.get_message(&acc, &mid))
        .await?
        .ok_or_else(|| i18n::tr("Nachricht nicht gefunden", "Message not found"))?;

    let mut html = msg.body_html.clone();

    // If HTML references cid: inline images but our cached DB row predates Content-ID extraction,
    // re-fetch once from Gmail to populate content_id & is_inline cleanly.
    let is_google = imap_context(&state, &account_id).await?.is_none();
    if is_google && html.contains("cid:") && !msg.attachments.iter().any(|a| a.content_id.is_some()) {
        if let Ok(Some(fresh)) = state.gmail.get_message(&account_id, &message_id).await {
            let to_store = fresh.clone();
            let _ = db_call(&state.db, move |db| db.upsert_messages(&[to_store])).await;
            msg = fresh;
            html = msg.body_html.clone();
        }
    }

    if html.contains("cid:") {
        use base64::Engine;
        // IMAP: the raw message is fetched once for all inline images.
        let mut raw_cache: Option<Vec<u8>> = None;
        for att in &msg.attachments {
            let Some(ref cid) = att.content_id else { continue };
            let needle = format!("cid:{cid}");
            if !html.contains(&needle) {
                continue;
            }
            let cache_key: String = format!("cid_{}_{}", message_id, cid)
                .chars()
                .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '_' { c } else { '_' })
                .collect();
            let cache_path = state.paths.attachments_dir.join(cache_key);
            let bytes = match tokio::fs::read(&cache_path).await {
                Ok(b) => Some(b),
                Err(_) => match attachment_bytes(&state, &account_id, &message_id, &att.id, &mut raw_cache).await {
                    Ok(b) => {
                        let _ = tokio::fs::write(&cache_path, &b).await;
                        Some(b)
                    }
                    Err(_) => None,
                },
            };
            if let Some(data) = bytes {
                let fallback_mime = if att.mime_type.is_empty() {
                    "image/png".to_string()
                } else {
                    att.mime_type.clone()
                };
                let (final_bytes, mime) = if dark_canvas {
                    // Image decoding is CPU-bound; keep it off the async workers.
                    tauri::async_runtime::spawn_blocking(move || match img_bg::adapt_for_dark_canvas(&data) {
                        Some(processed) => (processed, "image/png".to_string()),
                        None => (data, fallback_mime),
                    })
                    .await
                    .map_err(|e| e.to_string())?
                } else {
                    (data, fallback_mime)
                };
                let b64 = base64::engine::general_purpose::STANDARD.encode(final_bytes);
                let data_uri = format!("data:{mime};base64,{b64}");
                html = html.replace(&needle, &data_uri);
            }
        }
    }

    // In dark mode with remote images enabled, also process a few remote logo/banner images
    // so white backgrounds around external logos are cleanly stripped via edge-connected BFS.
    // They are fetched concurrently (each with the shared client's 3 s timeout).
    if dark_canvas && allow_remote_images && html.contains("<img") {
        use base64::Engine;
        let img_re = regex::Regex::new(r#"(?i)<img\b[^>]*\bsrc\s*=\s*["'](https?://[^"']+)["']"#).unwrap();
        let urls: Vec<String> = img_re
            .captures_iter(&html)
            .filter_map(|c| c.get(1).map(|m| m.as_str().to_string()))
            .collect::<std::collections::HashSet<_>>()
            .into_iter()
            .take(MAX_REMOTE_IMAGES)
            .collect();

        let mut tasks = tokio::task::JoinSet::new();
        for url in urls {
            let client = state.image_http.clone();
            let dir = state.paths.attachments_dir.clone();
            tasks.spawn(async move {
                let png = remote_image_without_white_bg(&client, &dir, &url).await;
                (url, png)
            });
        }
        let mut processed = Vec::new();
        while let Some(res) = tasks.join_next().await {
            if let Ok((url, Some(png))) = res {
                processed.push((url, png));
            }
        }
        // Longest URL first, so a URL that is a prefix of another one doesn't break it.
        processed.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
        for (url, png_bytes) in processed {
            let data_uri = format!(
                "data:image/png;base64,{}",
                base64::engine::general_purpose::STANDARD.encode(png_bytes)
            );
            html = html.replace(&url, &data_uri);
        }
    }

    Ok(html_sanitize::build_sandboxed_html(
        &html,
        &msg.body_text,
        allow_remote_images,
        dark_canvas,
    ))
}

/// Downloads a remote image (at most MAX_REMOTE_IMAGE_BYTES, streamed) and returns it as PNG
/// prepared for the dark canvas (`img_bg::adapt_for_dark_canvas`), using a disk cache keyed by
/// the URL. None if it can't be fetched or needs no change.
async fn remote_image_without_white_bg(
    client: &reqwest::Client,
    cache_dir: &std::path::Path,
    url: &str,
) -> Option<Vec<u8>> {
    use sha2::{Digest, Sha256};
    let hash = format!("{:x}", Sha256::digest(url.as_bytes()));
    let cache_path = cache_dir.join(format!("dm2_{}.png", &hash[..20]));
    if let Ok(cached) = tokio::fs::read(&cache_path).await {
        return Some(cached);
    }

    // The URL comes straight from the HTML attribute: "&amp;" there is "&" in the request
    // (signed CDN links fail otherwise).
    let mut resp = client.get(url.replace("&amp;", "&")).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    if resp.content_length().is_some_and(|n| n > MAX_REMOTE_IMAGE_BYTES as u64) {
        return None;
    }
    let mut raw = Vec::new();
    while let Some(chunk) = resp.chunk().await.ok()? {
        if raw.len() + chunk.len() > MAX_REMOTE_IMAGE_BYTES {
            return None;
        }
        raw.extend_from_slice(&chunk);
    }

    let png = tauri::async_runtime::spawn_blocking(move || img_bg::adapt_for_dark_canvas(&raw))
        .await
        .ok()??;
    let _ = tokio::fs::write(&cache_path, &png).await;
    Some(png)
}

#[tauri::command]
fn sanitize_mail_html(
    raw_html: String,
    fallback_text: String,
    allow_remote_images: bool,
    dark_canvas: bool,
) -> SanitizedHtmlResult {
    html_sanitize::build_sandboxed_html(&raw_html, &fallback_text, allow_remote_images, dark_canvas)
}

#[tauri::command]
async fn modify_message_labels(
    state: State<'_, AppState>,
    account_id: String,
    message_id: String,
    add_labels: Vec<String>,
    remove_labels: Vec<String>,
) -> Result<(), String> {
    if let Some((config, password)) = imap_context(&state, &account_id).await? {
        let messages = imap_message(&state, &account_id, &message_id).await?;
        return imap_label_change(&state, &account_id, config, password, messages, add_labels, remove_labels).await;
    }
    let add_refs: Vec<&str> = add_labels.iter().map(|s| s.as_str()).collect();
    let rem_refs: Vec<&str> = remove_labels.iter().map(|s| s.as_str()).collect();
    state.gmail.modify_labels(&account_id, &message_id, &add_refs, &rem_refs).await?;
    // Mirror the change locally instead of refetching the whole message from Gmail.
    db_call(&state.db, move |db| {
        db.apply_label_delta(&account_id, None, Some(&message_id), &add_labels, &remove_labels)
    })
    .await
}

#[tauri::command]
async fn trash_message(state: State<'_, AppState>, account_id: String, message_id: String) -> Result<(), String> {
    if let Some((config, password)) = imap_context(&state, &account_id).await? {
        let messages = imap_message(&state, &account_id, &message_id).await?;
        return imap_label_change(&state, &account_id, config, password, messages, vec!["TRASH".into()], vec!["INBOX".into()]).await;
    }
    state.gmail.trash_message(&account_id, &message_id).await?;
    db_call(&state.db, move |db| {
        db.apply_label_delta(
            &account_id,
            None,
            Some(&message_id),
            &["TRASH".to_string()],
            &["INBOX".to_string()],
        )
    })
    .await
}

/// Applies a label change to every message of a conversation (archive, read, move to
/// category, unstar, ...). Gmail's own UI acts on whole threads; acting on only the newest
/// message left the older ones behind in the inbox.
#[tauri::command]
async fn modify_thread_labels(
    state: State<'_, AppState>,
    account_id: String,
    thread_id: String,
    add_labels: Vec<String>,
    remove_labels: Vec<String>,
) -> Result<(), String> {
    if let Some((config, password)) = imap_context(&state, &account_id).await? {
        let messages = imap_thread_messages_fresh(&state, &account_id, &thread_id, &config, &password).await?;
        return imap_label_change(&state, &account_id, config, password, messages, add_labels, remove_labels).await;
    }
    let add_refs: Vec<&str> = add_labels.iter().map(|s| s.as_str()).collect();
    let rem_refs: Vec<&str> = remove_labels.iter().map(|s| s.as_str()).collect();
    state
        .gmail
        .modify_thread_labels(&account_id, &thread_id, &add_refs, &rem_refs)
        .await?;
    db_call(&state.db, move |db| {
        db.apply_label_delta(&account_id, Some(&thread_id), None, &add_labels, &remove_labels)
    })
    .await
}

/// The conversation's current labels (local), so a move can be undone exactly.
#[tauri::command]
async fn get_thread_labels(state: State<'_, AppState>, account_id: String, thread_id: String) -> Result<Vec<String>, String> {
    db_call(&state.db, move |db| db.thread_labels(&account_id, &thread_id)).await
}

#[tauri::command]
/// Moves a conversation to the trash. Returns whether it was in the inbox before, so an undo
/// (`untrash_thread`) can put exactly those conversations back into the inbox.
async fn trash_thread(state: State<'_, AppState>, account_id: String, thread_id: String) -> Result<bool, String> {
    let (acc, tid) = (account_id.clone(), thread_id.clone());
    let was_in_inbox = db_call(&state.db, move |db| db.thread_has_label(&acc, &tid, "INBOX")).await?;
    if let Some((config, password)) = imap_context(&state, &account_id).await? {
        let messages = imap_thread_messages_fresh(&state, &account_id, &thread_id, &config, &password).await?;
        imap_label_change(&state, &account_id, config, password, messages, vec!["TRASH".into()], vec!["INBOX".into()]).await?;
        return Ok(was_in_inbox);
    }
    state.gmail.trash_thread(&account_id, &thread_id).await?;
    db_call(&state.db, move |db| {
        db.apply_label_delta(
            &account_id,
            Some(&thread_id),
            None,
            &["TRASH".to_string()],
            &["INBOX".to_string()],
        )
    })
    .await?;
    Ok(was_in_inbox)
}

/// Undo for `trash_thread`. Gmail's untrash only removes TRASH (trashing dropped INBOX), so
/// `restore_inbox` (the value `trash_thread` returned) re-adds INBOX on both sides — only for
/// conversations that really were in the inbox; a trashed sent-only thread stays out of it.
#[tauri::command]
async fn untrash_thread(
    state: State<'_, AppState>,
    account_id: String,
    thread_id: String,
    restore_inbox: bool,
) -> Result<(), String> {
    if let Some((config, password)) = imap_context(&state, &account_id).await? {
        let messages: Vec<MailMessage> = imap_thread_messages_fresh(&state, &account_id, &thread_id, &config, &password)
            .await?
            .into_iter()
            .filter(|m| m.label_ids.iter().any(|l| l == "TRASH"))
            .collect();
        // Back to the inbox, or to the archive for conversations that weren't in the inbox.
        let add = match (&config.folders.archive, restore_inbox) {
            (Some(archive), false) => vec![imap::folders::label_for_folder(archive, &config.folders)],
            _ => vec!["INBOX".to_string()],
        };
        return imap_label_change(&state, &account_id, config, password, messages, add, vec!["TRASH".into()]).await;
    }
    state.gmail.untrash_thread(&account_id, &thread_id).await?;
    let inbox = if restore_inbox {
        state
            .gmail
            .modify_thread_labels(&account_id, &thread_id, &["INBOX"], &[])
            .await
    } else {
        Ok(())
    };
    let add: Vec<String> = if restore_inbox && inbox.is_ok() { vec!["INBOX".to_string()] } else { vec![] };
    db_call(&state.db, move |db| {
        db.apply_label_delta(&account_id, Some(&thread_id), None, &add, &["TRASH".to_string()])
    })
    .await?;
    inbox.map_err(|e| {
        if i18n::is_en() {
            format!("Restored from the trash, but not moved to the inbox: {e}")
        } else {
            format!("Aus dem Papierkorb geholt, aber nicht in den Posteingang verschoben: {e}")
        }
    })
}

/// The attachment paths come from the frontend: only accept absolute paths to existing
/// regular files outside XCMail's data directory (see `AppPaths::check_attachment_path`).
fn check_attachment_paths(state: &AppState, request: &ComposeRequest) -> Result<(), String> {
    request
        .attachment_paths
        .iter()
        .try_for_each(|p| state.paths.check_attachment_path(p))
}

#[tauri::command]
async fn send_mail(state: State<'_, AppState>, request: ComposeRequest) -> Result<String, String> {
    check_attachment_paths(&state, &request)?;
    let acc_id = request.account_id.clone();
    let account = db_call(&state.db, move |db| db.get_account(&acc_id))
        .await?
        .ok_or_else(|| i18n::tr("Account nicht gefunden", "Account not found"))?;
    if let Some((config, password)) = imap_context(&state, &account.id).await? {
        imap_send(&state, &account, config, password, &request).await?;
        remove_staged_attachments(&state, &request.attachment_paths);
        return Ok(String::new());
    }
    let id = state
        .gmail
        .send_message(&account.email, &account.display_name, &request)
        .await?;
    // Copies of dropped files are no longer needed once the mail is sent.
    remove_staged_attachments(&state, &request.attachment_paths);
    Ok(id)
}

const MAX_STAGED_ATTACHMENT_BYTES: usize = 25 * 1024 * 1024;

fn outgoing_dir(state: &AppState) -> std::path::PathBuf {
    state.paths.attachments_dir.join("outgoing")
}

/// Stores a file the user dragged into the compose window and returns its path; afterwards
/// it is attached like a file picked in the dialog. HTML5 drag & drop only gives the page the
/// file's content (no path), which arrives here as the raw IPC body; the file name comes in
/// the `X-File-Name` header (URI-encoded). Each file gets its own folder so the original
/// name is kept even when two dropped files share it.
#[tauri::command]
async fn stage_attachment(state: State<'_, AppState>, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(i18n::tr("Ungültige Anhangsdaten", "Invalid attachment data"));
    };
    if bytes.len() > MAX_STAGED_ATTACHMENT_BYTES {
        return Err(i18n::tr(
            "Anhänge dürfen höchstens 25 MiB groß sein.",
            "Attachments can be at most 25 MiB.",
        ));
    }
    let raw_name = request
        .headers()
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("anhang");
    let decoded: String = url::form_urlencoded::parse(format!("n={raw_name}").as_bytes())
        .find(|(k, _)| k == "n")
        .map(|(_, v)| v.into_owned())
        .unwrap_or_else(|| "anhang".to_string());
    let file_name = sanitize_file_name(&decoded);

    let dir = outgoing_dir(&state).join(uuid::Uuid::new_v4().simple().to_string());
    let target = dir.join(&file_name);
    let data = bytes.clone();
    let path = target.clone();
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        fs::write(&path, data).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(target.to_string_lossy().to_string())
}

/// Deletes staged copies (only files inside the outgoing folder, never the user's own files).
fn remove_staged_attachments(state: &AppState, paths: &[String]) {
    let Ok(outgoing) = outgoing_dir(state).canonicalize() else { return };
    for p in paths {
        let Ok(file) = std::path::Path::new(p).canonicalize() else { continue };
        if file.starts_with(&outgoing) {
            let _ = fs::remove_file(&file);
            if let Some(parent) = file.parent() {
                if parent != outgoing {
                    let _ = fs::remove_dir(parent);
                }
            }
        }
    }
}

#[tauri::command]
async fn save_gmail_draft(state: State<'_, AppState>, request: ComposeRequest) -> Result<String, String> {
    check_attachment_paths(&state, &request)?;
    let acc_id = request.account_id.clone();
    let account = db_call(&state.db, move |db| db.get_account(&acc_id))
        .await?
        .ok_or_else(|| i18n::tr("Account nicht gefunden", "Account not found"))?;
    if let Some((mut config, password)) = imap_context(&state, &account.id).await? {
        let mut draft = request.clone();
        let no_recipient = draft.to.trim().is_empty()
            && draft.cc.as_deref().unwrap_or("").trim().is_empty()
            && draft.bcc.as_deref().unwrap_or("").trim().is_empty();
        if no_recipient {
            // A draft may not have recipients yet; the MIME builder needs one.
            draft.to = account.email.clone();
        }
        let raw = build_raw(&account.email, &account.display_name, &draft).await?;
        let mut session = imap_open(&config, &password).await?;
        let result = async {
            let (drafts, changed) =
                imap::actions::ensure_role_folder(&mut session, &mut config, imap::actions::Role::Drafts).await?;
            imap::actions::append(&mut session, &drafts, "(\\Draft \\Seen)", &raw).await?;
            Ok::<bool, String>(changed)
        }
        .await;
        let _ = session.logout().await;
        if result? {
            let to_save = config.clone();
            db_call(&state.db, move |db| db.upsert_imap_config(&to_save)).await?;
        }
        request_imap_resync(&state, &account.id);
        return Ok(String::new());
    }
    let msg_id = state
        .gmail
        .create_draft(&account.email, &account.display_name, &request)
        .await?;
    if !msg_id.is_empty() {
        if let Ok(Some(msg)) = state.gmail.get_message(&request.account_id, &msg_id).await {
            let _ = db_call(&state.db, move |db| db.upsert_messages(&[msg])).await;
        }
    }
    Ok(msg_id)
}

#[tauri::command]
async fn download_and_open_attachment(
    state: State<'_, AppState>,
    account_id: String,
    message_id: String,
    attachment_id: String,
    file_name: String,
    allow_dangerous: Option<bool>,
) -> Result<String, String> {
    let safe_name = sanitize_file_name(&file_name);
    // Files that can run code are not opened without an explicit confirmation from the user.
    // The frontend recognises this error prefix and asks first.
    if is_dangerous_file(&safe_name) && !allow_dangerous.unwrap_or(false) {
        return Err(format!("{DANGEROUS_ATTACHMENT_PREFIX}{safe_name}"));
    }

    let bytes = attachment_bytes(&state, &account_id, &message_id, &attachment_id, &mut None).await?;
    let safe_id: String = message_id.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
    let target = state.paths.attachments_dir.join(format!("{safe_id}_{safe_name}"));
    fs::write(&target, bytes).map_err(|e| e.to_string())?;
    mark_as_downloaded_from_internet(&target);
    let path_str = target.to_string_lossy().to_string();

    tauri_plugin_opener::open_path(&path_str, None::<&str>).map_err(|e| e.to_string())?;

    Ok(path_str)
}

const DANGEROUS_ATTACHMENT_PREFIX: &str = "DANGEROUS_ATTACHMENT:";

/// Makes an attachment name safe to use as a Windows file name. Besides reserved characters
/// this strips control characters and bidi overrides, which are used to disguise
/// "rechnung\u{202E}fdp.exe" as "rechnungexe.pdf".
fn sanitize_file_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .filter(|c| !matches!(c, '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}'))
        .map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    // Windows silently drops trailing dots and spaces, which would change the extension.
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']).to_string();
    if trimmed.is_empty() {
        "anhang".to_string()
    } else {
        trimmed
    }
}

fn is_dangerous_file(name: &str) -> bool {
    const DANGEROUS: &[&str] = &[
        "exe", "com", "scr", "pif", "bat", "cmd", "msi", "msp", "mst", "msc", "ps1", "psm1", "psd1",
        "vbs", "vbe", "js", "jse", "wsf", "wsh", "wsc", "hta", "lnk", "url", "reg", "cpl", "jar",
        "dll", "scf", "inf", "sct", "chm", "iso", "img", "vhd", "vhdx", "appx", "appxbundle", "msix",
        "msixbundle", "appref-ms", "application", "gadget", "xll", "library-ms", "settingcontent-ms",
        "diagcab", "search-ms", "website", "ade", "adp", "mde", "accde",
    ];
    name.rsplit_once('.')
        .map(|(_, ext)| DANGEROUS.contains(&ext.to_ascii_lowercase().as_str()))
        .unwrap_or(false)
}

/// Adds the "Mark of the Web" (Zone.Identifier stream, Internet zone) like a browser does,
/// so SmartScreen and Office Protected View treat the file as coming from the internet.
fn mark_as_downloaded_from_internet(path: &std::path::Path) {
    #[cfg(windows)]
    {
        let mut ads = path.as_os_str().to_owned();
        ads.push(":Zone.Identifier");
        let _ = fs::write(std::path::PathBuf::from(ads), "[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    #[cfg(not(windows))]
    let _ = path;
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !url.starts_with("http://") && !url.starts_with("https://") && !url.starts_with("mailto:") {
        return Err(i18n::tr("Ungültige URL", "Invalid URL"));
    }
    tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| e.to_string())
}

/// Largest image "Bild speichern unter…" writes.
const MAX_SAVED_IMAGE_BYTES: usize = 25 * 1024 * 1024;

/// "Bild speichern unter…": writes an image (data: URI or http(s) URL) to the path the user
/// picked in the save dialog. The path is checked by `AppPaths::check_image_save_path`.
#[tauri::command]
async fn save_image_from_src(state: State<'_, AppState>, src: String, target_path: String) -> Result<(), String> {
    let target = state.paths.check_image_save_path(&target_path)?;
    let too_large = || i18n::tr("Das Bild ist zu groß (maximal 25 MiB).", "The image is too large (max. 25 MiB).");
    let load_failed = |detail: String| {
        if i18n::is_en() {
            format!("Couldn't load the image{detail}")
        } else {
            format!("Bild konnte nicht geladen werden{detail}")
        }
    };

    let bytes = if let Some(rest) = src.strip_prefix("data:") {
        let (_, b64) = rest
            .split_once(";base64,")
            .ok_or_else(|| i18n::tr("Nicht unterstütztes Data-URI-Format", "Unsupported data URI format"))?;
        if b64.len() / 4 * 3 > MAX_SAVED_IMAGE_BYTES {
            return Err(too_large());
        }
        use base64::Engine;
        base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|e| e.to_string())?
    } else if src.starts_with("http://") || src.starts_with("https://") {
        let mut resp = state
            .http
            .get(&src)
            .timeout(std::time::Duration::from_secs(20))
            .send()
            .await
            .map_err(|e| load_failed(format!(": {e}")))?;
        if !resp.status().is_success() {
            return Err(load_failed(format!(" ({})", resp.status())));
        }
        if resp.content_length().is_some_and(|n| n > MAX_SAVED_IMAGE_BYTES as u64) {
            return Err(too_large());
        }
        let mut raw = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| load_failed(format!(": {e}")))?
        {
            if raw.len() + chunk.len() > MAX_SAVED_IMAGE_BYTES {
                return Err(too_large());
            }
            raw.extend_from_slice(&chunk);
        }
        raw
    } else {
        return Err(i18n::tr("Nicht unterstützte Bildquelle", "Unsupported image source"));
    };

    tokio::fs::write(&target, bytes).await.map_err(|e| e.to_string())
}

/// How much of a raw source "Original anzeigen" shows. Attachments make sources huge; the
/// full source can still be saved with "Als .eml speichern".
const MAX_RAW_SOURCE_DISPLAY_BYTES: usize = 2 * 1024 * 1024;

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct RawMessageResult {
    source: String,
    /// Size of the complete raw source in bytes.
    total_bytes: usize,
    /// True when `source` is only the beginning of the source.
    truncated: bool,
}

/// The first `max_bytes` of `text` at most, cut after the last complete line when there is
/// one (otherwise at a char boundary).
fn truncate_at_line(text: &str, max_bytes: usize) -> &str {
    if text.len() <= max_bytes {
        return text;
    }
    let mut end = max_bytes;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    let head = &text[..end];
    match head.rfind('\n') {
        Some(i) => &head[..=i],
        None => head,
    }
}

/// "Original anzeigen": the raw RFC 822 source of a message as text. MIME-encoded parts
/// stay encoded; sources above MAX_RAW_SOURCE_DISPLAY_BYTES are cut.
#[tauri::command]
async fn get_raw_message(
    state: State<'_, AppState>,
    account_id: String,
    message_id: String,
) -> Result<RawMessageResult, String> {
    let bytes = raw_message(&state, &account_id, &message_id).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let text = String::from_utf8_lossy(&bytes);
        let shown = truncate_at_line(&text, MAX_RAW_SOURCE_DISPLAY_BYTES);
        RawMessageResult {
            truncated: shown.len() < text.len(),
            source: shown.to_string(),
            total_bytes: bytes.len(),
        }
    })
    .await
    .map_err(|e| {
        if i18n::is_en() {
            format!("Couldn't process the message source: {e}")
        } else {
            format!("Quelltext konnte nicht verarbeitet werden: {e}")
        }
    })
}

/// "Als .eml speichern": writes the complete raw source to the path picked in the save
/// dialog. The path is checked by `AppPaths::check_eml_save_path`.
#[tauri::command]
async fn save_raw_message(
    state: State<'_, AppState>,
    account_id: String,
    message_id: String,
    target_path: String,
) -> Result<(), String> {
    let target = state.paths.check_eml_save_path(&target_path)?;
    let bytes = raw_message(&state, &account_id, &message_id).await?;
    tokio::fs::write(&target, bytes).await.map_err(|e| e.to_string())?;
    // Opening the .eml in a mail program shows its attachments: treat them as downloaded.
    mark_as_downloaded_from_internet(&target);
    Ok(())
}

#[tauri::command]
async fn list_calendars(state: State<'_, AppState>, account_id: Option<String>) -> Result<Vec<CalendarInfo>, String> {
    db_call(&state.db, move |db| db.list_calendars(account_id.as_deref())).await
}

#[tauri::command]
async fn set_calendar_visibility(
    state: State<'_, AppState>,
    account_id: String,
    calendar_id: String,
    is_visible: bool,
) -> Result<(), String> {
    db_call(&state.db, move |db| {
        db.set_calendar_visibility(&account_id, &calendar_id, is_visible)
    })
    .await
}

#[tauri::command]
async fn sync_calendar_now(state: State<'_, AppState>, account_id: Option<String>) -> Result<usize, String> {
    let target_accounts: Vec<String> = match account_id {
        Some(id) => {
            require_google(&state, &id).await?;
            vec![id]
        }
        // Calendars exist only for Google accounts.
        None => db_call(&state.db, |db| db.list_accounts())
            .await?
            .into_iter()
            .filter(|a| a.kind == AccountKind::Google)
            .map(|a| a.id)
            .collect(),
    };

    let mut total = 0usize;
    let mut last_err: Option<String> = None;

    for acc_id in target_accounts {
        match state.calendar.list_calendars(&acc_id).await {
            Ok(cals) => {
                let to_store = cals.clone();
                db_call(&state.db, move |db| db.upsert_calendars(&to_store)).await?;
                for cal in cals {
                    if let Ok(n) = sync_calendar_into_db(&state, &acc_id, &cal.id).await {
                        total += n;
                    }
                }
            }
            Err(err) => {
                if let Ok(n) = sync_calendar_into_db(&state, &acc_id, "primary").await {
                    total += n;
                }
                last_err = Some(err);
            }
        }
    }

    if let Some(err) = last_err {
        return Err(err);
    }
    Ok(total)
}

#[tauri::command]
async fn list_calendar_events(
    state: State<'_, AppState>,
    account_id: Option<String>,
    start_ms: i64,
    end_ms: i64,
) -> Result<Vec<CalendarEvent>, String> {
    db_call(&state.db, move |db| db.list_events(account_id.as_deref(), start_ms, end_ms)).await
}

#[tauri::command]
async fn upsert_calendar_event(
    state: State<'_, AppState>,
    request: UpsertEventRequest,
) -> Result<CalendarEvent, String> {
    require_google(&state, &request.account_id).await?;
    let ev = state.calendar.upsert_event(&request).await?;
    let to_store = ev.clone();
    db_call(&state.db, move |db| db.upsert_events(&[to_store])).await?;
    Ok(ev)
}

#[tauri::command]
async fn delete_calendar_event(
    state: State<'_, AppState>,
    account_id: String,
    calendar_id: Option<String>,
    event_id: String,
) -> Result<(), String> {
    require_google(&state, &account_id).await?;
    let cal = calendar_id.as_deref().filter(|s| !s.is_empty()).unwrap_or("primary");
    state.calendar.delete_event(&account_id, cal, &event_id).await?;
    db_call(&state.db, move |db| db.delete_events(&account_id, &[event_id])).await
}

#[tauri::command]
async fn search_contacts(
    state: State<'_, AppState>,
    account_id: String,
    query: Option<String>,
    limit: Option<i64>,
) -> Result<Vec<Contact>, String> {
    db_call(&state.db, move |db| {
        db.search_contacts(&account_id, query.as_deref(), limit.unwrap_or(200))
    })
    .await
}

#[tauri::command]
async fn upsert_contact(state: State<'_, AppState>, request: UpsertContactRequest) -> Result<Contact, String> {
    require_google(&state, &request.account_id).await?;
    let c = state.contacts.upsert_contact(&request).await?;
    let to_store = c.clone();
    db_call(&state.db, move |db| db.upsert_contacts(&[to_store])).await?;
    Ok(c)
}

#[tauri::command]
async fn delete_contact(
    state: State<'_, AppState>,
    account_id: String,
    resource_name: String,
) -> Result<(), String> {
    require_google(&state, &account_id).await?;
    state.contacts.delete_contact(&account_id, &resource_name).await?;
    db_call(&state.db, move |db| db.delete_contacts(&account_id, &[resource_name])).await
}

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> AppSettings {
    state.load_settings()
}

#[tauri::command]
fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<(), String> {
    i18n::set_language(&settings.language);
    state.save_settings(&settings)
}

#[tauri::command]
async fn sync_all_accounts(app: AppHandle, state: State<'_, AppState>) -> Result<Vec<SyncResult>, String> {
    let _guard = state.sync_lock.lock().await;
    let accounts = db_call(&state.db, |db| db.list_accounts()).await?;
    let mut results = Vec::new();
    for acc in accounts {
        // Started by the user (button, account connect, startup): refresh everything.
        let res = sync_single_account(&app, &state, &acc, true).await;
        results.push(res);
    }
    let _ = app.emit("sync-completed", &results);
    Ok(results)
}

async fn sync_single_account(
    app: &AppHandle,
    state: &AppState,
    account: &Account,
    force_secondary: bool,
) -> SyncResult {
    let mut new_inbox_count = 0usize;
    let mut updated_events = 0usize;
    let mut updated_contacts = 0usize;
    let mut latest_new: Option<MailMessage> = None;

    if account.kind == AccountKind::Imap {
        // Plain mail accounts: IMAP instead of the Gmail API; no calendar or contacts.
        let (count, latest, error) = match state.auth.load_password(&account.id) {
            Ok(Some(password)) => match imap::sync::sync_account(&state.db, account, &password).await {
                Ok(report) => {
                    let errors = (!report.folder_errors.is_empty()).then(|| report.folder_errors.join(" · "));
                    let count = report.new_inbox.len();
                    let latest = report.new_inbox.into_iter().max_by_key(|m| m.date_unix_ms);
                    (count, latest, errors)
                }
                Err(e) => (0, None, Some(format!("{}: {e}", account.email))),
            },
            Ok(None) => (
                0,
                None,
                Some(if i18n::is_en() {
                    format!("{}: Password missing, please reconnect the account in Settings.", account.email)
                } else {
                    format!("{}: Passwort fehlt, bitte das Konto in den Einstellungen neu verbinden.", account.email)
                }),
            ),
            Err(e) => (0, None, Some(e)),
        };
        notify_new_mail(app, state, count, latest);
        return SyncResult {
            account_id: account.id.clone(),
            new_inbox_count: count,
            updated_events: 0,
            updated_contacts: 0,
            error,
        };
    }

    // 1. Mail sync
    let mut primary_stale = false;
    let mail_res: Result<(), String> = async {
        let acc_id = account.id.clone();
        let cursor = db_call(&state.db, move |db| db.get_sync_cursor(&acc_id, "mail")).await?;
        let acc_id = account.id.clone();
        if db_call(&state.db, move |db| db.get_sync_cursor(&acc_id, "mail_primary")).await?.is_none() {
            primary_stale = true;
        }
        if let Some(hist_id) = cursor {
            let (latest_hist, added, deleted, changed, expired) =
                state.gmail.list_history(&account.id, &hist_id).await?;
            if expired {
                full_initial_mail_sync(state, &account.id).await?;
                primary_stale = true;
            } else {
                // Apply deletions and sort the changes: label-only changes of messages we
                // already store just need the new label set (format=minimal); messages we
                // don't have yet are fetched in full.
                let acc_id = account.id.clone();
                let added_ids = added.clone();
                let (already_stored, known_changed, unknown_changed) = db_call(&state.db, move |db| {
                    for del_id in &deleted {
                        let _ = db.delete_message(&acc_id, del_id);
                    }
                    // Only notify about mail we have never stored. A sync that is retried
                    // after a partial failure sees the same "added" IDs again.
                    let already_stored: std::collections::HashSet<String> = added_ids
                        .into_iter()
                        .filter(|id| db.message_exists(&acc_id, id).unwrap_or(true))
                        .collect();
                    let (known, unknown): (Vec<String>, Vec<String>) = changed
                        .into_iter()
                        .partition(|id| db.message_exists(&acc_id, id).unwrap_or(false));
                    Ok((already_stored, known, unknown))
                })
                .await?;

                let added_set: std::collections::HashSet<&str> = added.iter().map(|s| s.as_str()).collect();
                let mut to_fetch = added.clone();
                to_fetch.extend(unknown_changed);
                let (fetched, mut failed) = state.gmail.fetch_messages(&account.id, to_fetch).await;
                let (label_sets, label_failed) = state.gmail.fetch_label_sets(&account.id, known_changed).await;
                failed.extend(label_failed);

                let mut newly_seen: Vec<MailMessage> = fetched
                    .iter()
                    .filter(|m| {
                        added_set.contains(m.id.as_str())
                            && m.is_unread
                            && m.label_ids.iter().any(|l| l == "INBOX")
                            && !already_stored.contains(&m.id)
                    })
                    .cloned()
                    .collect();

                if !fetched.is_empty() || !label_sets.is_empty() {
                    primary_stale = true;
                    let acc_id = account.id.clone();
                    db_call(&state.db, move |db| {
                        db.upsert_messages(&fetched)?;
                        for (id, labels) in &label_sets {
                            db.update_message_labels(&acc_id, id, labels)?;
                        }
                        Ok(())
                    })
                    .await?;
                }
                new_inbox_count += newly_seen.len();
                if let Some(m) = newly_seen.pop() {
                    latest_new = Some(m);
                }
                if !failed.is_empty() {
                    // Keep the old cursor so the next sync asks Gmail for the same changes
                    // again; otherwise these messages would never be fetched.
                    return Err(messages_not_loaded(failed.len()));
                }
                let acc_id = account.id.clone();
                db_call(&state.db, move |db| db.set_sync_cursor(&acc_id, "mail", &latest_hist)).await?;
            }
        } else {
            full_initial_mail_sync(state, &account.id).await?;
            primary_stale = true;
        }
        if primary_stale {
            // Secondary to the sync itself: on failure the tabs keep the previous sorting.
            let _ = refresh_gmail_primary(state, &account.id).await;
        }
        Ok(())
    }
    .await;

    // A mail error no longer skips calendar and contacts; it is reported in the result.
    let mail_error = mail_res.err().map(|e| format!("{}: {e}", account.email));

    // Calendar and contacts change rarely and a calendar sync downloads the whole window, so
    // background syncs only refresh them every few minutes. Manual syncs always do.
    let run_secondary = {
        let mut last = state.last_secondary_sync.lock().unwrap_or_else(|e| e.into_inner());
        let due = force_secondary
            || last
                .get(&account.id)
                .map_or(true, |t| t.elapsed() >= SECONDARY_SYNC_INTERVAL);
        if due {
            last.insert(account.id.clone(), std::time::Instant::now());
        }
        due
    };

    // 2. Calendar sync (best-effort across all calendars)
    if run_secondary {
        match state.calendar.list_calendars(&account.id).await {
            Ok(cals) => {
                let to_store = cals.clone();
                let _ = db_call(&state.db, move |db| db.upsert_calendars(&to_store)).await;
                for cal in cals {
                    if let Ok(n) = sync_calendar_into_db(state, &account.id, &cal.id).await {
                        updated_events += n;
                    }
                }
            }
            Err(_) => {
                if let Ok(n) = sync_calendar_into_db(state, &account.id, "primary").await {
                    updated_events = n;
                }
            }
        }
    }

    // 3. Contacts sync (best-effort, same interval as the calendar)
    let con_cursor = if run_secondary {
        let acc_id = account.id.clone();
        db_call(&state.db, move |db| db.get_sync_cursor(&acc_id, "contacts")).await.ok()
    } else {
        None
    };
    if let Some(con_cursor) = con_cursor {
        if let Ok((mut cons, mut del, mut next_st, expired)) =
            state.contacts.sync_contacts(&account.id, con_cursor.as_deref()).await
        {
            if expired {
                if let Ok((c2, d2, st2, _)) = state.contacts.sync_contacts(&account.id, None).await {
                    cons = c2;
                    del = d2;
                    next_st = st2;
                }
            }
            updated_contacts = cons.len();
            let acc_id = account.id.clone();
            let _ = db_call(&state.db, move |db| {
                let _ = db.delete_contacts(&acc_id, &del);
                let _ = db.upsert_contacts(&cons);
                if let Some(st) = next_st {
                    let _ = db.set_sync_cursor(&acc_id, "contacts", &st);
                }
                Ok(())
            })
            .await;
        }
    }

    notify_new_mail(app, state, new_inbox_count, latest_new);

    SyncResult {
        account_id: account.id.clone(),
        new_inbox_count,
        updated_events,
        updated_contacts,
        error: mail_error,
    }
}

/// While IDLE reports an IMAP account's inbox live, background polling only needs to catch
/// the rest (other folders, flags from other devices): every few minutes instead of every
/// interval, so the server doesn't see a login every 30 seconds.
const IMAP_POLL_WITH_IDLE: std::time::Duration = std::time::Duration::from_secs(5 * 60);

fn imap_poll_due(state: &AppState, account: &Account) -> bool {
    if account.kind != AccountKind::Imap || !state.idle.is_live(&account.id) {
        return true;
    }
    let mut last = state.last_imap_poll.lock().unwrap_or_else(|e| e.into_inner());
    let due = last.get(&account.id).is_none_or(|t| t.elapsed() >= IMAP_POLL_WITH_IDLE);
    if due {
        last.insert(account.id.clone(), std::time::Instant::now());
    }
    due
}

/// Windows notification for new inbox mail (respecting Einstellungen → Benachrichtigungen).
fn notify_new_mail(app: &AppHandle, state: &AppState, count: usize, latest: Option<MailMessage>) {
    let settings = state.load_settings();
    if count == 0 || !settings.notifications_enabled {
        return;
    }
    let Some(msg) = latest else { return };
    // A click on the notification opens this conversation (see the on_action handler in setup).
    let (account_id, thread_id) = (msg.account_id.clone(), msg.thread_id.clone());
    let title = if count == 1 {
        msg.from_name
    } else if i18n::is_en() {
        format!("{} (+{} more)", msg.from_name, count - 1)
    } else {
        format!("{} (+{} weitere)", msg.from_name, count - 1)
    };
    let body = if settings.notification_preview {
        format!("{} — {}", msg.subject, msg.snippet)
    } else if count == 1 {
        i18n::tr("Neue E-Mail", "New email")
    } else if i18n::is_en() {
        format!("{count} new emails")
    } else {
        format!("{count} neue E-Mails")
    };
    let _ = app
        .notification()
        .builder()
        .title(title)
        .body(body)
        .extra("accountId", account_id)
        .extra("threadId", thread_id)
        .show();
}

const SECONDARY_SYNC_INTERVAL: std::time::Duration = std::time::Duration::from_secs(5 * 60);

/// Downloads one calendar's sync window and makes the local copy match it: upserts what
/// Google returned and removes local events of that calendar that are gone.
async fn sync_calendar_into_db(state: &AppState, account_id: &str, calendar_id: &str) -> Result<usize, String> {
    let batch = state.calendar.sync_events_for_calendar(account_id, calendar_id).await?;
    let count = batch.events.len();
    let (acc_id, cal_id) = (account_id.to_string(), calendar_id.to_string());
    db_call(&state.db, move |db| {
        let keep: std::collections::HashSet<String> = batch.events.iter().map(|e| e.id.clone()).collect();
        db.delete_events(&acc_id, &batch.deleted)?;
        db.upsert_events(&batch.events)?;
        db.prune_calendar_window(&acc_id, &cal_id, batch.window_start_ms, batch.window_end_ms, &keep)?;
        Ok(())
    })
    .await?;
    Ok(count)
}

/// Sync error when some messages couldn't be fetched (they are retried next time).
fn messages_not_loaded(count: usize) -> String {
    if i18n::is_en() {
        format!("{count} message(s) couldn't be loaded, retrying on the next sync.")
    } else {
        format!("{count} Nachricht(en) konnten nicht geladen werden, erneuter Versuch beim nächsten Sync.")
    }
}

async fn full_initial_mail_sync(state: &AppState, account_id: &str) -> Result<(), String> {
    use std::collections::HashSet;
    let (_, history_id) = state.gmail.get_profile(account_id).await?;
    let inbox_ids = state.gmail.list_message_ids(account_id, Some("INBOX"), None, 50).await?;
    let sent_ids = state.gmail.list_message_ids(account_id, Some("SENT"), None, 15).await?;
    let mut ids = inbox_ids.clone();
    for id in &sent_ids {
        if !ids.contains(id) {
            ids.push(id.clone());
        }
    }
    let (messages, failed) = state.gmail.fetch_messages(account_id, ids).await;

    // The window each label was re-listed for: from its oldest fetched message on. Local
    // messages with that label inside the window that weren't fetched again are gone on the
    // server (this matters after expired history, when deletions were never reported).
    let fetched: HashSet<String> = messages.iter().map(|m| m.id.clone()).collect();
    let windows: Vec<(&'static str, i64)> = [("INBOX", &inbox_ids), ("SENT", &sent_ids)]
        .into_iter()
        .filter_map(|(label, listed)| {
            let listed: HashSet<&str> = listed.iter().map(String::as_str).collect();
            messages
                .iter()
                .filter(|m| listed.contains(m.id.as_str()))
                .map(|m| m.date_unix_ms)
                .min()
                .map(|oldest| (label, oldest))
        })
        .collect();

    db_call(&state.db, move |db| db.upsert_messages(&messages)).await?;
    if !failed.is_empty() {
        // Don't set the cursor (or prune): the next sync repeats the initial load instead of
        // starting incremental sync with holes in the mailbox.
        return Err(messages_not_loaded(failed.len()));
    }
    let acc_id = account_id.to_string();
    db_call(&state.db, move |db| {
        for (label, oldest) in &windows {
            db.prune_label_window(&acc_id, label, *oldest, &fetched)?;
        }
        db.set_sync_cursor(&acc_id, "mail", &history_id)
    })
    .await
}

/// Connection settings and password of a plain mail account; None for Google accounts.
async fn imap_context(state: &AppState, account_id: &str) -> Result<Option<(ImapAccountConfig, String)>, String> {
    let id = account_id.to_string();
    if db_call(&state.db, move |db| db.account_kind(&id)).await? != Some(AccountKind::Imap) {
        return Ok(None);
    }
    let id = account_id.to_string();
    let config = db_call(&state.db, move |db| db.get_imap_config(&id))
        .await?
        .ok_or_else(|| {
            i18n::tr(
                "Für dieses Konto fehlen die Server-Einstellungen.",
                "The server settings for this account are missing.",
            )
        })?;
    let password = state.auth.load_password(account_id)?.ok_or_else(|| {
        i18n::tr(
            "Passwort fehlt: bitte das Konto in den Einstellungen neu verbinden.",
            "Password missing: please reconnect the account in Settings.",
        )
    })?;
    Ok(Some((config, password)))
}

async fn imap_open(config: &ImapAccountConfig, password: &str) -> Result<imap::connect::ImapSession, String> {
    imap::connect::open(&config.imap, &config.username, password)
        .await
        .map_err(String::from)
}

/// After a change on an IMAP server: sync that account soon (debounced with IDLE reports),
/// so moved messages get their new ids and appear in their new folder.
fn request_imap_resync(state: &AppState, account_id: &str) {
    if let Some(tx) = state.imap_resync.get() {
        let _ = tx.send(account_id.to_string());
    }
}

/// Runs a Gmail-style label change (archive, trash, read, star, move) on an IMAP server and
/// mirrors it locally.
async fn imap_label_change(
    state: &AppState,
    account_id: &str,
    mut config: ImapAccountConfig,
    password: String,
    messages: Vec<MailMessage>,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<(), String> {
    if messages.is_empty() {
        return Ok(());
    }
    let mut session = imap_open(&config, &password).await?;
    let result = imap::actions::apply_label_change(&mut session, &mut config, &messages, &add, &remove).await;
    let _ = session.logout().await;
    let (local, config_changed) = result?;
    if config_changed {
        let to_save = config.clone();
        db_call(&state.db, move |db| db.upsert_imap_config(&to_save)).await?;
    }
    let acc = account_id.to_string();
    db_call(&state.db, move |db| {
        for (id, add, remove) in &local {
            db.apply_label_delta(&acc, None, Some(id), add, remove)?;
        }
        Ok(())
    })
    .await?;
    request_imap_resync(state, account_id);
    Ok(())
}

async fn imap_thread_messages(state: &AppState, account_id: &str, thread_id: &str) -> Result<Vec<MailMessage>, String> {
    let (acc, tid) = (account_id.to_string(), thread_id.to_string());
    db_call(&state.db, move |db| db.get_thread_messages(&acc, &tid)).await
}

/// The thread's messages with their current server positions. Right after a move the local
/// copies still carry their old folder/UID (the follow-up sync runs a moment later); acting on
/// them then would miss. In that case the account is synced first.
async fn imap_thread_messages_fresh(
    state: &AppState,
    account_id: &str,
    thread_id: &str,
    config: &ImapAccountConfig,
    password: &str,
) -> Result<Vec<MailMessage>, String> {
    let messages = imap_thread_messages(state, account_id, thread_id).await?;
    let stale = messages.iter().any(|m| {
        imap::folders::split_message_id(&m.id).is_some_and(|(folder, _, _)| {
            !m.label_ids.contains(&imap::folders::label_for_folder(folder, &config.folders))
        })
    });
    if !stale {
        return Ok(messages);
    }
    let id = account_id.to_string();
    if let Some(account) = db_call(&state.db, move |db| db.get_account(&id)).await? {
        let _ = imap::sync::sync_account(&state.db, &account, password).await;
    }
    imap_thread_messages(state, account_id, thread_id).await
}

async fn imap_message(state: &AppState, account_id: &str, message_id: &str) -> Result<Vec<MailMessage>, String> {
    let (acc, mid) = (account_id.to_string(), message_id.to_string());
    Ok(db_call(&state.db, move |db| db.get_message(&acc, &mid)).await?.into_iter().collect())
}

/// The raw message: from the IMAP server or from Gmail.
async fn raw_message(state: &AppState, account_id: &str, message_id: &str) -> Result<Vec<u8>, String> {
    if let Some((config, password)) = imap_context(state, account_id).await? {
        let mut session = imap_open(&config, &password).await?;
        let raw = imap::actions::fetch_raw(&mut session, message_id).await;
        let _ = session.logout().await;
        return raw;
    }
    state.gmail.get_raw_message(account_id, message_id).await
}

/// Bytes of one attachment. IMAP attachments come out of the raw message, which is fetched at
/// most once per `raw_cache`.
async fn attachment_bytes(
    state: &AppState,
    account_id: &str,
    message_id: &str,
    attachment_id: &str,
    raw_cache: &mut Option<Vec<u8>>,
) -> Result<Vec<u8>, String> {
    let id = account_id.to_string();
    if db_call(&state.db, move |db| db.account_kind(&id)).await? == Some(AccountKind::Imap) {
        if raw_cache.is_none() {
            *raw_cache = Some(raw_message(state, account_id, message_id).await?);
        }
        let index: usize = attachment_id.parse().map_err(|_| i18n::tr("Unbekannter Anhang", "Unknown attachment"))?;
        return imap::actions::attachment_bytes(raw_cache.as_deref().unwrap_or_default(), index);
    }
    state.gmail.download_attachment(account_id, message_id, attachment_id).await
}

/// Builds the message off the async workers (it reads attachment files).
async fn build_raw(email: &str, name: &str, request: &ComposeRequest) -> Result<Vec<u8>, String> {
    let (email, name, request) = (email.to_string(), name.to_string(), request.clone());
    tauri::async_runtime::spawn_blocking(move || gmail::build_mime_raw(&email, &name, &request))
        .await
        .map_err(|e| e.to_string())?
}

/// Sends over SMTP and files a copy in Sent (unless the server does that itself).
async fn imap_send(state: &AppState, account: &Account, mut config: ImapAccountConfig, password: String, request: &ComposeRequest) -> Result<(), String> {
    let raw = build_raw(&account.email, &account.display_name, request).await?;
    let envelope = gmail::smtp_envelope(&account.email, request)?;
    imap::smtp::send(&config.smtp, &config.username, &password, &envelope, &gmail::strip_bcc_header(&raw)).await?;
    if !config.server_saves_sent {
        // The mail is out; a failed Sent copy must not make the user send it again.
        let copy = async {
            let mut session = imap_open(&config, &password).await?;
            let result = async {
                let (sent, changed) =
                    imap::actions::ensure_role_folder(&mut session, &mut config, imap::actions::Role::Sent).await?;
                imap::actions::append(&mut session, &sent, "(\\Seen)", &raw).await?;
                Ok::<bool, String>(changed)
            }
            .await;
            let _ = session.logout().await;
            result
        }
        .await;
        match copy {
            Ok(true) => {
                let to_save = config.clone();
                let _ = db_call(&state.db, move |db| db.upsert_imap_config(&to_save)).await;
            }
            Ok(false) => {}
            Err(e) => eprintln!("Copy to Sent failed: {e}"),
        }
    }
    request_imap_resync(state, &account.id);
    Ok(())
}

fn validate_imap_request(request: &ImapAccountRequest) -> Result<(), String> {
    let email = request.email.trim();
    if !email.contains('@') || email.starts_with('@') || email.ends_with('@') {
        return Err(i18n::tr("Bitte eine gültige E-Mail-Adresse angeben.", "Please enter a valid email address."));
    }
    if request.password.is_empty() {
        return Err(i18n::tr("Bitte das Passwort angeben.", "Please enter the password."));
    }
    let servers = [
        (&request.imap, i18n::tr("Posteingangsserver (IMAP)", "Incoming server (IMAP)")),
        (&request.smtp, i18n::tr("Postausgangsserver (SMTP)", "Outgoing server (SMTP)")),
    ];
    for (server, label) in servers {
        if server.host.trim().is_empty() || server.host.contains(char::is_whitespace) || server.port == 0 {
            return Err(if i18n::is_en() {
                format!("{label}: Check the server and port.")
            } else {
                format!("{label}: Server und Port prüfen.")
            });
        }
    }
    Ok(())
}

/// Logs in to both servers (in parallel) and reads the folder list.
async fn run_imap_test(request: &ImapAccountRequest) -> ImapTestResult {
    let imap = async {
        let mut session = imap::connect::open(&request.imap, &request.username, &request.password)
            .await
            .map_err(String::from)?;
        let result = imap::sync::list_folders(&mut session).await;
        let _ = session.logout().await;
        let (list, delimiter) = result?;
        Ok::<_, String>(imap::folders::detect_roles(&list, delimiter.as_deref()))
    };
    let smtp = imap::smtp::test(&request.smtp, &request.username, &request.password);
    let (imap, smtp) = tokio::join!(imap, smtp);
    ImapTestResult {
        folders: imap.as_ref().cloned().unwrap_or_default(),
        imap_error: imap.err(),
        smtp_error: smtp.err(),
    }
}

/// Finds the mail servers of an address's domain (for "Anderer Anbieter").
#[tauri::command]
async fn discover_mail_servers(email: String) -> Result<Option<DiscoveredServers>, String> {
    imap::discover::discover(&email).await
}

/// "Verbindung testen" in the add-account dialog.
#[tauri::command]
async fn test_imap_account(request: ImapAccountRequest) -> Result<ImapTestResult, String> {
    validate_imap_request(&request)?;
    Ok(run_imap_test(&request).await)
}

/// Adds a plain mail account, or updates one with the same address (new password or
/// servers). Only saved when both servers accept the login.
#[tauri::command]
async fn add_imap_account(state: State<'_, AppState>, request: ImapAccountRequest) -> Result<Account, String> {
    validate_imap_request(&request)?;
    let test = run_imap_test(&request).await;
    let errors: Vec<String> = [test.imap_error.clone(), test.smtp_error.clone()].into_iter().flatten().collect();
    if !errors.is_empty() {
        return Err(errors.join("\n"));
    }

    let email = request.email.trim().to_string();
    let id = format!("imap:{}", email.to_lowercase());
    let existing = db_call(&state.db, |db| db.list_accounts()).await?;
    let account = Account {
        id: id.clone(),
        email: email.clone(),
        display_name: Some(request.display_name.trim())
            .filter(|n| !n.is_empty())
            .unwrap_or(&email)
            .to_string(),
        avatar_url: None,
        granted_scopes: String::new(),
        is_default: existing.is_empty() || existing.iter().any(|a| a.id == id && a.is_default),
        unread_count: 0,
        kind: AccountKind::Imap,
    };
    let config = ImapAccountConfig {
        account_id: id.clone(),
        username: request.username.trim().to_string(),
        imap: ServerConfig { host: request.imap.host.trim().to_string(), ..request.imap.clone() },
        smtp: ServerConfig { host: request.smtp.host.trim().to_string(), ..request.smtp.clone() },
        provider: request.provider.clone(),
        folders: test.folders,
        server_saves_sent: request.server_saves_sent,
        delimiter: None,
    };
    state.auth.save_password(&id, &request.password)?;
    let (to_store, cfg) = (account.clone(), config);
    db_call(&state.db, move |db| {
        db.upsert_account(&to_store)?;
        db.upsert_imap_config(&cfg)
    })
    .await?;
    // Start instant delivery for it right away (or reconnect with the new password).
    state.idle.kick();
    Ok(account)
}

/// Folders of a plain mail account for the sidebar (standard folders and the user's own).
#[tauri::command]
async fn list_imap_folders(state: State<'_, AppState>, account_id: String) -> Result<Vec<ImapFolderInfo>, String> {
    let id = account_id.clone();
    let Some(config) = db_call(&state.db, move |db| db.get_imap_config(&id)).await? else {
        return Ok(Vec::new());
    };
    let names = db_call(&state.db, move |db| db.imap_folder_names(&account_id)).await?;
    let delimiter = config.delimiter.as_deref();
    Ok(names
        .iter()
        .map(|name| ImapFolderInfo {
            label: imap::folders::label_for_folder(name, &config.folders),
            name: imap::folders::display_name(name, delimiter),
            role: (config.folders.archive.as_deref() == Some(name.as_str())).then(|| "archive".to_string()),
        })
        .collect())
}

/// Server settings of a plain mail account (without the password), to edit them.
#[tauri::command]
async fn get_imap_account_settings(state: State<'_, AppState>, account_id: String) -> Result<Option<ImapAccountConfig>, String> {
    db_call(&state.db, move |db| db.get_imap_config(&account_id)).await
}

/// Commands that talk to Google's APIs (Gmail, Calendar, People) refuse plain mail accounts.
/// IMAP/SMTP accounts get their own code path for mail; calendar and contacts stay
/// Google-only.
async fn require_google(state: &AppState, account_id: &str) -> Result<(), String> {
    let id = account_id.to_string();
    match db_call(&state.db, move |db| db.account_kind(&id)).await? {
        Some(AccountKind::Imap) => Err(i18n::tr(
            "Diese Funktion gibt es nur für Google-Konten.",
            "This feature is only available for Google accounts.",
        )),
        _ => Ok(()),
    }
}

/// Command-line flag of the autostart launch: start in the tray without showing the window.
const START_MINIMIZED_ARG: &str = "--minimized";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let paths = AppPaths::new(None).expect("AppPaths konnte nicht initialisiert werden");
    let db = Arc::new(Database::open(&paths.db_path).expect("SQLite Datenbank konnte nicht geöffnet werden"));
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .expect("HTTP Client Fehler");
    let auth = Arc::new(GoogleAuth::new(http.clone(), paths.clone(), db.clone()));
    let gmail = Arc::new(GmailClient::new(http.clone(), auth.clone()));
    let calendar = Arc::new(CalendarClient::new(http.clone(), auth.clone()));
    let contacts = Arc::new(ContactsClient::new(http.clone(), auth.clone()));
    let image_http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(3))
        .build()
        .expect("HTTP Client Fehler");

    // Language of notifications, tray menu and messages, before anything shows text.
    if let Ok(raw) = fs::read_to_string(&paths.settings_path) {
        if let Ok(settings) = serde_json::from_str::<AppSettings>(&raw) {
            i18n::set_language(&settings.language);
        }
    } else {
        i18n::set_language("system");
    }

    let app_state = AppState {
        paths,
        db,
        auth,
        gmail,
        calendar,
        contacts,
        http,
        image_http,
        sync_lock: Arc::new(tokio::sync::Mutex::new(())),
        last_secondary_sync: std::sync::Mutex::new(std::collections::HashMap::new()),
        idle: Arc::new(imap_idle::IdleHub::default()),
        last_imap_poll: std::sync::Mutex::new(std::collections::HashMap::new()),
        imap_resync: std::sync::OnceLock::new(),
    };

    tauri::Builder::default()
        // Must be the first plugin. A second start (Start menu, "Launch XCMail" at the end of
        // the installer, clicking a notification) used to create another full instance with its
        // own tray icon and background sync on the same database; with "minimize to tray" these
        // piled up hidden in the background. Now the second process exits right away and the
        // running instance brings its window back (also out of the tray).
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // The autostart launch while XCMail already runs: nothing to show.
            if args.iter().any(|a| a == START_MINIMIZED_ARG) {
                return;
            }
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        // Clipboard access for the editor's context menu ("Einfügen"): the browser API needs a
        // permission WebView2 doesn't reliably grant.
        .plugin(tauri_plugin_clipboard_manager::init())
        // "Mit Windows starten": registers XCMail under HKCU\...\Run (the normal per-user
        // autostart, listed in Task Manager). The autostart launch passes --minimized.
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![START_MINIMIZED_ARG]),
        ))
        // Updates from GitHub Releases (latest.json, signature checked against the pubkey in
        // tauri.conf.json); the frontend decides when to check and asks before installing.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(app_state)
        .setup(|app| {
            // The main window is created hidden (tauri.conf.json "visible": false). A normal
            // start shows it; the autostart launch at Windows login stays in the tray, so sync
            // and notifications run without a window popping up. Opening XCMail again shows
            // the window (single-instance callback above).
            let start_minimized = std::env::args().any(|a| a == START_MINIMIZED_ARG);
            if !start_minimized {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            }

            // A click on a new-mail notification brings the window up and opens that
            // conversation. Windows reports it only while the toast is on screen; a click in
            // the Action Center starts XCMail again, which just shows the window.
            let notify_handle = app.handle().clone();
            let _ = app.notification().on_action(move |performed| {
                if performed.action_id() != "tap" {
                    return;
                }
                if let Some(w) = notify_handle.get_webview_window("main") {
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                }
                let extra = performed.notification().map(|n| n.extra());
                let field = |key: &str| extra.and_then(|e| e.get(key)).and_then(|v| v.as_str()).map(str::to_string);
                if let (Some(account_id), Some(thread_id)) = (field("accountId"), field("threadId")) {
                    let _ = notify_handle.emit(
                        "open-thread",
                        serde_json::json!({ "accountId": account_id, "threadId": thread_id }),
                    );
                }
            });

            // System Tray
            let open_i = MenuItem::with_id(app, "open", i18n::tr("XCMail öffnen", "Open XCMail"), true, None::<&str>)?;
            let quit_i = MenuItem::with_id(app, "quit", i18n::tr("Beenden", "Quit"), true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open_i, &quit_i])?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .tooltip("XCMail")
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => {
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            let _ = w.show();
                            let _ = w.set_focus();
                        }
                    }
                })
                .build(app)?;

            // Instant delivery: IMAP IDLE reports inbox changes; each report runs the normal
            // API sync for that account (a burst of reports becomes one sync).
            let (changed_tx, mut changed_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
            {
                let st = app.state::<AppState>();
                let _ = st.imap_resync.set(changed_tx.clone());
                imap_idle::spawn_supervisor(st.db.clone(), st.auth.clone(), st.idle.clone(), changed_tx);
            }
            let idle_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                while let Some(first) = changed_rx.recv().await {
                    let mut ids = std::collections::HashSet::from([first]);
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                    while let Ok(id) = changed_rx.try_recv() {
                        ids.insert(id);
                    }
                    let st = idle_handle.state::<AppState>();
                    let Ok(accounts) = db_call(&st.db, |db| db.list_accounts()).await else { continue };
                    let _guard = st.sync_lock.lock().await;
                    let mut results = Vec::new();
                    for acc in accounts.iter().filter(|a| ids.contains(&a.id)) {
                        results.push(sync_single_account(&idle_handle, &st, acc, false).await);
                    }
                    if !results.is_empty() {
                        let _ = idle_handle.emit("sync-completed", &results);
                    }
                }
            });

            // Background sync loop (polling: the safety net next to IDLE)
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    let interval = {
                        let st = handle.state::<AppState>();
                        st.load_settings().sync_interval_seconds.max(15)
                    };
                    tokio::time::sleep(std::time::Duration::from_secs(interval)).await;
                    let st = handle.state::<AppState>();
                    if let Ok(accounts) = db_call(&st.db, |db| db.list_accounts()).await {
                        if !accounts.is_empty() {
                            let _guard = st.sync_lock.lock().await;
                            let mut results = Vec::new();
                            for acc in accounts {
                                if !imap_poll_due(&st, &acc) {
                                    continue;
                                }
                                results.push(sync_single_account(&handle, &st, &acc, false).await);
                            }
                            let _ = handle.emit("sync-completed", &results);
                        }
                    }
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let st = window.app_handle().state::<AppState>();
                if st.load_settings().minimize_to_tray {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_config_status,
            import_client_config,
            list_accounts,
            connect_google_account,
            disconnect_google_account,
            get_idle_status,
            get_thread_labels,
            test_imap_account,
            discover_mail_servers,
            add_imap_account,
            get_imap_account_settings,
            list_imap_folders,
            remove_imported_client_config,
            get_folder_counts,
            list_threads,
            search_gmail_remote,
            load_older_mail,
            get_thread_messages,
            render_mail_html,
            sanitize_mail_html,
            modify_message_labels,
            trash_message,
            modify_thread_labels,
            trash_thread,
            untrash_thread,
            send_mail,
            save_gmail_draft,
            download_and_open_attachment,
            open_external_url,
            save_image_from_src,
            get_raw_message,
            save_raw_message,
            stage_attachment,
            list_calendars,
            set_calendar_visibility,
            sync_calendar_now,
            list_calendar_events,
            upsert_calendar_event,
            delete_calendar_event,
            search_contacts,
            upsert_contact,
            delete_contact,
            get_settings,
            save_settings,
            sync_all_accounts
        ])
        .run(tauri::generate_context!())
        .expect("Fehler beim Starten von XCMail");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn white_border_remover_preserves_interior_white() {
        use image::{ImageFormat, Rgba, RgbaImage};
        let mut img = RgbaImage::from_pixel(24, 24, Rgba([255, 255, 255, 255]));
        // Draw a dark box from (5,5) to (18,18) with a white interior from (8,8) to (15,15)
        for y in 5..=18 {
            for x in 5..=18 {
                let is_inside = (8..=15).contains(&x) && (8..=15).contains(&y);
                img.put_pixel(
                    x,
                    y,
                    if is_inside {
                        Rgba([255, 255, 255, 255])
                    } else {
                        Rgba([20, 40, 120, 255])
                    },
                );
            }
        }
        let mut raw = Vec::new();
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut std::io::Cursor::new(&mut raw), ImageFormat::Png)
            .unwrap();

        let cleaned = img_bg::remove_white_border_bg(&raw).expect("should remove outer white border");
        let out = image::load_from_memory(&cleaned).unwrap().to_rgba8();
        assert_eq!(out.get_pixel(0, 0)[3], 0, "outer white border must be transparent");
        assert_eq!(out.get_pixel(12, 12)[3], 255, "interior white must remain opaque");
    }

    #[test]
    fn attachment_names_are_sanitized_and_risky_ones_flagged() {
        assert_eq!(sanitize_file_name("rechnung\u{202E}fdp.exe"), "rechnungfdp.exe");
        assert_eq!(sanitize_file_name("a/b:c.pdf. . "), "a_b_c.pdf");
        assert_eq!(sanitize_file_name("..."), "anhang");
        assert!(is_dangerous_file("Rechnung.PDF.exe"));
        assert!(is_dangerous_file("setup.msi"));
        assert!(is_dangerous_file("link.lnk"));
        assert!(!is_dangerous_file("Rechnung.pdf"));
        assert!(!is_dangerous_file("foto.jpg"));
        assert!(!is_dangerous_file("README"));
    }

    #[test]
    fn raw_source_is_truncated_at_a_line_end() {
        // Short enough: unchanged.
        assert_eq!(truncate_at_line("a\r\nb", 10), "a\r\nb");
        assert_eq!(truncate_at_line("abc", 3), "abc");
        // Cut after the last complete line inside the limit (CRLF kept intact).
        assert_eq!(truncate_at_line("Subject: x\r\nFrom: y\r\nTo: z\r\n", 24), "Subject: x\r\nFrom: y\r\n");
        // No line end inside the limit: cut at a char boundary, never inside "ä" (2 bytes).
        assert_eq!(truncate_at_line("abä", 3), "ab");
        assert_eq!(truncate_at_line("abäc", 4), "abä");
        // Larger input: result stays within the limit and is a prefix.
        let big = "Zeile mit Umlaut ü\r\n".repeat(200_000);
        let cut = truncate_at_line(&big, MAX_RAW_SOURCE_DISPLAY_BYTES);
        assert!(cut.len() <= MAX_RAW_SOURCE_DISPLAY_BYTES);
        assert!(cut.len() > MAX_RAW_SOURCE_DISPLAY_BYTES - 100);
        assert!(cut.ends_with("\r\n"));
        assert!(big.starts_with(cut));
    }

    fn test_db() -> (Database, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("xcmail_rust_test_{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::new(Some(dir.clone())).unwrap();
        let db = Database::open(&paths.db_path).unwrap();
        db.upsert_account(&Account {
            id: "u1".into(),
            email: "u1@gmail.com".into(),
            display_name: "User 1".into(),
            avatar_url: None,
            granted_scopes: oauth::SCOPES.into(),
            is_default: true,
            unread_count: 0,
            kind: AccountKind::Google,
        })
        .unwrap();
        (db, dir)
    }

    fn msg(id: &str, thread: &str, labels: &[&str]) -> MailMessage {
        MailMessage {
            id: id.into(),
            thread_id: thread.into(),
            account_id: "u1".into(),
            from_raw: "A <a@x.de>".into(),
            from_name: "A".into(),
            from_email: "a@x.de".into(),
            to_raw: "u1@gmail.com".into(),
            cc_raw: "".into(),
            subject: "Hallo".into(),
            snippet: "".into(),
            body_text: "".into(),
            body_html: "".into(),
            date_unix_ms: 1_700_000_000_000,
            is_unread: labels.contains(&"UNREAD"),
            is_starred: labels.contains(&"STARRED"),
            has_attachments: false,
            label_ids: labels.iter().map(|s| s.to_string()).collect(),
            message_id_header: None,
            attachments: vec![],
        }
    }

    #[test]
    fn thread_label_delta_updates_every_message() {
        let (db, dir) = test_db();
        db.upsert_messages(&[
            msg("m1", "t1", &["INBOX", "UNREAD"]),
            msg("m2", "t1", &["INBOX", "STARRED"]),
            msg("m3", "t2", &["INBOX"]),
        ])
        .unwrap();
        assert!(db.message_exists("u1", "m1").unwrap());
        assert!(!db.message_exists("u1", "nope").unwrap());

        // Archive + mark read the whole thread t1
        db.apply_label_delta("u1", Some("t1"), None, &[], &["INBOX".into(), "UNREAD".into()])
            .unwrap();
        let t1 = db.get_thread_messages("u1", "t1").unwrap();
        assert!(t1.iter().all(|m| !m.label_ids.contains(&"INBOX".to_string()) && !m.is_unread));
        assert!(t1.iter().any(|m| m.is_starred), "other labels are kept");
        // Thread t2 untouched, and t1 no longer listed in the inbox
        assert_eq!(db.get_thread_messages("u1", "t2").unwrap()[0].label_ids, vec!["INBOX"]);
        let inbox = db.list_threads(Some("u1"), "ALL_INBOXES", None, 50).unwrap();
        assert_eq!(inbox.len(), 1);
        assert_eq!(inbox[0].thread_id, "t2");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn calendar_prune_removes_only_missing_events_of_that_calendar() {
        let (db, dir) = test_db();
        let ev = |id: &str, cal: &str, start: i64| CalendarEvent {
            id: id.into(),
            account_id: "u1".into(),
            calendar_id: cal.into(),
            title: id.into(),
            description: "".into(),
            location: "".into(),
            start_unix_ms: start,
            end_unix_ms: start + 3_600_000,
            is_all_day: false,
            attendees: vec![],
            recurrence_rule: None,
            status: "confirmed".into(),
        };
        db.upsert_events(&[
            ev("keep", "cal1", 1_000_000),
            ev("gone", "cal1", 2_000_000),
            ev("outside", "cal1", 900_000_000_000),
            ev("othercal", "cal2", 2_000_000),
        ])
        .unwrap();
        let keep: std::collections::HashSet<String> = ["keep".to_string()].into_iter().collect();
        let removed = db.prune_calendar_window("u1", "cal1", 0, 100_000_000, &keep).unwrap();
        assert_eq!(removed, 1);
        let left: Vec<String> = db
            .list_events(Some("u1"), 0, i64::MAX)
            .unwrap()
            .into_iter()
            .map(|e| e.id)
            .collect();
        assert!(left.contains(&"keep".to_string()));
        assert!(!left.contains(&"gone".to_string()));
        assert!(left.contains(&"outside".to_string()), "events outside the window stay");
        assert!(left.contains(&"othercal".to_string()), "other calendars stay");

        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn pasted_images_are_sent_as_inline_mime_parts() {
        let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
        let req = ComposeRequest {
            account_id: "a1".into(),
            to: "bob@example.com".into(),
            cc: None,
            bcc: None,
            subject: "Bild".into(),
            body_text: "Siehe Bild".into(),
            body_html: format!(r#"<p>Siehe Bild</p><img src="data:image/png;base64,{png}">"#),
            attachment_paths: vec![],
            in_reply_to: None,
            references: None,
            thread_id: None,
        };
        let raw = String::from_utf8(gmail::build_mime_raw("alice@example.com", "Alice", &req).unwrap()).unwrap();
        assert!(raw.contains("multipart/related"), "images need a related container");
        assert!(raw.contains("multipart/alternative"));
        assert!(raw.contains("Content-ID: <xcmail-img-1@xcmail>"));
        assert!(raw.contains("image/png"));
        assert!(!raw.contains("data:image/png"), "no data: URL may remain in the HTML");
    }

    #[test]
    fn dpapi_roundtrip_works() {
        let secret = b"super-secret-oauth-refresh-token";
        let enc = dpapi::protect(secret).expect("protect");
        assert_ne!(enc, secret);
        let dec = dpapi::unprotect(&enc).expect("unprotect");
        assert_eq!(dec, secret);
    }

    #[test]
    fn html_sanitizer_blocks_scripts_and_remote_images() {
        let dirty = r#"<div>Hi <script>alert(1)</script><img src="https://evil.test/p.png" onclick="x()"></div>"#;
        let blocked = html_sanitize::build_sandboxed_html(dirty, "", false, false);
        assert!(blocked.has_blocked_remote_images);
        assert!(!blocked.html.contains("<script>"));
        assert!(!blocked.html.contains("onclick"));
        assert!(blocked.html.contains("background: #ffffff"));

        let allowed = html_sanitize::build_sandboxed_html(dirty, "", true, false);
        assert!(!allowed.has_blocked_remote_images);
    }

    #[test]
    fn mime_builder_rejects_header_injection_and_builds_valid_mime() {
        let bad = ComposeRequest {
            account_id: "a1".into(),
            to: "bob@example.com".into(),
            cc: None,
            bcc: None,
            subject: "Hi\r\nBcc: evil@example.com".into(),
            body_text: "Hello".into(),
            body_html: "".into(),
            attachment_paths: vec![],
            in_reply_to: None,
            references: None,
            thread_id: None,
        };
        assert!(gmail::build_mime_raw("alice@example.com", "Alice", &bad).is_err());

        let good = ComposeRequest {
            subject: "Quartalsbericht".into(),
            ..bad
        };
        let raw = gmail::build_mime_raw("alice@example.com", "Alice", &good).expect("mime");
        assert!(!raw.is_empty());
    }

    #[test]
    fn sqlite_multi_account_unified_inbox_and_fts5() {
        let dir = std::env::temp_dir().join(format!("xcmail_rust_test_{}", uuid::Uuid::new_v4()));
        let paths = AppPaths::new(Some(dir.clone())).unwrap();
        let db = Database::open(&paths.db_path).unwrap();

        db.upsert_account(&Account {
            id: "u1".into(),
            email: "u1@gmail.com".into(),
            display_name: "User 1".into(),
            avatar_url: None,
            granted_scopes: oauth::SCOPES.into(),
            is_default: true,
            unread_count: 0,
            kind: AccountKind::Google,
        })
        .unwrap();

        db.upsert_account(&Account {
            id: "u2".into(),
            email: "u2@gmail.com".into(),
            display_name: "User 2".into(),
            avatar_url: None,
            granted_scopes: oauth::SCOPES.into(),
            is_default: false,
            unread_count: 0,
            kind: AccountKind::Google,
        })
        .unwrap();

        db.upsert_messages(&[
            MailMessage {
                id: "m1".into(),
                thread_id: "t1".into(),
                account_id: "u1".into(),
                from_raw: "Google <no-reply@google.com>".into(),
                from_name: "Google".into(),
                from_email: "no-reply@google.com".into(),
                to_raw: "u1@gmail.com".into(),
                cc_raw: "".into(),
                subject: "Sicherheitswarnung".into(),
                snippet: "Neuer Zugriff".into(),
                body_text: "XCMail Zugriff gewährt".into(),
                body_html: "".into(),
                date_unix_ms: 1_700_000_000_000,
                is_unread: true,
                is_starred: false,
                has_attachments: false,
                label_ids: vec!["INBOX".into(), "UNREAD".into()],
                message_id_header: None,
                attachments: vec![],
            },
            MailMessage {
                id: "m2".into(),
                thread_id: "t2".into(),
                account_id: "u2".into(),
                from_raw: "Shop <promo@shop.de>".into(),
                from_name: "Shop".into(),
                from_email: "promo@shop.de".into(),
                to_raw: "u2@gmail.com".into(),
                cc_raw: "".into(),
                subject: "Rabatt".into(),
                snippet: "20%".into(),
                body_text: "Nur heute Rabatt".into(),
                body_html: "".into(),
                date_unix_ms: 1_700_000_010_000,
                is_unread: true,
                is_starred: false,
                has_attachments: false,
                label_ids: vec!["INBOX".into(), "UNREAD".into(), "CATEGORY_PROMOTIONS".into()],
                message_id_header: None,
                attachments: vec![],
            },
        ])
        .unwrap();

        let unified = db.list_threads(None, "ALL_INBOXES", None, 50).unwrap();
        assert_eq!(unified.len(), 2);

        let fts = db.list_threads(Some("u1"), "ALL", Some("Zugriff"), 50).unwrap();
        assert_eq!(fts.len(), 1);
        assert_eq!(fts[0].subject, "Sicherheitswarnung");

        let _ = fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod imap_account_tests {
    use super::*;

    fn request(smtp: ServerConfig) -> ImapAccountRequest {
        ImapAccountRequest {
            email: "nobody.xcmail.test@gmail.com".into(),
            display_name: "Test".into(),
            username: "nobody.xcmail.test@gmail.com".into(),
            password: "falsches-passwort".into(),
            imap: ServerConfig { host: "imap.gmail.com".into(), port: 993, security: TlsMode::Tls },
            smtp,
            provider: Some("gmail".into()),
            server_saves_sent: true,
        }
    }

    #[test]
    fn validates_requests() {
        let mut r = request(ServerConfig { host: "smtp.gmail.com".into(), port: 465, security: TlsMode::Tls });
        assert!(validate_imap_request(&r).is_ok());
        r.email = "kein-at".into();
        assert!(validate_imap_request(&r).is_err());
        r.email = "a@b.de".into();
        r.smtp.host = "smtp gmail.com".into();
        assert!(validate_imap_request(&r).unwrap_err().contains("Postausgangsserver"));
    }

    /// Real servers over TLS with a wrong password: both logins must fail with the
    /// "Anmeldung" messages (not with TLS or connection errors).
    /// `cargo test real_servers -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn real_servers_reject_wrong_password_over_tls_and_starttls() {
        for smtp in [
            ServerConfig { host: "smtp.gmail.com".into(), port: 465, security: TlsMode::Tls },
            ServerConfig { host: "smtp.gmail.com".into(), port: 587, security: TlsMode::StartTls },
        ] {
            let result = run_imap_test(&request(smtp.clone())).await;
            println!("SMTP {:?}:{}\n  IMAP: {:?}\n  SMTP: {:?}", smtp.security, smtp.port, result.imap_error, result.smtp_error);
            assert!(result.imap_error.as_deref().unwrap_or("").starts_with("Anmeldung abgelehnt"));
            assert!(result.smtp_error.as_deref().unwrap_or("").contains("Anmeldung am Postausgangsserver"));
        }
    }
}

