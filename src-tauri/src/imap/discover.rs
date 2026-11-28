//! Finds the mail servers of an address's domain for "Anderer Anbieter":
//! 1. SRV records (RFC 6186: _imaps._tcp, _imap._tcp, _submissions._tcp, _submission._tcp),
//! 2. the MX record: well-known providers are recognized by it (Google Workspace, Microsoft
//!    365, iCloud, IONOS, …); otherwise its host usually serves IMAP/SMTP too (typical for
//!    web hosters, e.g. MX kweb01.de),
//! 3. the common names imap./smtp./mail.<domain>.
//! Every candidate is checked before it is suggested: implicit-TLS ports with a real TLS
//! handshake (so the certificate matches the name), STARTTLS ports with a TCP connect.

use crate::models::{DiscoveredServers, ServerConfig, TlsMode};
use hickory_resolver::proto::rr::RData;
use hickory_resolver::TokioResolver;
use std::time::Duration;
use tokio::net::TcpStream;

const PROBE_TIMEOUT: Duration = Duration::from_secs(4);

/// Provider id (as in the frontend's presets) for an MX host, when it belongs to a provider
/// whose servers differ from the MX host.
pub fn provider_for_mx(mx_host: &str) -> Option<&'static str> {
    let host = mx_host.trim_end_matches('.').to_ascii_lowercase();
    let ends = |suffix: &str| host == suffix || host.ends_with(&format!(".{suffix}"));
    if ends("google.com") || ends("googlemail.com") {
        Some("gmail")
    } else if ends("outlook.com") || ends("hotmail.com") {
        Some("outlook")
    } else if ends("icloud.com") {
        Some("icloud")
    } else if ends("kundenserver.de") || ends("ionos.de") || ends("ionos.com") || ends("1and1.com") {
        Some("ionos")
    } else if ends("gmx.net") {
        Some("gmx")
    } else if ends("web.de") {
        Some("webde")
    } else if ends("t-online.de") {
        Some("tonline")
    } else if ends("yahoodns.net") {
        Some("yahoo")
    } else if ends("posteo.de") {
        Some("posteo")
    } else if ends("mailbox.org") {
        Some("mailboxorg")
    } else {
        None
    }
}

fn domain_of(email: &str) -> Option<String> {
    let domain = email.trim().rsplit_once('@')?.1.trim().trim_end_matches('.').to_ascii_lowercase();
    (domain.contains('.') && !domain.contains(char::is_whitespace)).then_some(domain)
}

fn resolver() -> Result<TokioResolver, String> {
    TokioResolver::builder_tokio()
        .and_then(|b| b.build())
        .map_err(|e| format!("{}: {e}", crate::i18n::tr("DNS nicht verfügbar", "DNS not available")))
}

/// (host, port) of the best SRV record, or None (also for "." = service not offered).
async fn srv(resolver: &TokioResolver, name: &str) -> Option<(String, u16)> {
    let lookup = resolver.srv_lookup(name).await.ok()?;
    lookup
        .answers()
        .iter()
        .filter_map(|r| match &r.data {
            RData::SRV(s) => Some((s.priority, s.target.to_utf8().trim_end_matches('.').to_string(), s.port)),
            _ => None,
        })
        .filter(|(_, target, port)| !target.is_empty() && *port != 0)
        .min_by_key(|(prio, ..)| *prio)
        .map(|(_, target, port)| (target, port))
}

async fn mx(resolver: &TokioResolver, domain: &str) -> Option<String> {
    let lookup = resolver.mx_lookup(domain).await.ok()?;
    lookup
        .answers()
        .iter()
        .filter_map(|r| match &r.data {
            RData::MX(m) => Some((m.preference, m.exchange.to_utf8().trim_end_matches('.').to_string())),
            _ => None,
        })
        .filter(|(_, host)| !host.is_empty())
        .min_by_key(|(pref, _)| *pref)
        .map(|(_, host)| host)
}

/// Whether `server` answers: TLS handshake with certificate check for implicit TLS, TCP
/// connect for STARTTLS (the upgrade itself is checked by the connection test).
pub async fn probe(server: &ServerConfig) -> bool {
    let connect = tokio::time::timeout(PROBE_TIMEOUT, TcpStream::connect((server.host.as_str(), server.port)));
    let Ok(Ok(tcp)) = connect.await else { return false };
    match server.security {
        TlsMode::StartTls => true,
        TlsMode::Tls => {
            let Ok(connector) = crate::imap_idle::tls_connector() else { return false };
            let Ok(name) = tokio_rustls::rustls::pki_types::ServerName::try_from(server.host.clone()) else {
                return false;
            };
            matches!(tokio::time::timeout(PROBE_TIMEOUT, connector.connect(name, tcp)).await, Ok(Ok(_)))
        }
    }
}

/// First candidate that answers (checked in parallel, order = preference).
async fn first_reachable(candidates: Vec<ServerConfig>) -> Option<ServerConfig> {
    let results = futures::future::join_all(candidates.iter().map(probe)).await;
    candidates.into_iter().zip(results).find(|(_, ok)| *ok).map(|(c, _)| c)
}

