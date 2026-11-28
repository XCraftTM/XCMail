//! Turns a raw RFC 5322 message (as fetched over IMAP) into the app's `MailMessage`, the same
//! shape the Gmail API path produces, so the list, reader, search and threading code works
//! unchanged for plain mail accounts.

use crate::html_sanitize::html_to_plain_text;
use crate::models::{MailAttachment, MailMessage};
use mail_parser::{AddressList, MessageParser};
use sha2::{Digest, Sha256};

/// Characters of body text kept as the list snippet.
const SNIPPET_CHARS: usize = 200;

fn unknown_sender() -> String {
    crate::i18n::tr("Unbekannter Absender", "Unknown sender")
}

fn no_subject() -> String {
    crate::i18n::tr("(Kein Betreff)", "(No subject)")
}

/// Parses `raw`. `id` is the local message id (`<folder>/<uidvalidity>/<uid>`),
/// `labels` the labels derived from folder role and flags, `internal_date_ms` the server's
/// arrival time (used when the Date header is missing or broken).
pub fn parse_message(
    account_id: &str,
    id: &str,
    raw: &[u8],
    labels: Vec<String>,
    internal_date_ms: Option<i64>,
) -> MailMessage {
    let parsed = MessageParser::new().parse(raw);
    let Some(msg) = parsed else {
        // Not parseable as a message: keep it visible instead of dropping it silently.
        let text = String::from_utf8_lossy(raw).into_owned();
        return MailMessage {
            id: id.to_string(),
            thread_id: thread_id_for(None, None, None, id),
            account_id: account_id.to_string(),
            from_raw: unknown_sender(),
            from_name: unknown_sender(),
            from_email: String::new(),
            to_raw: String::new(),
            cc_raw: String::new(),
            subject: no_subject(),
            snippet: snippet_of(&text),
            body_text: text,
            body_html: String::new(),
            date_unix_ms: internal_date_ms.unwrap_or_else(|| chrono::Utc::now().timestamp_millis()),
            is_unread: labels.iter().any(|l| l == "UNREAD"),
            is_starred: labels.iter().any(|l| l == "STARRED"),
            has_attachments: false,
            label_ids: labels,
            message_id_header: None,
            attachments: Vec::new(),
        };
    };

    let (from_name, from_email, from_raw) = match msg.from().and_then(|a| a.first()) {
        Some(mb) => {
            let email = mb.address().unwrap_or("").to_string();
            let name = mb.name().map(str::trim).filter(|n| !n.is_empty()).unwrap_or(&email).to_string();
            let raw = if mb.name().is_some_and(|n| !n.trim().is_empty()) {
                format!("{} <{}>", name, email)
            } else {
                email.clone()
            };
            (name, email, raw)
        }
        None => (unknown_sender(), String::new(), unknown_sender()),
    };

    let to_raw = msg.to().map(|l| format_address_list(&l)).unwrap_or_default();
    let cc_raw = msg.cc().map(|l| format_address_list(&l)).unwrap_or_default();
    let subject = msg
        .subject()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(no_subject);

    let body_html = msg.body_html(0).map(|s| s.into_owned()).unwrap_or_default();
    let body_text = match msg.body_text(0) {
        Some(t) if !t.trim().is_empty() => t.into_owned(),
        _ => html_to_plain_text(&body_html),
    };
    // mail-parser converts a text-only message to HTML for body_html(); keep body_html empty
    // then, so the reader shows the plain text as plain text (like the Gmail path).
    let has_html_part = msg.html_body().any(|p| p.is_content_type("text", "html"));
    let body_html = if has_html_part { body_html } else { String::new() };

    let date_unix_ms = msg
        .date()
        .map(|d| d.to_timestamp() * 1000)
        .filter(|ms| *ms > 0)
        .or(internal_date_ms)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());

    let message_id_header = msg.message_id().map(|m| format!("<{}>", m.trim_matches(|c| c == '<' || c == '>')));
    let references: Vec<String> = msg.references().map(|l| l.iter().map(str::to_string).collect()).unwrap_or_default();
    let in_reply_to = msg.in_reply_to().and_then(|l| l.first().map(str::to_string));
    let thread_id = thread_id_for(
        references.first().map(String::as_str),
        in_reply_to.as_deref(),
        msg.message_id(),
        id,
    );

    let mut attachments = Vec::new();
    for (index, part) in msg.attachments().enumerate() {
        let mime_type = part
            .content_type()
            .map(|ct| match ct.subtype() {
                Some(sub) => format!("{}/{}", ct.ctype(), sub),
                None => ct.ctype().to_string(),
            })
            .unwrap_or_else(|| "application/octet-stream".into())
            .to_ascii_lowercase();
        let content_id = part
            .content_id()
            .map(|c| c.trim().trim_start_matches('<').trim_end_matches('>').to_string())
            .filter(|c| !c.is_empty());
        let file_name = part
            .attachment_name()
            .map(str::to_string)
            .or_else(|| content_id.clone())
            .unwrap_or_else(|| format!("anhang-{}", index + 1));
        let referenced = content_id
            .as_ref()
            .is_some_and(|cid| body_html.contains(&format!("cid:{cid}")));
        let is_inline = referenced || (part.is_inline() && mime_type.starts_with("image/") && content_id.is_some());
        attachments.push(MailAttachment {
            // The part's index among the attachments; stage 3 opens it from the raw message.
            id: index.to_string(),
            message_id: id.to_string(),
            account_id: account_id.to_string(),
            file_name,
            mime_type,
            size_bytes: part.decoded_len() as i64,
            content_id,
            is_inline,
        });
    }
    let has_attachments = attachments.iter().any(|a| !a.is_inline);

    MailMessage {
        id: id.to_string(),
        thread_id,
        account_id: account_id.to_string(),
        from_raw,
        from_name,
        from_email,
        to_raw,
        cc_raw,
        subject,
        snippet: snippet_of(&body_text),
        body_text,
        body_html,
        date_unix_ms,
        is_unread: labels.iter().any(|l| l == "UNREAD"),
        is_starred: labels.iter().any(|l| l == "STARRED"),
        has_attachments,
        label_ids: labels,
        message_id_header,
        attachments,
    }
}

