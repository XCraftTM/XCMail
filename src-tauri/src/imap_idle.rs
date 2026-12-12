//! Instant mail delivery: one IMAP connection per account to imap.gmail.com that sits in
//! IDLE on the inbox. Gmail pushes "* n EXISTS" (new mail) or "* n EXPUNGE" (removed) the
//! moment it happens; we don't fetch anything over IMAP, we only ask the normal Gmail API
//! sync to run for that account. Polling stays as the safety net (other folders, labels,
//! read state from other devices, and whenever IDLE is down).
//!
//! IMAP with OAuth (XOAUTH2) needs the scope https://mail.google.com/. Accounts connected
//! before XCMail asked for it have to be connected again; until then they keep polling.
//!
//! Plain mail accounts (IMAP/SMTP with password) get the same: an IDLE session on their own
//! server through async-imap (`watch_password_account`).

use crate::db::Database;
use crate::i18n::tr;
use crate::models::AccountKind;
use crate::oauth::GoogleAuth;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, ReadHalf, WriteHalf};
use tokio::net::TcpStream;
use tokio::sync::mpsc::UnboundedSender;
use tokio::sync::Notify;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls;
use tokio_rustls::TlsConnector;

pub const GMAIL_FULL_SCOPE: &str = "https://mail.google.com/";

