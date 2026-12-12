//! Opening an authenticated IMAP session: TCP, TLS (implicit or STARTTLS), login.

use crate::i18n::{is_en, tr};
use crate::models::{ServerConfig, TlsMode};
use std::fmt;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_rustls::rustls;

pub type ImapSession = async_imap::Session<ImapStream>;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

/// The connection under the IMAP client: TLS in production; plain TCP only in tests against a
/// local test server.
pub enum ImapStream {
    Tls(Box<TlsStream<TcpStream>>),
    #[cfg(test)]
    Plain(TcpStream),
}

impl fmt::Debug for ImapStream {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ImapStream::Tls(_) => f.write_str("ImapStream::Tls"),
            #[cfg(test)]
            ImapStream::Plain(_) => f.write_str("ImapStream::Plain"),
        }
    }
}

impl AsyncRead for ImapStream {
    fn poll_read(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Tls(s) => Pin::new(s.as_mut()).poll_read(cx, buf),
            #[cfg(test)]
            ImapStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for ImapStream {
    fn poll_write(self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            ImapStream::Tls(s) => Pin::new(s.as_mut()).poll_write(cx, buf),
            #[cfg(test)]
            ImapStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Tls(s) => Pin::new(s.as_mut()).poll_flush(cx),
            #[cfg(test)]
            ImapStream::Plain(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            ImapStream::Tls(s) => Pin::new(s.as_mut()).poll_shutdown(cx),
            #[cfg(test)]
            ImapStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

/// Why a connection failed, so the UI can say what to do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConnectError {
    /// Server not reachable (DNS, port, firewall, timeout).
    Unreachable(String),
    /// TLS failed (wrong port for the chosen encryption, bad certificate).
    Tls(String),
    /// Server rejected username/password (or requires an app password).
    Auth(String),
    Protocol(String),
}

impl fmt::Display for ConnectError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if is_en() {
            return match self {
                ConnectError::Unreachable(e) => write!(f, "Server not reachable: {e}"),
                ConnectError::Tls(e) => write!(f, "Encrypted connection failed: {e}"),
                ConnectError::Auth(e) => write!(
                    f,
                    "Sign-in rejected. Check the username and password; some providers (Google, iCloud, Yahoo) require an app password. ({e})"
                ),
                ConnectError::Protocol(e) => write!(f, "IMAP error: {e}"),
            };
        }
        match self {
            ConnectError::Unreachable(e) => write!(f, "Server nicht erreichbar: {e}"),
            ConnectError::Tls(e) => write!(f, "Verschlüsselte Verbindung fehlgeschlagen: {e}"),
            ConnectError::Auth(e) => write!(
                f,
                "Anmeldung abgelehnt. Benutzername und Passwort prüfen; manche Anbieter (Google, iCloud, Yahoo) verlangen ein App-Passwort. ({e})"
            ),
            ConnectError::Protocol(e) => write!(f, "IMAP-Fehler: {e}"),
        }
    }
}

impl From<ConnectError> for String {
    fn from(e: ConnectError) -> String {
        e.to_string()
    }
}

/// Connects to `server` with its encryption and logs in.
pub async fn open(server: &ServerConfig, username: &str, password: &str) -> Result<ImapSession, ConnectError> {
    let tcp = connect_tcp(&server.host, server.port).await?;
    let stream = match server.security {
        TlsMode::Tls => tls_wrap(&server.host, tcp).await?,
        TlsMode::StartTls => {
            let mut client = async_imap::Client::new(tcp);
            read_greeting(&mut client).await?;
            tokio::time::timeout(CONNECT_TIMEOUT, client.run_command_and_check_ok("STARTTLS", None))
                .await
                .map_err(|_| ConnectError::Tls(tr("Zeitüberschreitung bei STARTTLS", "STARTTLS timed out")))?
                .map_err(|e| ConnectError::Tls(format!("STARTTLS: {e}")))?;
            tls_wrap(&server.host, client.into_inner()).await?
        }
    };
    login(stream, username, password, server.security == TlsMode::Tls).await
}

/// Test-only: unencrypted IMAP against a local test server.
#[cfg(test)]
pub async fn open_plain(host: &str, port: u16, username: &str, password: &str) -> Result<ImapSession, ConnectError> {
    let tcp = connect_tcp(host, port).await?;
    login(ImapStream::Plain(tcp), username, password, true).await
}

async fn login(stream: ImapStream, username: &str, password: &str, read_greeting_first: bool) -> Result<ImapSession, ConnectError> {
    let mut client = async_imap::Client::new(stream);
    if read_greeting_first {
        read_greeting(&mut client).await?;
    }
    tokio::time::timeout(CONNECT_TIMEOUT, client.login(username, password))
        .await
        .map_err(|_| ConnectError::Unreachable(tr("Zeitüberschreitung bei der Anmeldung", "Sign-in timed out")))?
        .map_err(|(e, _)| match e {
            async_imap::error::Error::No(msg) | async_imap::error::Error::Bad(msg) => ConnectError::Auth(msg),
            other => ConnectError::Protocol(other.to_string()),
        })
}

async fn read_greeting<T>(client: &mut async_imap::Client<T>) -> Result<(), ConnectError>
where
    T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + fmt::Debug + Send,
{
    match tokio::time::timeout(CONNECT_TIMEOUT, client.read_response()).await {
        Ok(Ok(Some(_))) => Ok(()),
        Ok(Ok(None)) => Err(ConnectError::Protocol(tr(
            "Server hat die Verbindung sofort geschlossen",
            "The server closed the connection immediately",
        ))),
        Ok(Err(e)) => Err(ConnectError::Protocol(e.to_string())),
        Err(_) => Err(ConnectError::Unreachable(tr(
            "keine Begrüßung vom Server (falscher Port?)",
            "no greeting from the server (wrong port?)",
        ))),
    }
}

async fn connect_tcp(host: &str, port: u16) -> Result<TcpStream, ConnectError> {
    let tcp = tokio::time::timeout(CONNECT_TIMEOUT, TcpStream::connect((host, port)))
        .await
        .map_err(|_| {
            ConnectError::Unreachable(if is_en() {
                format!("{host}:{port} isn't responding")
            } else {
                format!("{host}:{port} antwortet nicht")
            })
        })?
        .map_err(|e| ConnectError::Unreachable(format!("{host}:{port}: {e}")))?;
    // Notices a dead connection (sleep, network change) instead of hanging.
    let keepalive = socket2::TcpKeepalive::new()
        .with_time(Duration::from_secs(60))
        .with_interval(Duration::from_secs(10));
    let _ = socket2::SockRef::from(&tcp).set_tcp_keepalive(&keepalive);
    Ok(tcp)
}

async fn tls_wrap(host: &str, tcp: TcpStream) -> Result<ImapStream, ConnectError> {
    let connector = crate::imap_idle::tls_connector().map_err(ConnectError::Tls)?;
    let name = rustls::pki_types::ServerName::try_from(host.to_string()).map_err(|e| ConnectError::Tls(e.to_string()))?;
    let stream = tokio::time::timeout(CONNECT_TIMEOUT, connector.connect(name, tcp))
        .await
        .map_err(|_| ConnectError::Tls(tr("Zeitüberschreitung beim TLS-Handshake", "TLS handshake timed out")))?
        .map_err(|e| ConnectError::Tls(e.to_string()))?;
    Ok(ImapStream::Tls(Box::new(stream)))
}
