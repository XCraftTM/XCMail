//! What the reading actions (mark read, star, archive, move, trash, undo) do on an IMAP
//! server. The UI speaks Gmail's label language ("remove INBOX" = archive, "add TRASH" =
//! delete); here that becomes flag changes and moves between folders.

use super::connect::ImapSession;
use super::folders::{self, label_for_folder, split_message_id};
use super::step_err;
use super::sync::list_folders;
use crate::i18n::{is_en, tr};
use crate::models::{ImapAccountConfig, MailMessage};
use futures::TryStreamExt;
use std::collections::BTreeMap;

/// Folders XCMail creates when the server has none for that role.
const DEFAULT_ARCHIVE: &str = "Archiv";
const DEFAULT_TRASH: &str = "Papierkorb";
const DEFAULT_SENT: &str = "Gesendet";
const DEFAULT_DRAFTS: &str = "Entwürfe";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Role {
    Archive,
    Trash,
    Sent,
    Drafts,
}

/// Where a message has to go for a label change (None: it stays in its folder).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    Inbox,
    Role(Role),
    Spam,
    Folder(String),
}

/// The plan for one message: flags to set/clear and an optional move.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Change {
    pub add_flags: Vec<&'static str>,
    pub remove_flags: Vec<&'static str>,
    pub move_to: Option<Target>,
}

/// Translates a Gmail-style label change into IMAP terms for a message currently carrying
/// `current_label` (its folder's label). Sent and draft copies never move: archiving or
/// deleting a conversation leaves your own sent mail in Sent, as IMAP clients do.
pub fn plan_change(current_label: &str, add: &[String], remove: &[String]) -> Change {
    let mut change = Change::default();
    let adds = |l: &str| add.iter().any(|x| x == l);
    let removes = |l: &str| remove.iter().any(|x| x == l);
    if adds("UNREAD") {
        change.remove_flags.push("\\Seen");
    }
    if removes("UNREAD") {
        change.add_flags.push("\\Seen");
    }
    if adds("STARRED") {
        change.add_flags.push("\\Flagged");
    }
    if removes("STARRED") {
        change.remove_flags.push("\\Flagged");
    }

    if current_label == "SENT" || current_label == "DRAFT" {
        return change;
    }
    let target = add.iter().find_map(|l| match l.as_str() {
        "INBOX" if current_label != "INBOX" => Some(Target::Inbox),
        "TRASH" if current_label != "TRASH" => Some(Target::Role(Role::Trash)),
        "SPAM" if current_label != "SPAM" => Some(Target::Spam),
        other => other
            .strip_prefix("FOLDER:")
            .filter(|f| format!("FOLDER:{f}") != current_label)
            .map(|f| Target::Folder(f.to_string())),
    });
    change.move_to = target.or_else(|| {
        if !removes(current_label) {
            return None;
        }
        Some(match current_label {
            // Gmail's archive: out of the inbox, still kept.
            "INBOX" => Target::Role(Role::Archive),
            // Out of trash, spam or a custom folder: back to the inbox.
            _ => Target::Inbox,
        })
    });
    change
}

fn role_slot(config: &mut ImapAccountConfig, role: Role) -> &mut Option<String> {
    match role {
        Role::Archive => &mut config.folders.archive,
        Role::Trash => &mut config.folders.trash,
        Role::Sent => &mut config.folders.sent,
        Role::Drafts => &mut config.folders.drafts,
    }
}