const IMAP_HOST: &str = "imap.gmail.com";
const IMAP_PORT: u16 = 993;
/// IDLE is ended and started again after this long. RFC 2177 asks for < 29 min; shorter also
/// notices a connection that died silently (sleep, network change) sooner.
const IDLE_RENEW: Duration = Duration::from_secs(9 * 60);
/// Timeout for one command/response exchange.
const RESPONSE_TIMEOUT: Duration = Duration::from_secs(30);
/// How often the supervisor checks the account list (connected/removed accounts).
const SUPERVISE_EVERY: Duration = Duration::from_secs(60);
const BACKOFF_MIN_SECS: u64 = 5;
const BACKOFF_MAX_SECS: u64 = 300;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum IdleState {
    Connecting,
    /// IDLE is running: new mail arrives within seconds.
    Live,
    /// The account's token lacks https://mail.google.com/: connect the account again.
    NeedsScope,
    /// Connection failed; retried automatically.
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IdleStatus {
    pub account_id: String,
    pub state: IdleState,
    pub message: Option<String>,
}

#[derive(Default)]
pub struct IdleHub {
    statuses: std::sync::Mutex<HashMap<String, IdleStatus>>,
    /// Accounts whose watcher should be aborted and respawned immediately (e.g. new password/server).
    restarts: std::sync::Mutex<HashSet<String>>,
    /// Wakes the supervisor early (an account was connected or removed).
    kick: Notify,
}

impl IdleHub {
    pub fn statuses(&self) -> Vec<IdleStatus> {
        let map = self.statuses.lock().unwrap_or_else(|e| e.into_inner());
        map.values().cloned().collect()
    }

    pub fn is_live(&self, account_id: &str) -> bool {
        let map = self.statuses.lock().unwrap_or_else(|e| e.into_inner());
        map.get(account_id).is_some_and(|s| s.state == IdleState::Live)
    }

    pub fn kick(&self) {
        self.kick.notify_one();
    }

    /// Forces the watcher of `account_id` to reconnect immediately with fresh credentials/config.
    pub fn restart(&self, account_id: &str) {
        self.restarts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(account_id.to_string());
        self.kick.notify_one();
    }

    fn take_restarts(&self) -> HashSet<String> {
        std::mem::take(&mut *self.restarts.lock().unwrap_or_else(|e| e.into_inner()))
    }

    fn set(&self, account_id: &str, state: IdleState, message: Option<String>) {
        let mut map = self.statuses.lock().unwrap_or_else(|e| e.into_inner());
        map.insert(
            account_id.to_string(),
            IdleStatus { account_id: account_id.to_string(), state, message },
        );
    }

    fn remove(&self, account_id: &str) {
        let mut map = self.statuses.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(account_id);
    }
}

pub fn has_full_scope(granted_scopes: &str) -> bool {
    granted_scopes.split_whitespace().any(|s| s == GMAIL_FULL_SCOPE)
}

/// Keeps one watcher per eligible account running. `changed` receives an account id whenever
/// that account's inbox changed (or the connection came back after a gap).
pub fn spawn_supervisor(
    db: Arc<Database>,
    auth: Arc<GoogleAuth>,
    hub: Arc<IdleHub>,
    changed: UnboundedSender<String>,
) {
    tauri::async_runtime::spawn(async move {
        let tls = match tls_connector() {
            Ok(t) => t,
            Err(e) => {
                eprintln!("IMAP IDLE disabled: {e}");
                return;
            }
        };
        let mut tasks: HashMap<String, tokio::task::JoinHandle<()>> = HashMap::new();
        loop {
            let accounts = {
                let db = db.clone();
                tauri::async_runtime::spawn_blocking(move || db.list_accounts())
                    .await
                    .ok()
                    .and_then(Result::ok)
            };
            if let Some(accounts) = accounts {
                // Force-restart watchers whose credentials or server settings just changed.
                for id in hub.take_restarts() {
                    if let Some(task) = tasks.remove(&id) {
                        task.abort();
                    }
                }
                // Removed accounts, and Google accounts that lost the scope: stop their watcher.
                tasks.retain(|id, task| {
                    let keep = accounts.iter().any(|a| {
                        &a.id == id
                            && (a.kind == AccountKind::Imap
                                || (a.kind == AccountKind::Google && has_full_scope(&a.granted_scopes)))
                    });
                    if !keep {
                        task.abort();
                        hub.remove(id);
                    }
                    keep
                });
                for acc in &accounts {
                    if acc.kind == AccountKind::Imap {
                        let alive = tasks.get(&acc.id).is_some_and(|t| !t.is_finished());
                        if !alive {
                            let task = tokio::spawn(watch_password_account(
                                acc.id.clone(),
                                db.clone(),
                                auth.clone(),
                                hub.clone(),
                                changed.clone(),
                            ));
                            tasks.insert(acc.id.clone(), task);
                        }
                        continue;
                    }
                    if !has_full_scope(&acc.granted_scopes) {
                        hub.set(&acc.id, IdleState::NeedsScope, None);
                        continue;
                    }
                    let alive = tasks.get(&acc.id).is_some_and(|t| !t.is_finished());
                    if !alive {
                        let task = tokio::spawn(watch_account(
                            acc.id.clone(),
                            acc.email.clone(),
                            auth.clone(),
                            hub.clone(),
                            tls.clone(),
                            changed.clone(),
                        ));
                        tasks.insert(acc.id.clone(), task);
                    }
                }
            }
            tokio::select! {
                _ = tokio::time::sleep(SUPERVISE_EVERY) => {}
                _ = hub.kick.notified() => {}
            }
        }
    });
}

pub(crate) fn tls_connector() -> Result<TlsConnector, String> {
    let mut roots = rustls::RootCertStore::empty();
    roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
    let config = rustls::ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|e| e.to_string())?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(TlsConnector::from(Arc::new(config)))
}

async fn watch_account(
    account_id: String,
    email: String,
    auth: Arc<GoogleAuth>,
    hub: Arc<IdleHub>,
    tls: TlsConnector,
    changed: UnboundedSender<String>,
) {
    let mut backoff = BACKOFF_MIN_SECS;
    let mut had_session = false;
    loop {
        hub.set(&account_id, IdleState::Connecting, None);
        let started = Instant::now();
        let result = run_session(&account_id, &email, &auth, &hub, &tls, &changed, had_session).await;
        let err = match result {
            Ok(()) => {
                // Server ended the session cleanly (* BYE): catch up on reconnect, and back off
                // briefly if it ended right after connecting so we don't spin in a tight loop.
                had_session = true;
                if started.elapsed() < Duration::from_secs(10) {
                    tokio::time::sleep(Duration::from_secs(backoff)).await;
                    backoff = (backoff * 2).min(BACKOFF_MAX_SECS);
                } else {
                    backoff = BACKOFF_MIN_SECS;
                }
                continue;
            }
            Err(e) => e,
        };
        // A session that ran a while was fine; start the backoff from the bottom again.
        if started.elapsed() > Duration::from_secs(120) {
            backoff = BACKOFF_MIN_SECS;
        }
        if err.auth_failed {
            // Usually the token doesn't carry the IMAP scope (or access was revoked).
            hub.set(&account_id, IdleState::NeedsScope, Some(err.message));
            backoff = BACKOFF_MAX_SECS;
        } else {
            hub.set(&account_id, IdleState::Error, Some(err.message));
        }
        had_session |= err.was_live;
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(BACKOFF_MAX_SECS);
    }
}

