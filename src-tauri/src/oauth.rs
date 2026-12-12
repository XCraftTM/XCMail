use crate::i18n::tr;
use crate::db::Database;
use crate::dpapi::TokenStore;
use crate::models::{Account, AccountKind, OAuthToken};
use crate::paths::AppPaths;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;
use reqwest::Client;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::Mutex;

/// https://mail.google.com/ is what IMAP (XOAUTH2) requires: XCMail uses it only for IDLE,
/// i.e. to be told about new mail instantly. Everything else goes through the Gmail API.
pub const SCOPES: &str = "openid email profile https://www.googleapis.com/auth/gmail.modify https://mail.google.com/ https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/contacts";

/// The app's own OAuth client, compiled in by build.rs when available.
#[cfg(embedded_client)]
const EMBEDDED_CLIENT: Option<&str> = Some(include_str!(concat!(env!("OUT_DIR"), "/google-client.embedded.json")));
#[cfg(not(embedded_client))]
const EMBEDDED_CLIENT: Option<&str> = None;

/// Where the OAuth client used for sign-in comes from.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClientSource {
    /// Built into XCMail (also when an imported file is the same client).
    Embedded,
    /// The user's own client (google-client.json in the data folder).
    Imported,
    None,
}

pub struct GoogleAuth {
    http: Client,
    paths: AppPaths,
    token_store: TokenStore,
    db: Arc<Database>,
    refresh_lock: Mutex<()>,
    /// Access tokens in memory (account id -> token, expiry), so API calls don't read and
    /// DPAPI-decrypt the token file every time. The file stays the source of truth.
    access_cache: std::sync::Mutex<HashMap<String, (String, i64)>>,
}

/// Tokens are treated as expired this many seconds early.
const TOKEN_EXPIRY_MARGIN_SECS: i64 = 120;

impl GoogleAuth {
    pub fn new(http: Client, paths: AppPaths, db: Arc<Database>) -> Self {
        let token_store = TokenStore::new(&paths);
        Self {
            http,
            paths,
            token_store,
            db,
            refresh_lock: Mutex::new(()),
            access_cache: std::sync::Mutex::new(HashMap::new()),
        }
    }

    pub fn has_client_config(&self) -> bool {
        self.client_source() != ClientSource::None
    }

    /// Password of a plain mail account (DPAPI-encrypted next to the OAuth tokens).
    pub fn load_password(&self, account_id: &str) -> Result<Option<String>, String> {
        self.token_store.load_password(account_id)
    }

    pub fn save_password(&self, account_id: &str, password: &str) -> Result<(), String> {
        self.token_store.save_password(account_id, password)
    }

    pub fn has_embedded_client(&self) -> bool {
        EMBEDDED_CLIENT.is_some()
    }

    pub fn client_source(&self) -> ClientSource {
        let embedded_id = EMBEDDED_CLIENT.and_then(|j| parse_client_json(j.as_bytes()).ok()).map(|(id, _)| id);
        if self.paths.google_client_config.exists() {
            let imported_id = parse_client_config(&self.paths.google_client_config).ok().map(|(id, _)| id);
            if let Some(id) = imported_id {
                if Some(id) == embedded_id {
                    return ClientSource::Embedded;
                }
                return ClientSource::Imported;
            }
        }
        if embedded_id.is_some() {
            ClientSource::Embedded
        } else {
            ClientSource::None
        }
    }

    /// Back to the built-in client: removes the imported google-client.json. Accounts that
    /// were connected through the imported client need to be connected again afterwards
    /// (a refresh token only works with the client that issued it).
    pub fn remove_imported_client(&self) -> Result<(), String> {
        if EMBEDDED_CLIENT.is_none() {
            return Err(tr(
                "Diese XCMail-Version hat keinen eingebauten Google-Zugang.",
                "This version of XCMail has no built-in Google access.",
            ));
        }
        if self.paths.google_client_config.exists() {
            fs::remove_file(&self.paths.google_client_config).map_err(|e| e.to_string())?;
        }
        self.access_cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
        Ok(())
    }