fn server(host: &str, port: u16, security: TlsMode) -> ServerConfig {
    ServerConfig { host: host.to_string(), port, security }
}

/// Where the servers were found: the MX record.
fn mx_source(host: &str) -> String {
    format!("{}: {host}", crate::i18n::tr("MX-Eintrag", "MX record"))
}

pub async fn discover(email: &str) -> Result<Option<DiscoveredServers>, String> {
    let Some(domain) = domain_of(email) else { return Ok(None) };
    let resolver = resolver()?;

    // 1. SRV records published for mail clients.
    let names = [
        format!("_imaps._tcp.{domain}."),
        format!("_imap._tcp.{domain}."),
        format!("_submissions._tcp.{domain}."),
        format!("_submission._tcp.{domain}."),
    ];
    let (imaps, imap, submissions, submission) = tokio::join!(
        srv(&resolver, &names[0]),
        srv(&resolver, &names[1]),
        srv(&resolver, &names[2]),
        srv(&resolver, &names[3]),
    );
    let mut imap_candidates = Vec::new();
    let mut smtp_candidates = Vec::new();
    if let Some((h, p)) = imaps {
        imap_candidates.push(server(&h, p, TlsMode::Tls));
    }
    if let Some((h, p)) = imap {
        imap_candidates.push(server(&h, p, TlsMode::StartTls));
    }
    if let Some((h, p)) = submissions {
        smtp_candidates.push(server(&h, p, TlsMode::Tls));
    }
    if let Some((h, p)) = submission {
        smtp_candidates.push(server(&h, p, TlsMode::StartTls));
    }
    let from_srv = !imap_candidates.is_empty() && !smtp_candidates.is_empty();

    // 2. MX record: a known provider, or the host itself.
    let mx_host = if from_srv { None } else { mx(&resolver, &format!("{domain}.")).await };
    if let Some(provider) = mx_host.as_deref().and_then(provider_for_mx) {
        return Ok(Some(DiscoveredServers {
            imap: None,
            smtp: None,
            provider: Some(provider.to_string()),
            source: mx_source(&mx_host.unwrap_or_default()),
        }));
    }
    if let Some(host) = &mx_host {
        imap_candidates.extend([server(host, 993, TlsMode::Tls), server(host, 143, TlsMode::StartTls)]);
        smtp_candidates.extend([server(host, 465, TlsMode::Tls), server(host, 587, TlsMode::StartTls)]);
    }

    // 3. Common names.
    for prefix in ["imap", "mail"] {
        let host = format!("{prefix}.{domain}");
        imap_candidates.extend([server(&host, 993, TlsMode::Tls), server(&host, 143, TlsMode::StartTls)]);
    }
    for prefix in ["smtp", "mail"] {
        let host = format!("{prefix}.{domain}");
        smtp_candidates.extend([server(&host, 465, TlsMode::Tls), server(&host, 587, TlsMode::StartTls)]);
    }

    let (imap, smtp) = tokio::join!(first_reachable(imap_candidates), first_reachable(smtp_candidates));
    if imap.is_none() && smtp.is_none() {
        return Ok(None);
    }
    let source = if from_srv {
        crate::i18n::tr("SRV-Einträge der Domain", "the domain's SRV records")
    } else if let Some(host) = mx_host.filter(|h| imap.as_ref().is_some_and(|s| &s.host == h)) {
        mx_source(&host)
    } else {
        crate::i18n::tr("übliche Servernamen", "common server names")
    };
    Ok(Some(DiscoveredServers { imap, smtp, provider: None, source }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_providers_by_mx() {
        assert_eq!(provider_for_mx("aspmx.l.google.com."), Some("gmail"));
        assert_eq!(provider_for_mx("example-de.mail.protection.outlook.com"), Some("outlook"));
        assert_eq!(provider_for_mx("mx01.mail.icloud.com"), Some("icloud"));
        assert_eq!(provider_for_mx("mx00.kundenserver.de"), Some("ionos"));
        assert_eq!(provider_for_mx("kweb01.de"), None);
        assert_eq!(provider_for_mx("notgoogle.com"), None);
    }

    #[test]
    fn extracts_domain() {
        assert_eq!(domain_of(" Panel@XCraftTM.dev "), Some("xcrafttm.dev".into()));
        assert_eq!(domain_of("kein-at"), None);
        assert_eq!(domain_of("a@localhost"), None);
    }

    /// Real DNS: `cargo test real_dns -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn real_dns_discovery() {
        for email in ["panel@xcrafttm.dev", "someone@posteo.de", "x@xcraftlabs-nonexistent-domain-4711.de"] {
            println!("{email}: {:?}", discover(email).await);
        }
        let found = discover("panel@xcrafttm.dev").await.unwrap().expect("servers");
        assert_eq!(found.imap.as_ref().unwrap().host, "kweb01.de");
        assert_eq!(found.smtp.as_ref().unwrap().host, "kweb01.de");
    }
}