struct SessionError {
    message: String,
    auth_failed: bool,
    /// The session reached IDLE before it failed (so changes may have been missed).
    was_live: bool,
    /// The server doesn't support IDLE: no point retrying soon.
    unsupported: bool,
}

impl SessionError {
    fn new(message: impl Into<String>) -> Self {
        Self { message: message.into(), auth_failed: false, was_live: false, unsupported: false }
    }
}

/// How long to wait before asking a server without IDLE support again (it may get it, or
/// the account settings may change).
const UNSUPPORTED_RETRY: Duration = Duration::from_secs(60 * 60);

/// IDLE watcher for a plain mail account (password login on its own IMAP server).
async fn watch_password_account(
    account_id: String,
    db: Arc<Database>,
    auth: Arc<GoogleAuth>,
    hub: Arc<IdleHub>,
    changed: UnboundedSender<String>,
) {
    let mut backoff = BACKOFF_MIN_SECS;
    let mut had_session = false;
    loop {
        hub.set(&account_id, IdleState::Connecting, None);
        let started = Instant::now();
        let err = match run_password_session(&account_id, &db, &auth, &hub, &changed, had_session).await {
            Ok(()) => continue,
            Err(e) => e,
        };
        if started.elapsed() > Duration::from_secs(120) {
            backoff = BACKOFF_MIN_SECS;
        }
        had_session |= err.was_live;
        if err.unsupported {
            hub.set(&account_id, IdleState::Error, Some(err.message));
            tokio::time::sleep(UNSUPPORTED_RETRY).await;
            continue;
        }
        if err.auth_failed {
            // Wrong or changed password: the settings show "Neu verbinden".
            hub.set(&account_id, IdleState::NeedsScope, Some(err.message));
            backoff = BACKOFF_MAX_SECS;
        } else {
            hub.set(&account_id, IdleState::Error, Some(err.message));
        }
        tokio::time::sleep(Duration::from_secs(backoff)).await;
        backoff = (backoff * 2).min(BACKOFF_MAX_SECS);
    }
}

async fn run_password_session(
    account_id: &str,
    db: &Arc<Database>,
    auth: &GoogleAuth,
    hub: &IdleHub,
    changed: &UnboundedSender<String>,
    catch_up: bool,
) -> Result<(), SessionError> {
    let config = {
        let (db, id) = (db.clone(), account_id.to_string());
        tokio::task::spawn_blocking(move || db.get_imap_config(&id))
            .await
            .map_err(|e| SessionError::new(e.to_string()))??
            .ok_or_else(|| SessionError::new(tr("Server-Einstellungen fehlen", "Server settings missing")))?
    };
    let password = auth
        .load_password(account_id)?
        .ok_or_else(|| SessionError { auth_failed: true, ..SessionError::new(tr("Passwort fehlt", "Password missing")) })?;

    let mut session = crate::imap::connect::open(&config.imap, &config.username, &password)
        .await
        .map_err(|e| SessionError {
            auth_failed: matches!(e, crate::imap::connect::ConnectError::Auth(_)),
            ..SessionError::new(e.to_string())
        })?;
    let supports_idle = session
        .capabilities()
        .await
        .map(|c| c.has_str("IDLE"))
        .unwrap_or(false);
    if !supports_idle {
        let _ = session.logout().await;
        return Err(SessionError {
            unsupported: true,
            ..SessionError::new(tr(
                "Der Server unterstützt keine Sofort-Zustellung (IDLE); es wird regelmäßig abgefragt.",
                "The server doesn't support instant delivery (IDLE); mail is checked regularly instead.",
            ))
        });
    }
    session.select("INBOX").await.map_err(|e| SessionError::new(format!("{}: {e}", tr("Posteingang", "Inbox"))))?;

    hub.set(account_id, IdleState::Live, None);
    if catch_up {
        let _ = changed.send(account_id.to_string());
    }

    let live = |e: async_imap::error::Error| SessionError { was_live: true, ..SessionError::new(e.to_string()) };
    let live_timeout = || SessionError {
        was_live: true,
        ..SessionError::new(tr("Zeitüberschreitung bei IMAP IDLE", "IMAP IDLE timed out"))
    };
    loop {
        let mut idle = session.idle();
        tokio::time::timeout(RESPONSE_TIMEOUT, idle.init())
            .await
            .map_err(|_| live_timeout())?
            .map_err(live)?;
        let (wait, _stop) = idle.wait_with_timeout(IDLE_RENEW);
        let response = wait.await.map_err(live)?;
        session = tokio::time::timeout(RESPONSE_TIMEOUT, idle.done())
            .await
            .map_err(|_| live_timeout())?
            .map_err(live)?;
        if let async_imap::extensions::idle::IdleResponse::NewData(data) = response {
            if is_change_response(data.parsed()) {
                let _ = changed.send(account_id.to_string());
            }
        }
    }
}

