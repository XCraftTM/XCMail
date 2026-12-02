//! Which server folder is Sent, Drafts, Trash, Spam and Archive, and which label a message
//! in a folder gets locally. Servers announce roles with SPECIAL-USE flags (RFC 6154); older
//! ones only by name, often localized ("Gesendet", "Papierkorb", "Gelöschte Elemente").

use crate::models::FolderRoles;

/// One entry of the server's folder list (IMAP LIST).
#[derive(Debug, Clone)]
pub struct ServerFolder {
    pub name: String,
    /// LIST attributes, e.g. `\Sent`, `\Noselect`, `\HasChildren`.
    pub attributes: Vec<String>,
}

impl ServerFolder {
    pub fn is_selectable(&self) -> bool {
        !self
            .attributes
            .iter()
            .any(|a| a.eq_ignore_ascii_case("\\Noselect") || a.eq_ignore_ascii_case("\\NonExistent"))
    }

    fn has(&self, flag: &str) -> bool {
        self.attributes.iter().any(|a| a.eq_ignore_ascii_case(flag))
    }
}

const SENT_NAMES: &[&str] = &["sent", "sent items", "sent messages", "sent mail", "gesendet", "gesendete objekte", "gesendete elemente", "gesendete nachrichten", "outbox"];
const DRAFT_NAMES: &[&str] = &["drafts", "draft", "entwürfe", "entwuerfe", "entwurf"];
const TRASH_NAMES: &[&str] = &["trash", "deleted", "deleted items", "deleted messages", "bin", "papierkorb", "gelöscht", "gelöschte elemente", "gelöschte objekte"];
const SPAM_NAMES: &[&str] = &["spam", "junk", "junk e-mail", "junk email", "spamverdacht", "unerwünscht"];
const ARCHIVE_NAMES: &[&str] = &["archive", "archiv", "archives"];

/// Picks the role folders: SPECIAL-USE flags first, then well-known names (also below a
/// parent such as "INBOX.Sent" or "[Gmail]/Gesendet").
pub fn detect_roles(folders: &[ServerFolder], delimiter: Option<&str>) -> FolderRoles {
    let selectable: Vec<&ServerFolder> = folders.iter().filter(|f| f.is_selectable()).collect();
    let by_flag = |flag: &str| selectable.iter().find(|f| f.has(flag)).map(|f| f.name.clone());
    let by_name = |names: &[&str]| {
        selectable
            .iter()
            .find(|f| {
                let leaf = leaf_name(&f.name, delimiter).to_lowercase();
                names.contains(&leaf.as_str())
            })
            .map(|f| f.name.clone())
    };
    FolderRoles {
        sent: by_flag("\\Sent").or_else(|| by_name(SENT_NAMES)),
        drafts: by_flag("\\Drafts").or_else(|| by_name(DRAFT_NAMES)),
        trash: by_flag("\\Trash").or_else(|| by_name(TRASH_NAMES)),
        spam: by_flag("\\Junk").or_else(|| by_name(SPAM_NAMES)),
        archive: by_flag("\\Archive").or_else(|| by_name(ARCHIVE_NAMES)),
    }
}

/// Folders that must not be synced as normal folders: Gmail's "All Mail" and "Important"
/// contain every message a second time, and "\Flagged" virtual folders duplicate starred mail.
pub fn is_virtual(folder: &ServerFolder) -> bool {
    folder.has("\\All") || folder.has("\\Flagged") || folder.has("\\Important")
}

/// Last path segment of a folder name, decoded for display and name matching.
fn leaf_name(name: &str, delimiter: Option<&str>) -> String {
    let leaf = match delimiter.filter(|d| !d.is_empty()) {
        Some(d) => name.rsplit(d).next().unwrap_or(name),
        None => name,
    };
    decode_utf7(leaf)
}