    /// Client id and secret for sign-in and token refresh: an imported client wins (tokens
    /// it issued only refresh with it), otherwise the built-in one.
    fn client_credentials(&self) -> Result<(String, Option<String>), String> {
        if self.paths.google_client_config.exists() {
            return parse_client_config(&self.paths.google_client_config);
        }
        match EMBEDDED_CLIENT {
            Some(json) => parse_client_json(json.as_bytes()),
            None => Err(tr(
                "Kein Google-OAuth-Client eingerichtet: bitte in den Einstellungen eine google-client.json importieren.",
                "No Google OAuth client set up: please import a google-client.json in Settings.",
            )),
        }
    }

    pub fn client_config_path(&self) -> String {
        self.paths.google_client_config.to_string_lossy().to_string()
    }

    pub fn import_client_config(&self, source_path: &str) -> Result<(), String> {
        let src = std::path::Path::new(source_path);
        crate::paths::check_local_absolute(src)?;
        let bytes = fs::read(src).map_err(|e| e.to_string())?;
        let (client_id, _) = parse_client_json(&bytes)?;
        if client_id.is_empty() {
            return Err(tr("Ungültige google-client.json", "Invalid google-client.json"));
        }
        // Atomic temp-file write prevents self-copy truncation and TOCTOU races.
        let tmp = self
            .paths
            .google_client_config
            .with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
        fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &self.paths.google_client_config).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            e.to_string()
        })?;
        self.access_cache.lock().unwrap_or_else(|e| e.into_inner()).clear();
        Ok(())
    }

    /// `login_hint`: the email to preselect in Google's sign-in (reconnecting an account).
    pub async fn connect_account(&self, login_hint: Option<&str>) -> Result<Account, String> {
        let (client_id, client_secret) = self.client_credentials()?;

        let mut verifier_bytes = [0u8; 48];
        let mut state_bytes = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut verifier_bytes);
        rand::thread_rng().fill_bytes(&mut state_bytes);

        let code_verifier = URL_SAFE_NO_PAD.encode(verifier_bytes);
        let code_challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(code_verifier.as_bytes()));
        let state = URL_SAFE_NO_PAD.encode(state_bytes);

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("{}: {e}", tr("Loopback-Port konnte nicht geöffnet werden", "Couldn't open the loopback port")))?;
        let port = listener.local_addr().map_err(|e| e.to_string())?.port();
        let redirect_uri = format!("http://127.0.0.1:{}/", port);

        let mut auth_url = url::Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
            .map_err(|e| e.to_string())?;
        auth_url
            .query_pairs_mut()
            .append_pair("client_id", &client_id)
            .append_pair("redirect_uri", &redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("scope", SCOPES)
            .append_pair("state", &state)
            .append_pair("code_challenge", &code_challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("access_type", "offline")
            .append_pair("prompt", "select_account consent")
            .append_pair("include_granted_scopes", "true");
        if let Some(hint) = login_hint.filter(|h| !h.is_empty()) {
            auth_url.query_pairs_mut().append_pair("login_hint", hint);
        }

        tauri_plugin_opener::open_url(auth_url.as_str(), None::<&str>)
            .map_err(|e| format!("{}: {e}", tr("Browser konnte nicht geöffnet werden", "Couldn't open the browser")))?;

        let code = tokio::time::timeout(
            std::time::Duration::from_secs(180),
            accept_oauth_callback(listener, &state),
        )
        .await
        .map_err(|_| tr("Zeitüberschreitung bei der Google-Anmeldung (3 Min).", "Google sign-in timed out (3 min)."))??;

        let mut form = HashMap::new();
        form.insert("client_id", client_id.as_str());
        form.insert("grant_type", "authorization_code");
        form.insert("code", code.as_str());
        form.insert("redirect_uri", redirect_uri.as_str());
        form.insert("code_verifier", code_verifier.as_str());
        if let Some(ref secret) = client_secret {
            form.insert("client_secret", secret.as_str());
        }

        let resp = self
            .http
            .post("https://oauth2.googleapis.com/token")
            .form(&form)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(format!(
                "{} ({status}): {text}",
                tr("Google Token-Austausch fehlgeschlagen", "Google token exchange failed")
            ));
        }

        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        let access_token = json["access_token"].as_str().unwrap_or("").to_string();
        if access_token.is_empty() {
            return Err(tr(
                "Google hat kein Zugriffstoken zurückgegeben.",
                "Google didn't return an access token.",
            ));
        }
        let refresh_token_new = json["refresh_token"].as_str().unwrap_or("").to_string();
        let expires_in = json["expires_in"].as_i64().unwrap_or(3600);
        let granted_scopes = json["scope"].as_str().unwrap_or(SCOPES).to_string();

        let userinfo_resp = self
            .http
            .get("https://openidconnect.googleapis.com/v1/userinfo")
            .bearer_auth(&access_token)
            .send()
            .await
            .map_err(|e| e.to_string())?;
        if !userinfo_resp.status().is_success() {
            let status = userinfo_resp.status();
            return Err(format!(
                "{} ({status})",
                tr("Google-Benutzerprofil konnte nicht geladen werden", "Couldn't load the Google user profile")
            ));
        }
        let userinfo: Value = userinfo_resp.json().await.map_err(|e| e.to_string())?;

        let sub = userinfo["sub"].as_str().unwrap_or("").to_string();
        let email = userinfo["email"].as_str().unwrap_or("").to_string();
        let name = userinfo["name"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or(&email)
            .to_string();
        let picture = userinfo["picture"].as_str().map(|s| s.to_string());

        if sub.is_empty() || email.is_empty() {
            return Err(tr("Google-Benutzerprofil unvollständig.", "Google user profile incomplete."));
        }

        let refresh_token = if !refresh_token_new.is_empty() {
            refresh_token_new
        } else {
            self.token_store
                .load(&sub)?
                .map(|t| t.refresh_token)
                .ok_or_else(|| {
                    tr(
                        "Google hat kein Refresh-Token zurückgegeben. Bitte erneut versuchen.",
                        "Google didn't return a refresh token. Please try again.",
                    )
                })?
        };

        let token = OAuthToken {
            account_id: sub.clone(),
            access_token,
            refresh_token,
            expires_at_unix: chrono::Utc::now().timestamp() + expires_in,
            scopes: granted_scopes.clone(),
        };
        self.token_store.save(&token)?;
        self.cache_token(&token.account_id, &token.access_token, token.expires_at_unix);

        let db = self.db.clone();
        let existing = tokio::task::spawn_blocking(move || db.list_accounts())
            .await
            .map_err(|e| e.to_string())??;
        let is_default = existing.is_empty() || existing.iter().any(|a| a.id == sub && a.is_default);

        let account = Account {
            id: sub,
            email,
            display_name: name,
            avatar_url: picture,
            granted_scopes,
            is_default,
            unread_count: 0,
            kind: AccountKind::Google,
        };
        let db = self.db.clone();
        let to_store = account.clone();
        tokio::task::spawn_blocking(move || db.upsert_account(&to_store))
            .await
            .map_err(|e| e.to_string())??;
        Ok(account)
    }

    fn cached_token(&self, account_id: &str) -> Option<String> {
        let cache = self.access_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache
            .get(account_id)
            .filter(|(_, exp)| *exp > chrono::Utc::now().timestamp() + TOKEN_EXPIRY_MARGIN_SECS)
            .map(|(tok, _)| tok.clone())
    }

    fn cache_token(&self, account_id: &str, access_token: &str, expires_at_unix: i64) {
        let mut cache = self.access_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.insert(account_id.to_string(), (access_token.to_string(), expires_at_unix));
    }

    pub async fn get_valid_access_token(&self, account_id: &str) -> Result<String, String> {
        if let Some(tok) = self.cached_token(account_id) {
            return Ok(tok);
        }

        let _guard = self.refresh_lock.lock().await;
        // Another caller may have refreshed (and cached) the token while we waited.
        if let Some(tok) = self.cached_token(account_id) {
            return Ok(tok);
        }
        let stored = self
            .token_store
            .load(account_id)?
            .ok_or_else(|| tr("Kein gültiges Token gefunden. Bitte Konto erneut verbinden.", "No valid token found. Please reconnect the account."))?;

        if stored.expires_at_unix > chrono::Utc::now().timestamp() + TOKEN_EXPIRY_MARGIN_SECS {
            self.cache_token(account_id, &stored.access_token, stored.expires_at_unix);
            return Ok(stored.access_token);
        }

        let (client_id, client_secret) = self.client_credentials()?;
        let mut form = HashMap::new();
        form.insert("client_id", client_id.as_str());
        form.insert("grant_type", "refresh_token");
        form.insert("refresh_token", stored.refresh_token.as_str());
        if let Some(ref secret) = client_secret {
            form.insert("client_secret", secret.as_str());
        }

        let resp = self
            .http
            .post("https://oauth2.googleapis.com/token")
            .form(&form)
            .send()
            .await
            .map_err(|e| e.to_string())?;

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            let detail = serde_json::from_str::<Value>(&body)
                .ok()
                .and_then(|v| {
                    let err = v["error"].as_str().unwrap_or("");
                    let desc = v["error_description"].as_str().unwrap_or("");
                    match (err.is_empty(), desc.is_empty()) {
                        (false, false) => Some(format!("{err}: {desc}")),
                        (false, true) => Some(err.to_string()),
                        _ => None,
                    }
                });
            return Err(match detail {
                Some(d) => format!("{} ({status}: {d})", tr("Token-Refresh fehlgeschlagen", "Token refresh failed")),
                None => format!("{} ({status})", tr("Token-Refresh fehlgeschlagen", "Token refresh failed")),
            });
        }

        let json: Value = resp.json().await.map_err(|e| e.to_string())?;
        let access_token = json["access_token"].as_str().unwrap_or("").to_string();
        if access_token.is_empty() {
            return Err(tr(
                "Token-Refresh hat kein Zugriffstoken zurückgegeben.",
                "Token refresh didn't return an access token.",
            ));
        }
        let expires_in = json["expires_in"].as_i64().unwrap_or(3600);
        let updated = OAuthToken {
            account_id: account_id.to_string(),
            access_token: access_token.clone(),
            refresh_token: json["refresh_token"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or(stored.refresh_token),
            expires_at_unix: chrono::Utc::now().timestamp() + expires_in,
            scopes: json["scope"]
                .as_str()
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or(stored.scopes),
        };
        // Guard against resurrecting tokens if the account was removed while the HTTP request ran.
        let db = self.db.clone();
        let acc_check = account_id.to_string();
        let still_exists = tokio::task::spawn_blocking(move || db.account_kind(&acc_check))
            .await
            .map_err(|e| e.to_string())??
            .is_some();
        if !still_exists {
            return Err(tr("Konto wurde entfernt.", "Account was removed."));
        }
        self.token_store.save(&updated)?;
        self.cache_token(account_id, &access_token, updated.expires_at_unix);
        Ok(access_token)
    }

    pub async fn disconnect_account(&self, account_id: &str) -> Result<(), String> {
        // Hold refresh_lock so no in-flight token refresh can resurrect files after deletion.
        let _guard = self.refresh_lock.lock().await;
        let revoke_token = self.token_store.load(account_id).ok().flatten().map(|t| t.refresh_token);
        self.access_cache
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(account_id);
        self.token_store.delete(account_id);
        let db = self.db.clone();
        let acc = account_id.to_string();
        tokio::task::spawn_blocking(move || db.delete_account(&acc))
            .await
            .map_err(|e| e.to_string())??;
        drop(_guard);

        // Best-effort remote revocation; failures (e.g. offline) never block disconnecting.
        if let Some(tok) = revoke_token.filter(|t| !t.is_empty()) {
            let http = self.http.clone();
            tokio::spawn(async move {
                let _ = http
                    .post("https://oauth2.googleapis.com/revoke")
                    .timeout(std::time::Duration::from_secs(5))
                    .form(&[("token", tok.as_str())])
                    .send()
                    .await;
            });
        }
        Ok(())
    }
}