/// The folder for `role`; looks it up again on the server and creates it when missing.
/// Returns whether `config` changed (the caller saves it).
pub async fn ensure_role_folder(session: &mut ImapSession, config: &mut ImapAccountConfig, role: Role) -> Result<(String, bool), String> {
    if let Some(name) = role_slot(config, role).clone() {
        return Ok((name, false));
    }
    let (list, delimiter) = list_folders(session).await?;
    let detected = folders::detect_roles(&list, delimiter.as_deref());
    let found = match role {
        Role::Archive => detected.archive,
        Role::Trash => detected.trash,
        Role::Sent => detected.sent,
        Role::Drafts => detected.drafts,
    };
    let name = match found {
        Some(name) => name,
        None => {
            let base = match role {
                Role::Archive => DEFAULT_ARCHIVE,
                Role::Trash => DEFAULT_TRASH,
                Role::Sent => DEFAULT_SENT,
                Role::Drafts => DEFAULT_DRAFTS,
            };
            // Servers that keep every folder below INBOX ("INBOX.Sent") want new ones there too.
            let others: Vec<&str> = list.iter().map(|f| f.name.as_str()).filter(|n| !n.eq_ignore_ascii_case("INBOX")).collect();
            let name = match delimiter.as_deref() {
                Some(d) if !others.is_empty() && others.iter().all(|n| n.starts_with(&format!("INBOX{d}"))) => {
                    format!("INBOX{d}{}", folders::encode_utf7(base))
                }
                _ => folders::encode_utf7(base),
            };
            if let Err(e) = session.create(&name).await {
                // Created meanwhile by another client is fine; anything else is an error.
                let (list, _) = list_folders(session).await?;
                if !list.iter().any(|f| f.name == name) {
                    let shown = folders::decode_utf7(&name);
                    return Err(if is_en() {
                        format!("Couldn't create the folder \"{shown}\": {e}")
                    } else {
                        format!("Ordner „{shown}“ konnte nicht angelegt werden: {e}")
                    });
                }
            }
            name
        }
    };
    *role_slot(config, role) = Some(name.clone());
    Ok((name, true))
}

/// Applies a label change to the given local messages on the server. Returns the local label
/// delta per message id (to mirror the change in the database right away) and whether the
/// account config gained a folder role.
pub async fn apply_label_change(
    session: &mut ImapSession,
    config: &mut ImapAccountConfig,
    messages: &[MailMessage],
    add: &[String],
    remove: &[String],
) -> Result<(Vec<(String, Vec<String>, Vec<String>)>, bool), String> {
    let roles = config.folders.clone();
    let caps = session.capabilities().await.ok();
    let can_move = caps.as_ref().is_some_and(|c| c.has_str("MOVE"));
    let uidplus = caps.as_ref().is_some_and(|c| c.has_str("UIDPLUS"));
    let mut config_changed = false;

    let all_sent_or_draft = !messages.is_empty()
        && messages.iter().all(|m| {
            split_message_id(&m.id).is_some_and(|(f, _, _)| matches!(label_for_folder(f, &roles).as_str(), "SENT" | "DRAFT"))
        });
    let explicit_trash = add.iter().any(|l| l == "TRASH");

    // Group by source folder: one SELECT per folder.
    let mut by_folder: BTreeMap<String, Vec<(u32, u32, &MailMessage, Change)>> = BTreeMap::new();
    for m in messages {
        let Some((folder, validity, uid)) = split_message_id(&m.id) else { continue };
        let current = label_for_folder(folder, &roles);
        let mut change = plan_change(&current, add, remove);
        // Deleting a standalone Sent or Draft message moves it to Trash; in a mixed Inbox+Sent
        // conversation the Sent copy stays in Sent (standard IMAP behavior).
        if all_sent_or_draft && explicit_trash && change.move_to.is_none() {
            change.move_to = Some(Target::Role(Role::Trash));
        }
        if change == Change::default() {
            continue;
        }
        by_folder.entry(folder.to_string()).or_default().push((validity, uid, m, change));
    }

    let mut local = Vec::new();
    for (folder, items) in by_folder {
        let mailbox = session.select(&folder).await.map_err(step_err("Ordner öffnen", "Opening folder"))?;
        let validity = mailbox.uid_validity.unwrap_or(0);
        let items: Vec<_> = items.into_iter().filter(|(v, ..)| *v == validity).collect();
        if items.is_empty() {
            continue; // folder was renumbered; the next sync reloads it
        }

        for flag in ["\\Seen", "\\Flagged"] {
            for (sign, pick) in [("+", true), ("-", false)] {
                let uids: Vec<String> = items
                    .iter()
                    .filter(|(.., c)| if pick { c.add_flags.contains(&flag) } else { c.remove_flags.contains(&flag) })
                    .map(|(_, uid, ..)| uid.to_string())
                    .collect();
                if !uids.is_empty() {
                    let _: Vec<_> = session
                        .uid_store(uids.join(","), format!("{sign}FLAGS.SILENT ({flag})"))
                        .await
                        .map_err(step_err("Markieren", "Flagging"))?
                        .try_collect()
                        .await
                        .map_err(step_err("Markieren", "Flagging"))?;
                }
            }
        }

        // Moves, grouped by destination.
        let mut moves: BTreeMap<String, Vec<u32>> = BTreeMap::new();
        for (_, uid, _, change) in &items {
            let Some(target) = &change.move_to else { continue };
            let dest = match target {
                Target::Inbox => "INBOX".to_string(),
                Target::Folder(name) => name.clone(),
                Target::Spam => match &roles.spam {
                    Some(s) => s.clone(),
                    None => return Err(tr("Dieses Konto hat keinen Spam-Ordner.", "This account has no spam folder.")),
                },
                Target::Role(role) => {
                    let (name, changed) = ensure_role_folder(session, config, *role).await?;
                    config_changed |= changed;
                    // ensure_role_folder may have listed folders: select the source again.
                    session.select(&folder).await.map_err(step_err("Ordner öffnen", "Opening folder"))?;
                    name
                }
            };
            moves.entry(dest).or_default().push(*uid);
        }
        for (dest, uids) in &moves {
            let set = uids.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
            move_uids(session, &set, dest, can_move, uidplus).await?;
        }

        for (_, uid, m, change) in &items {
            let mut add_labels: Vec<String> = Vec::new();
            let mut remove_labels: Vec<String> = Vec::new();
            if change.remove_flags.contains(&"\\Seen") {
                add_labels.push("UNREAD".into());
            }
            if change.add_flags.contains(&"\\Seen") {
                remove_labels.push("UNREAD".into());
            }
            if change.add_flags.contains(&"\\Flagged") {
                add_labels.push("STARRED".into());
            }
            if change.remove_flags.contains(&"\\Flagged") {
                remove_labels.push("STARRED".into());
            }
            if let Some(dest) = moves.iter().find(|(_, u)| u.contains(uid)).map(|(d, _)| d) {
                remove_labels.push(label_for_folder(&folder, &config.folders));
                add_labels.push(label_for_folder(dest, &config.folders));
            }
            local.push((m.id.clone(), add_labels, remove_labels));
        }
    }
    Ok((local, config_changed))
}