/// Folder names on the wire use IMAP's "modified UTF-7" (RFC 3501 5.1.3): printable ASCII as
/// is, "&" as "&-", everything else as "&" + base64 (with "," for "/") of UTF-16BE + "-".
/// "Entwürfe" is "Entw&APw-rfe". Names are kept encoded for commands and decoded for display.
pub fn decode_utf7(name: &str) -> String {
    let mut out = String::new();
    let mut rest = name;
    while let Some(start) = rest.find('&') {
        out.push_str(&rest[..start]);
        let after = &rest[start + 1..];
        let Some(end) = after.find('-') else {
            out.push_str(&rest[start..]);
            return out;
        };
        let chunk = &after[..end];
        if chunk.is_empty() {
            out.push('&');
        } else {
            match decode_utf16_b64(chunk) {
                Some(text) => out.push_str(&text),
                None => out.push_str(&rest[start..start + 2 + end]),
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    out
}

fn decode_utf16_b64(chunk: &str) -> Option<String> {
    use base64::Engine;
    let b64: String = chunk.replace(',', "/");
    let bytes = base64::engine::general_purpose::STANDARD_NO_PAD.decode(b64.trim_end_matches('=')).ok()?;
    if bytes.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = bytes.chunks(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
    String::from_utf16(&units).ok()
}

/// Inverse of `decode_utf7`, for folders XCMail creates itself.
pub fn encode_utf7(name: &str) -> String {
    use base64::Engine;
    let mut out = String::new();
    let mut pending: Vec<u16> = Vec::new();
    let flush = |pending: &mut Vec<u16>, out: &mut String| {
        if pending.is_empty() {
            return;
        }
        let bytes: Vec<u8> = pending.iter().flat_map(|u| u.to_be_bytes()).collect();
        let b64 = base64::engine::general_purpose::STANDARD_NO_PAD.encode(bytes).replace('/', ",");
        out.push('&');
        out.push_str(&b64);
        out.push('-');
        pending.clear();
    };
    for ch in name.chars() {
        if (' '..='~').contains(&ch) {
            flush(&mut pending, &mut out);
            if ch == '&' {
                out.push_str("&-");
            } else {
                out.push(ch);
            }
        } else {
            let mut buf = [0u16; 2];
            pending.extend_from_slice(ch.encode_utf16(&mut buf));
        }
    }
    flush(&mut pending, &mut out);
    out
}

/// The local label for messages in `folder`: the same ids the Gmail path uses for the
/// standard folders, so counts, folder views and actions work alike; other folders become
/// `FOLDER:<name>`.
pub fn label_for_folder(folder: &str, roles: &FolderRoles) -> String {
    if folder.eq_ignore_ascii_case("INBOX") {
        return "INBOX".into();
    }
    let is = |role: &Option<String>| role.as_deref() == Some(folder);
    if is(&roles.sent) {
        "SENT".into()
    } else if is(&roles.drafts) {
        "DRAFT".into()
    } else if is(&roles.trash) {
        "TRASH".into()
    } else if is(&roles.spam) {
        "SPAM".into()
    } else {
        format!("FOLDER:{folder}")
    }
}

/// The server folder behind a folder view (the reverse of `label_for_folder`); None for views
/// that span folders, like Starred.
pub fn folder_for_label(label: &str, roles: &FolderRoles) -> Option<String> {
    match label {
        "INBOX" | "ALL_INBOXES" | "PRIMARY" => Some("INBOX".into()),
        "SENT" => roles.sent.clone(),
        "DRAFT" => roles.drafts.clone(),
        "TRASH" => roles.trash.clone(),
        "SPAM" => roles.spam.clone(),
        other => other.strip_prefix("FOLDER:").map(str::to_string),
    }
}

/// Labels of one message: its folder's label plus UNREAD / STARRED from the IMAP flags.
pub fn labels_for(folder_label: &str, flags: &[String]) -> Vec<String> {
    let has = |f: &str| flags.iter().any(|x| x.eq_ignore_ascii_case(f));
    let mut labels = vec![folder_label.to_string()];
    if !has("\\Seen") {
        labels.push("UNREAD".into());
    }
    if has("\\Flagged") {
        labels.push("STARRED".into());
    }
    labels
}

/// Folder name for display: decoded, without the "INBOX." prefix some servers put on every
/// folder, levels joined with " / ".
pub fn display_name(folder: &str, delimiter: Option<&str>) -> String {
    if folder.eq_ignore_ascii_case("INBOX") {
        return crate::i18n::tr("Posteingang", "Inbox");
    }
    let decoded = decode_utf7(folder);
    match delimiter.filter(|d| !d.is_empty()) {
        Some(d) => {
            let trimmed = decoded
                .strip_prefix(&format!("INBOX{d}"))
                .or_else(|| decoded.strip_prefix(&format!("Inbox{d}")))
                .unwrap_or(&decoded);
            trimmed.split(d).collect::<Vec<_>>().join(" / ")
        }
        None => decoded,
    }
}

/// Local message id for a message on the server. UIDs are only unique within one folder and
/// one UIDVALIDITY, so all three are part of the id.
pub fn message_id(folder: &str, uid_validity: u32, uid: u32) -> String {
    format!("{folder}/{uid_validity}/{uid}")
}

/// Inverse of `message_id`: (folder, uid_validity, uid). The folder may itself contain "/".
pub fn split_message_id(id: &str) -> Option<(&str, u32, u32)> {
    let (rest, uid) = id.rsplit_once('/')?;
    let (folder, validity) = rest.rsplit_once('/')?;
    Some((folder, validity.parse().ok()?, uid.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(name: &str, attrs: &[&str]) -> ServerFolder {
        ServerFolder { name: name.into(), attributes: attrs.iter().map(|a| a.to_string()).collect() }
    }

    #[test]
    fn roles_from_special_use_flags() {
        let folders = vec![
            f("INBOX", &[]),
            f("[Gmail]", &["\\Noselect", "\\HasChildren"]),
            f("[Gmail]/Gesendet", &["\\Sent"]),
            f("[Gmail]/Entwürfe", &["\\Drafts"]),
            f("[Gmail]/Papierkorb", &["\\Trash"]),
            f("[Gmail]/Spam", &["\\Junk"]),
            f("[Gmail]/Alle Nachrichten", &["\\All"]),
        ];
        let r = detect_roles(&folders, Some("/"));
        assert_eq!(r.sent.as_deref(), Some("[Gmail]/Gesendet"));
        assert_eq!(r.drafts.as_deref(), Some("[Gmail]/Entwürfe"));
        assert_eq!(r.trash.as_deref(), Some("[Gmail]/Papierkorb"));
        assert_eq!(r.spam.as_deref(), Some("[Gmail]/Spam"));
        assert_eq!(r.archive, None);
        assert!(is_virtual(&folders[6]));
    }

    #[test]
    fn roles_from_localized_names() {
        let folders = vec![
            f("INBOX", &[]),
            f("INBOX.Gesendet", &[]),
            f("INBOX.Entwürfe", &[]),
            f("INBOX.Gelöscht", &[]),
            f("INBOX.Spamverdacht", &[]),
            f("INBOX.Archiv", &[]),
        ];
        let r = detect_roles(&folders, Some("."));
        assert_eq!(r.sent.as_deref(), Some("INBOX.Gesendet"));
        assert_eq!(r.drafts.as_deref(), Some("INBOX.Entwürfe"));
        assert_eq!(r.trash.as_deref(), Some("INBOX.Gelöscht"));
        assert_eq!(r.spam.as_deref(), Some("INBOX.Spamverdacht"));
        assert_eq!(r.archive.as_deref(), Some("INBOX.Archiv"));
    }

    #[test]
    fn modified_utf7_names() {
        assert_eq!(decode_utf7("Entw&APw-rfe"), "Entwürfe");
        assert_eq!(decode_utf7("INBOX.Gel&APY-scht"), "INBOX.Gelöscht");
        assert_eq!(decode_utf7("Tom &- Jerry"), "Tom & Jerry");
        assert_eq!(decode_utf7("&ZeVnLIqe-"), "日本語");
        for name in ["Entwürfe", "Tom & Jerry", "日本語 Ordner", "Plain", "Ünïcödé/Sub"] {
            assert_eq!(decode_utf7(&encode_utf7(name)), name);
        }
        assert_eq!(encode_utf7("Entwürfe"), "Entw&APw-rfe");
        // Role detection works on encoded names from the server.
        let folders = vec![f("Entw&APw-rfe", &[]), f("Gel&APY-scht", &[])];
        let r = detect_roles(&folders, Some("/"));
        assert_eq!(r.drafts.as_deref(), Some("Entw&APw-rfe"));
        assert_eq!(r.trash.as_deref(), Some("Gel&APY-scht"));
    }

    #[test]
    fn display_names() {
        assert_eq!(display_name("INBOX", Some(".")), "Posteingang");
        assert_eq!(display_name("INBOX.Projekte.2026", Some(".")), "Projekte / 2026");
        assert_eq!(display_name("Entw&APw-rfe", Some("/")), "Entwürfe");
        assert_eq!(display_name("Kunden/Müller &- Sohn", Some("/")), "Kunden / Müller & Sohn");
    }

    #[test]
    fn labels_and_ids() {
        let roles = FolderRoles { sent: Some("Gesendet".into()), ..Default::default() };
        assert_eq!(label_for_folder("inbox", &roles), "INBOX");
        assert_eq!(label_for_folder("Gesendet", &roles), "SENT");
        assert_eq!(label_for_folder("Projekte/2026", &roles), "FOLDER:Projekte/2026");
        assert_eq!(labels_for("INBOX", &["\\Flagged".into()]), vec!["INBOX", "UNREAD", "STARRED"]);
        assert_eq!(labels_for("INBOX", &["\\Seen".into()]), vec!["INBOX"]);
        let id = message_id("Projekte/2026", 17, 4711);
        assert_eq!(split_message_id(&id), Some(("Projekte/2026", 17, 4711)));
    }
}