fn format_address_list(list: &AddressList<'_>) -> String {
    let mut out = Vec::new();
    for mb in list.mailboxes() {
        let email = mb.address().unwrap_or("");
        match mb.name().map(str::trim).filter(|n| !n.is_empty()) {
            Some(name) if !email.is_empty() => out.push(format!("{name} <{email}>")),
            Some(name) => out.push(name.to_string()),
            None if !email.is_empty() => out.push(email.to_string()),
            None => {}
        }
    }
    out.join(", ")
}

fn snippet_of(text: &str) -> String {
    let collapsed: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    collapsed.chars().take(SNIPPET_CHARS).collect()
}

/// Conversation id like Gmail's threads: every message of a reply chain carries the
/// Message-ID of the chain's first message in References (or at least In-Reply-To), so that
/// root id groups them, also across folders (Inbox + Sent). Messages without any of these
/// headers form their own thread.
pub fn thread_id_for(
    first_reference: Option<&str>,
    in_reply_to: Option<&str>,
    message_id: Option<&str>,
    fallback_id: &str,
) -> String {
    let root = first_reference
        .or(in_reply_to)
        .or(message_id)
        .map(|r| r.trim().trim_start_matches('<').trim_end_matches('>').to_ascii_lowercase())
        .filter(|r| !r.is_empty());
    match root {
        Some(root) => {
            let digest = Sha256::digest(root.as_bytes());
            let hex: String = digest.iter().take(10).map(|b| format!("{b:02x}")).collect();
            format!("t{hex}")
        }
        None => format!("t-{fallback_id}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const PLAIN: &[u8] = b"From: =?UTF-8?Q?J=C3=BCrgen_M=C3=BCller?= <juergen@gmx.de>\r\n\
To: Erika <erika@web.de>, bob@example.com\r\n\
Subject: =?UTF-8?B?R3LDvMOfZSBhdXMgQmF5ZXJu?=\r\n\
Date: Sat, 28 Nov 2026 10:15:00 +0100\r\n\
Message-ID: <abc@gmx.de>\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
\r\n\
Hallo Erika,\r\n\r\nviele   Gr\xc3\xbc\xc3\x9fe!\r\n";

    #[test]
    fn parses_headers_body_and_labels() {
        let m = parse_message("a", "INBOX/1/5", PLAIN, vec!["INBOX".into(), "UNREAD".into()], None);
        assert_eq!(m.from_name, "Jürgen Müller");
        assert_eq!(m.from_email, "juergen@gmx.de");
        assert_eq!(m.from_raw, "Jürgen Müller <juergen@gmx.de>");
        assert_eq!(m.to_raw, "Erika <erika@web.de>, bob@example.com");
        assert_eq!(m.subject, "Grüße aus Bayern");
        assert_eq!(m.date_unix_ms, 1795857300000);
        assert!(m.body_text.contains("viele   Grüße!"));
        assert_eq!(m.snippet, "Hallo Erika, viele Grüße!");
        assert!(m.body_html.is_empty(), "plain-text mail must not get generated HTML");
        assert!(m.is_unread && !m.is_starred);
        assert_eq!(m.message_id_header.as_deref(), Some("<abc@gmx.de>"));
        assert!(!m.has_attachments);
    }

    #[test]
    fn replies_share_the_thread_of_their_root() {
        let reply = b"From: a@x.de\r\nSubject: Re: Test\r\nMessage-ID: <r2@x.de>\r\n\
In-Reply-To: <r1@x.de>\r\nReferences: <root@x.de> <r1@x.de>\r\n\r\nok\r\n";
        let root = b"From: b@x.de\r\nSubject: Test\r\nMessage-ID: <ROOT@x.de>\r\n\r\nhi\r\n";
        let a = parse_message("a", "INBOX/1/2", reply, vec![], None);
        let b = parse_message("a", "Sent/1/9", root, vec![], None);
        assert_eq!(a.thread_id, b.thread_id);
        let lone = parse_message("a", "INBOX/1/3", b"Subject: x\r\n\r\ny", vec![], None);
        assert_ne!(lone.thread_id, a.thread_id);
    }

    #[test]
    fn html_attachments_and_inline_images() {
        let raw = b"From: Shop <news@shop.de>\r\nSubject: Rechnung\r\nMIME-Version: 1.0\r\n\
Content-Type: multipart/mixed; boundary=\"B1\"\r\n\r\n\
--B1\r\nContent-Type: multipart/related; boundary=\"B2\"\r\n\r\n\
--B2\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hallo <img src=\"cid:logo1\"></p>\r\n\
--B2\r\nContent-Type: image/png\r\nContent-ID: <logo1>\r\nContent-Transfer-Encoding: base64\r\n\r\niVBORw0KGgo=\r\n--B2--\r\n\
--B1\r\nContent-Type: application/pdf; name=\"rechnung.pdf\"\r\nContent-Disposition: attachment; filename=\"rechnung.pdf\"\r\n\
Content-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n--B1--\r\n";
        let m = parse_message("a", "INBOX/1/4", raw, vec!["INBOX".into()], Some(42));
        assert!(m.body_html.contains("cid:logo1"));
        assert_eq!(m.body_text.trim(), "Hallo");
        assert_eq!(m.date_unix_ms, 42, "no Date header: server arrival time");
        let pdf = m.attachments.iter().find(|a| a.file_name == "rechnung.pdf").expect("pdf");
        assert!(!pdf.is_inline);
        assert_eq!(pdf.mime_type, "application/pdf");
        let logo = m.attachments.iter().find(|a| a.content_id.as_deref() == Some("logo1")).expect("logo");
        assert!(logo.is_inline);
        assert!(m.has_attachments);
    }
}