async fn accept_oauth_callback(listener: TcpListener, expected_state: &str) -> Result<String, String> {
    // Handle each accepted TCP socket concurrently so speculative browser preconnects
    // (which send no bytes until closed) never stall the real OAuth redirect.
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Result<String, String>>(1);
    let expected = Arc::new(expected_state.to_string());
    let mut handlers = tokio::task::JoinSet::new();

    let outcome = loop {
        tokio::select! {
            res = rx.recv() => {
                if let Some(result) = res {
                    break result;
                }
                return Err(tr("OAuth-Callback-Server beendet.", "OAuth callback server closed."));
            }
            accepted = listener.accept() => {
                let (stream, _) = accepted.map_err(|e| e.to_string())?;
                let expected = expected.clone();
                let tx = tx.clone();
                handlers.spawn(async move {
                    if let Some(res) = handle_oauth_connection(stream, &expected).await {
                        let _ = tx.send(res).await;
                    }
                });
            }
        }
    };
    handlers.abort_all();
    outcome
}

async fn handle_oauth_connection(
    mut stream: tokio::net::TcpStream,
    expected_state: &str,
) -> Option<Result<String, String>> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    let read_res = tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while buf.len() < 16_384 {
            let n = stream.read(&mut chunk).await.unwrap_or(0);
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&chunk[..n]);
            if buf.windows(2).any(|w| w == b"\r\n") {
                break;
            }
        }
    })
    .await;
    if read_res.is_err() || buf.is_empty() {
        return None;
    }

    let req_str = String::from_utf8_lossy(&buf);
    let first_line = req_str.lines().next().unwrap_or("");
    let path = first_line.split_whitespace().nth(1).unwrap_or("/");

    if !path.starts_with("/?") {
        let _ = write_http(&mut stream, 404, "Not found").await;
        return None;
    }

    let full_url = format!("http://127.0.0.1{}", path);
    let Ok(parsed) = url::Url::parse(&full_url) else {
        let _ = write_http(&mut stream, 400, &tr("Ungültige Anfrage.", "Invalid request.")).await;
        return None;
    };
    let params: HashMap<String, String> = parsed.query_pairs().into_owned().collect();

    if params.get("state").map(|s| s.as_str()) != Some(expected_state) {
        let _ = write_http(&mut stream, 400, &tr("Ungültiger OAuth-Status.", "Invalid OAuth state.")).await;
        return None;
    }

    if let Some(err) = params.get("error") {
        let _ = write_http(&mut stream, 400, &tr("Anmeldung abgebrochen.", "Sign-in canceled.")).await;
        return Some(Err(format!("{}: {err}", tr("Google-Anmeldung abgelehnt", "Google sign-in rejected"))));
    }

    if let Some(code) = params.get("code") {
        let _ = write_http(
            &mut stream,
            200,
            &tr(
                "XCMail ist verbunden! Du kannst dieses Browserfenster jetzt schließen.",
                "XCMail is connected! You can close this browser window now.",
            ),
        )
        .await;
        return Some(Ok(code.clone()));
    }

    let _ = write_http(&mut stream, 400, &tr("Fehlender OAuth-Code.", "Missing OAuth code.")).await;
    None
}