/// New, removed or re-flagged messages (not keepalives like "* OK Still here").
pub(crate) fn is_change_response(response: &async_imap::imap_proto::Response<'_>) -> bool {
    use async_imap::imap_proto::{MailboxDatum, Response};
    matches!(
        response,
        Response::Expunge(_) | Response::Fetch(..) | Response::MailboxData(MailboxDatum::Exists(_))
    )
}

impl From<String> for SessionError {
    fn from(message: String) -> Self {
        Self::new(message)
    }
}

async fn run_session(
    account_id: &str,
    email: &str,
    auth: &GoogleAuth,
    hub: &IdleHub,
    tls: &TlsConnector,
    changed: &UnboundedSender<String>,
    catch_up: bool,
) -> Result<(), SessionError> {
    let token = auth.get_valid_access_token(account_id).await.map_err(|e| {
        let revoked = e.contains("invalid_grant") || e.contains("invalid_client") || e.contains("unauthorized_client");
        SessionError { auth_failed: revoked, ..SessionError::new(e) }
    })?;
    let mut conn = Connection::open(tls).await?;

    let auth_string = STANDARD.encode(format!("user={email}\x01auth=Bearer {token}\x01\x01"));
    if let Err(e) = conn.authenticate_xoauth2(&auth_string).await {
        return Err(SessionError { auth_failed: true, ..SessionError::new(e) });
    }
    conn.command("SELECT INBOX").await?;

    hub.set(account_id, IdleState::Live, None);
    if catch_up {
        // The connection was down for a while: pick up whatever arrived meanwhile.
        let _ = changed.send(account_id.to_string());
    }

    loop {
        match conn.idle_once().await {
            Ok(IdleOutcome::Changed) => {
                let _ = changed.send(account_id.to_string());
            }
            Ok(IdleOutcome::Quiet) => {}
            Ok(IdleOutcome::Bye) => return Ok(()),
            Err(e) => return Err(SessionError { was_live: true, ..SessionError::new(e) }),
        }
    }
}

enum IdleOutcome {
    /// Mail arrived or was removed during this IDLE round.
    Changed,
    /// Nothing happened before the renew deadline.
    Quiet,
    /// The server said goodbye.
    Bye,
}

struct Connection {
    reader: BufReader<ReadHalf<TlsStream<TcpStream>>>,
    writer: WriteHalf<TlsStream<TcpStream>>,
    next_tag: u32,
    /// Bytes of the line being read. `read_until` is cancel safe (a timeout keeps what was
    /// read so far here), unlike `read_line`, which would drop a partly received line.
    line_buf: Vec<u8>,
}

