//! Sending mail of plain mail accounts over SMTP (TLS on 465 or STARTTLS on 587).

use crate::i18n::{is_en, tr};
use crate::models::{ServerConfig, TlsMode};
use lettre::address::Envelope;
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Tokio1Executor};
use std::time::Duration;

const SMTP_TIMEOUT: Duration = Duration::from_secs(60);

/// Sends `raw` (a complete message without Bcc header) to the envelope recipients.
pub async fn send(server: &ServerConfig, username: &str, password: &str, envelope: &Envelope, raw: &[u8]) -> Result<(), String> {
    let tls = TlsParameters::builder(server.host.clone())
        .build_rustls()
        .map_err(|e| tls_setup_error(&server.host, &e))?;
    let tls = match server.security {
        TlsMode::Tls => Tls::Wrapper(tls),
        TlsMode::StartTls => Tls::Required(tls),
    };
    let transport = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&server.host)
        .port(server.port)
        .tls(tls)
        .credentials(Credentials::new(username.to_string(), password.to_string()))
        .timeout(Some(SMTP_TIMEOUT))
        .build();
    transport.send_raw(envelope, raw).await.map(|_| ()).map_err(describe)
}

/// Test-only: unencrypted SMTP to a local test server, no login.
#[cfg(test)]
pub async fn send_plain(host: &str, port: u16, envelope: &Envelope, raw: &[u8]) -> Result<(), String> {
    let transport = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
        .port(port)
        .tls(Tls::None)
        .timeout(Some(SMTP_TIMEOUT))
        .build();
    transport.send_raw(envelope, raw).await.map(|_| ()).map_err(describe)
}

/// Connects, upgrades to TLS and logs in, without sending anything.
pub async fn test(server: &ServerConfig, username: &str, password: &str) -> Result<(), String> {
    let tls = TlsParameters::builder(server.host.clone())
        .build_rustls()
        .map_err(|e| tls_setup_error(&server.host, &e))?;
    let tls = match server.security {
        TlsMode::Tls => Tls::Wrapper(tls),
        TlsMode::StartTls => Tls::Required(tls),
    };
    let transport: AsyncSmtpTransport<Tokio1Executor> = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(&server.host)
        .port(server.port)
        .tls(tls)
        .credentials(Credentials::new(username.to_string(), password.to_string()))
        .timeout(Some(Duration::from_secs(20)))
        .build();
    match transport.test_connection().await {
        Ok(true) => Ok(()),
        Ok(false) => Err(tr("Postausgangsserver antwortet nicht.", "The outgoing server isn't responding.")),
        Err(e) => Err(describe(e)),
    }
}

fn tls_setup_error(host: &str, e: &lettre::transport::smtp::Error) -> String {
    if is_en() {
        format!("TLS for {host}: {e}")
    } else {
        format!("TLS für {host}: {e}")
    }
}

fn describe(e: lettre::transport::smtp::Error) -> String {
    let code = e.status().map(|c| c.to_string());
    if is_en() {
        return match code.as_deref() {
            Some("535") | Some("534") | Some("530") => format!(
                "Sending rejected: sign-in to the outgoing server failed. Check the password; some providers require an app password. ({e})"
            ),
            Some(c) if c.starts_with("55") => format!("Sending rejected (recipient or sender not accepted): {e}"),
            _ if e.is_timeout() => "Sending timed out. Check the server and port of the outgoing server.".into(),
            _ => format!("Sending failed: {e}"),
        };
    }
    match code.as_deref() {
        Some("535") | Some("534") | Some("530") => format!(
            "Senden abgelehnt: Anmeldung am Postausgangsserver fehlgeschlagen. Passwort prüfen; manche Anbieter verlangen ein App-Passwort. ({e})"
        ),
        Some(c) if c.starts_with("55") => format!("Senden abgelehnt (Empfänger oder Absender nicht akzeptiert): {e}"),
        _ if e.is_timeout() => "Zeitüberschreitung beim Senden. Server und Port des Postausgangsservers prüfen.".into(),
        _ => format!("Senden fehlgeschlagen: {e}"),
    }
}