async fn write_http(stream: &mut tokio::net::TcpStream, status: u16, msg: &str) -> Result<(), std::io::Error> {
    let lang = if crate::i18n::is_en() { "en" } else { "de" };
    let body = format!(
        "<!doctype html><html lang='{lang}'><head><meta charset='utf-8'><title>XCMail</title>\
         <style>body{{font-family:'Segoe UI',sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:#1f1f1f;color:#f3f3f3;}}\
         .card{{background:#292929;padding:28px 36px;border-radius:12px;text-align:center;max-width:420px;}}</style></head>\
         <body><div class='card'><h2>XCMail</h2><p>{msg}</p></div></body></html>"
    );
    let status_text = match status {
        200 => "OK",
        404 => "Not Found",
        _ => "Bad Request",
    };
    let resp = format!(
        "HTTP/1.1 {status} {status_text}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes()).await
}

fn parse_client_config(path: &std::path::Path) -> Result<(String, Option<String>), String> {
    if !path.exists() {
        return Err(if crate::i18n::is_en() {
            format!("google-client.json not found at {}", path.display())
        } else {
            format!("google-client.json nicht gefunden unter {}", path.display())
        });
    }
    let bytes = fs::read(path).map_err(|e| e.to_string())?;
    parse_client_json(&bytes)
}

fn parse_client_json(bytes: &[u8]) -> Result<(String, Option<String>), String> {
    let json: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let installed = json
        .get("installed")
        .ok_or_else(|| {
            tr(
                "google-client.json muss ein Google Desktop-App OAuth-Client ('installed') sein.",
                "google-client.json must be a Google desktop app OAuth client ('installed').",
            )
        })?;
    let client_id = installed["client_id"]
        .as_str()
        .unwrap_or("")
        .to_string();
    let client_secret = installed["client_secret"]
        .as_str()
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    Ok((client_id, client_secret))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_client_parses_when_built_in() {
        if let Some(json) = EMBEDDED_CLIENT {
            let (id, _) = parse_client_json(json.as_bytes()).expect("embedded client JSON");
            assert!(id.ends_with(".apps.googleusercontent.com"), "unexpected client id format");
        }
    }
}