impl Connection {
    async fn open(tls: &TlsConnector) -> Result<Self, String> {
        let tcp = tokio::time::timeout(RESPONSE_TIMEOUT, TcpStream::connect((IMAP_HOST, IMAP_PORT)))
            .await
            .map_err(|_| tr("Zeitüberschreitung beim Verbinden mit imap.gmail.com", "Timed out connecting to imap.gmail.com"))?
            .map_err(|e| {
                format!("{}: {e}", tr("Verbindung zu imap.gmail.com fehlgeschlagen", "Connection to imap.gmail.com failed"))
            })?;
        // TCP keepalive notices a dead connection (sleep, Wi-Fi switch) within ~2 minutes
        // instead of waiting for the next IDLE renewal.
        let keepalive = socket2::TcpKeepalive::new()
            .with_time(Duration::from_secs(60))
            .with_interval(Duration::from_secs(10));
        let _ = socket2::SockRef::from(&tcp).set_tcp_keepalive(&keepalive);

        let server_name = rustls::pki_types::ServerName::try_from(IMAP_HOST).map_err(|e| e.to_string())?;
        let stream = tokio::time::timeout(RESPONSE_TIMEOUT, tls.connect(server_name, tcp))
            .await
            .map_err(|_| tr("Zeitüberschreitung beim TLS-Handshake", "TLS handshake timed out"))?
            .map_err(|e| format!("{}: {e}", tr("TLS-Handshake fehlgeschlagen", "TLS handshake failed")))?;
        let (r, w) = tokio::io::split(stream);
        let mut conn = Self { reader: BufReader::new(r), writer: w, next_tag: 1, line_buf: Vec::new() };
        let greeting = conn.read_line(RESPONSE_TIMEOUT).await?;
        if !greeting.starts_with("* OK") {
            return Err(format!("{}: {}", tr("Unerwartete IMAP-Begrüßung", "Unexpected IMAP greeting"), greeting.trim_end()));
        }
        Ok(conn)
    }

    async fn read_line(&mut self, timeout: Duration) -> Result<String, String> {
        let n = tokio::time::timeout(timeout, self.reader.read_until(b'\n', &mut self.line_buf))
            .await
            .map_err(|_| tr("Zeitüberschreitung beim Warten auf imap.gmail.com", "Timed out waiting for imap.gmail.com"))?
            .map_err(|e| connection_lost(&e))?;
        if n == 0 {
            return Err(tr("IMAP-Verbindung vom Server geschlossen", "IMAP connection closed by the server"));
        }
        let line = String::from_utf8_lossy(&self.line_buf).into_owned();
        self.line_buf.clear();
        Ok(line)
    }

    async fn write(&mut self, data: &str) -> Result<(), String> {
        self.writer
            .write_all(data.as_bytes())
            .await
            .map_err(|e| connection_lost(&e))?;
        self.writer.flush().await.map_err(|e| connection_lost(&e))
    }

    fn tag(&mut self) -> String {
        let tag = format!("X{}", self.next_tag);
        self.next_tag += 1;
        tag
    }

    /// Sends a command and reads until its tagged response; Err unless that is OK.
    async fn command(&mut self, cmd: &str) -> Result<(), String> {
        let tag = self.tag();
        self.write(&format!("{tag} {cmd}\r\n")).await?;
        self.read_tagged(&tag, cmd).await
    }

    async fn read_tagged(&mut self, tag: &str, what: &str) -> Result<(), String> {
        let prefix = format!("{tag} ");
        loop {
            let line = self.read_line(RESPONSE_TIMEOUT).await?;
            if let Some(rest) = line.strip_prefix(&prefix) {
                return if rest.starts_with("OK") {
                    Ok(())
                } else {
                    Err(format!("{what}: {}", rest.trim_end()))
                };
            }
        }
    }

    async fn authenticate_xoauth2(&mut self, auth_string: &str) -> Result<(), String> {
        let tag = self.tag();
        self.write(&format!("{tag} AUTHENTICATE XOAUTH2 {auth_string}\r\n")).await?;
        let prefix = format!("{tag} ");
        loop {
            let line = self.read_line(RESPONSE_TIMEOUT).await?;
            if line.starts_with('+') {
                // Failure details come as a continuation; an empty line ends the exchange
                // and the server answers NO.
                self.write("\r\n").await?;
                continue;
            }
            if let Some(rest) = line.strip_prefix(&prefix) {
                return if rest.starts_with("OK") {
                    Ok(())
                } else {
                    Err(format!("{}: {}", tr("Gmail hat die IMAP-Anmeldung abgelehnt", "Gmail rejected the IMAP sign-in"), rest.trim_end()))
                };
            }
        }
    }