/// Moves messages (UIDs in the selected folder): MOVE where supported, else COPY + delete.
async fn move_uids(session: &mut ImapSession, set: &str, dest: &str, can_move: bool, uidplus: bool) -> Result<(), String> {
    if can_move {
        return session.uid_mv(set, dest).await.map_err(step_err("Verschieben", "Moving"));
    }
    session.uid_copy(set, dest).await.map_err(step_err("Kopieren", "Copying"))?;
    let _: Vec<_> = session
        .uid_store(set, "+FLAGS.SILENT (\\Deleted)")
        .await
        .map_err(step_err("Verschieben", "Moving"))?
        .try_collect()
        .await
        .map_err(step_err("Verschieben", "Moving"))?;
    // UID EXPUNGE removes only these messages; plain EXPUNGE also anything else marked deleted.
    if uidplus {
        let _: Vec<_> = session
            .uid_expunge(set)
            .await
            .map_err(step_err("Verschieben", "Moving"))?
            .try_collect()
            .await
            .map_err(step_err("Verschieben", "Moving"))?;
    } else {
        let _: Vec<_> = session
            .expunge()
            .await
            .map_err(step_err("Verschieben", "Moving"))?
            .try_collect()
            .await
            .map_err(step_err("Verschieben", "Moving"))?;
    }
    Ok(())
}

/// The full raw message from the server (source view, attachments, .eml export).
pub async fn fetch_raw(session: &mut ImapSession, message_id: &str) -> Result<Vec<u8>, String> {
    let (folder, validity, uid) = split_message_id(message_id).ok_or_else(|| tr("Unbekannte Nachrichten-ID", "Unknown message ID"))?;
    let mailbox = session.examine(folder).await.map_err(step_err("Ordner öffnen", "Opening folder"))?;
    if mailbox.uid_validity.unwrap_or(0) != validity {
        return Err(tr(
            "Der Ordner wurde auf dem Server neu nummeriert. Bitte synchronisieren (F5) und erneut versuchen.",
            "The folder was renumbered on the server. Please sync (F5) and try again.",
        ));
    }
    let fetches: Vec<_> = session
        .uid_fetch(uid.to_string(), "(UID BODY.PEEK[])")
        .await
        .map_err(step_err("Nachricht laden", "Loading message"))?
        .try_collect()
        .await
        .map_err(step_err("Nachricht laden", "Loading message"))?;
    fetches
        .iter()
        .find(|f| f.uid == Some(uid))
        .and_then(|f| f.body())
        .map(<[u8]>::to_vec)
        .ok_or_else(|| {
            tr(
                "Die Nachricht ist auf dem Server nicht mehr da (verschoben oder gelöscht). Bitte synchronisieren (F5).",
                "The message is no longer on the server (moved or deleted). Please sync (F5).",
            )
        })
}

/// Decoded bytes of attachment number `index` (as numbered by `parse::parse_message`).
pub fn attachment_bytes(raw: &[u8], index: usize) -> Result<Vec<u8>, String> {
    let msg = mail_parser::MessageParser::new().parse(raw).ok_or_else(|| tr("Nachricht nicht lesbar", "Message not readable"))?;
    let part = msg.attachments().nth(index).ok_or_else(|| tr("Anhang nicht gefunden", "Attachment not found"))?;
    Ok(part.decoded().into_owned())
}

/// Stores a message in a folder (copy of sent mail, drafts).
pub async fn append(session: &mut ImapSession, folder: &str, flags: &str, raw: &[u8]) -> Result<(), String> {
    session
        .append(folder, Some(flags), None, raw)
        .await
        .map_err(|e| {
            let shown = folders::decode_utf7(folder);
            if is_en() {
                format!("Saving to \"{shown}\": {e}")
            } else {
                format!("Ablegen in „{shown}“: {e}")
            }
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn plans_gmail_style_label_changes() {
        // Mark read / starred: flags only.
        let c = plan_change("INBOX", &v(&[]), &v(&["UNREAD"]));
        assert_eq!(c.add_flags, vec!["\\Seen"]);
        assert_eq!(c.move_to, None);
        let c = plan_change("INBOX", &v(&["STARRED", "UNREAD"]), &v(&[]));
        assert_eq!(c.add_flags, vec!["\\Flagged"]);
        assert_eq!(c.remove_flags, vec!["\\Seen"]);

        // Archive and undo.
        assert_eq!(plan_change("INBOX", &v(&[]), &v(&["INBOX"])).move_to, Some(Target::Role(Role::Archive)));
        assert_eq!(plan_change("FOLDER:Archiv", &v(&["INBOX"]), &v(&[])).move_to, Some(Target::Inbox));

        // Trash and back; spam.
        assert_eq!(plan_change("INBOX", &v(&["TRASH"]), &v(&["INBOX"])).move_to, Some(Target::Role(Role::Trash)));
        assert_eq!(plan_change("TRASH", &v(&[]), &v(&["TRASH"])).move_to, Some(Target::Inbox));
        assert_eq!(plan_change("INBOX", &v(&["SPAM"]), &v(&["INBOX"])).move_to, Some(Target::Spam));

        // Category moves (Gmail tabs) keep IMAP mail where it is, unless it wasn't in the inbox.
        let tab = plan_change("INBOX", &v(&["INBOX", "CATEGORY_SOCIAL"]), &v(&["CATEGORY_PERSONAL"]));
        assert_eq!(tab, Change::default());
        assert_eq!(plan_change("TRASH", &v(&["INBOX", "CATEGORY_PERSONAL"]), &v(&[])).move_to, Some(Target::Inbox));

        // Custom folders.
        assert_eq!(
            plan_change("INBOX", &v(&["FOLDER:Projekte"]), &v(&["INBOX"])).move_to,
            Some(Target::Folder("Projekte".into()))
        );

        // Own sent copies and drafts never move.
        assert_eq!(plan_change("SENT", &v(&["TRASH"]), &v(&["INBOX"])).move_to, None);
        assert_eq!(plan_change("SENT", &v(&[]), &v(&["UNREAD"])).add_flags, vec!["\\Seen"]);
    }
}