    /// One IDLE round: waits until the mailbox changes or the renew deadline passes, then
    /// ends IDLE (DONE) so the caller can react and start the next round.
    async fn idle_once(&mut self) -> Result<IdleOutcome, String> {
        let tag = self.tag();
        self.write(&format!("{tag} IDLE\r\n")).await?;
        loop {
            let line = self.read_line(RESPONSE_TIMEOUT).await?;
            if line.starts_with('+') {
                break;
            }
            if line.starts_with(&format!("{tag} ")) {
                return Err(format!("{}: {}", tr("IDLE abgelehnt", "IDLE rejected"), line.trim_end()));
            }
        }

        let deadline = tokio::time::Instant::now() + IDLE_RENEW;
        let mut changed = false;
        loop {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            if remaining.is_zero() {
                break;
            }
            let line = match self.read_line(remaining).await {
                Ok(line) => line,
                Err(_) if tokio::time::Instant::now() >= deadline => break,
                Err(e) => return Err(e),
            };
            if line.starts_with("* BYE") {
                return Ok(IdleOutcome::Bye);
            }
            if is_mailbox_change(&line) {
                changed = true;
                // Gmail often sends several updates at once (EXISTS, RECENT, FETCH):
                // collect the burst briefly, then end IDLE and report one change.
                let burst_end = tokio::time::Instant::now() + Duration::from_millis(300);
                loop {
                    let left = burst_end.saturating_duration_since(tokio::time::Instant::now());
                    if left.is_zero() {
                        break;
                    }
                    match self.read_line(left).await {
                        Ok(more) if more.starts_with("* BYE") => return Ok(IdleOutcome::Bye),
                        Ok(_) => {}
                        // Timeout (burst over); a broken connection shows up at DONE below.
                        Err(_) => break,
                    }
                }
                break;
            }
        }

        self.write("DONE\r\n").await?;
        self.read_tagged(&tag, "IDLE").await?;
        Ok(if changed { IdleOutcome::Changed } else { IdleOutcome::Quiet })
    }
}

fn connection_lost(e: &std::io::Error) -> String {
    format!("{}: {e}", tr("IMAP-Verbindung unterbrochen", "IMAP connection lost"))
}

/// "* 23 EXISTS" (new message) or "* 5 EXPUNGE" (message left the inbox).
fn is_mailbox_change(line: &str) -> bool {
    let mut parts = line.trim_end().split(' ');
    matches!(
        (parts.next(), parts.next().map(|n| n.parse::<u64>().is_ok()), parts.next(), parts.next()),
        (Some("*"), Some(true), Some("EXISTS" | "EXPUNGE"), None)
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_mailbox_changes() {
        assert!(is_mailbox_change("* 23 EXISTS\r\n"));
        assert!(is_mailbox_change("* 5 EXPUNGE\r\n"));
        assert!(!is_mailbox_change("* 23 RECENT\r\n"));
        assert!(!is_mailbox_change("* 4 FETCH (FLAGS (\\Seen))\r\n"));
        assert!(!is_mailbox_change("* OK still here\r\n"));
        assert!(!is_mailbox_change("X3 OK IDLE terminated\r\n"));
    }

    /// Talks to the real imap.gmail.com (network): TLS, greeting, and that a rejected
    /// XOAUTH2 login comes back as an error instead of hanging. `cargo test -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn gmail_rejects_bogus_token() {
        let tls = tls_connector().unwrap();
        let mut conn = Connection::open(&tls).await.expect("connect + greeting");
        let auth = STANDARD.encode("user=nobody@example.com\x01auth=Bearer invalid\x01\x01");
        let err = conn.authenticate_xoauth2(&auth).await.expect_err("must be rejected");
        assert!(err.contains("abgelehnt"), "{err}");
    }

    #[test]
    fn full_scope_check() {
        assert!(has_full_scope("openid https://mail.google.com/ email"));
        assert!(!has_full_scope("openid https://www.googleapis.com/auth/gmail.modify"));
    }
}
