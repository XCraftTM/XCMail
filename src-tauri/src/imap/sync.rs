//! Keeps the local copy of a plain mail account in step with its IMAP server, folder by folder:
//! new messages by UID, flag changes (CONDSTORE when available), and deletions. Messages land
//! in the same tables as Gmail messages (see `folders::label_for_folder`).

use super::connect::{self, ImapSession};
use super::folders::{self, ServerFolder};
use super::parse::parse_message;
use super::step_err;
use crate::db::Database;
use crate::models::{Account, FolderRoles, ImapAccountConfig, ImapFolderState, MailMessage};
use async_imap::types::{Fetch, Flag, NameAttribute};
use futures::TryStreamExt;
use std::collections::HashSet;
use std::sync::Arc;

/// Newest messages loaded when a folder is synced for the first time.
const INITIAL_INBOX: usize = 150;
const INITIAL_OTHER: usize = 50;
/// Folders beyond the standard ones that are synced (largest mailboxes have hundreds).
const MAX_EXTRA_FOLDERS: usize = 60;
/// UIDs per FETCH command (keeps single responses reasonably small).
const FETCH_BATCH: usize = 25;
const FULL_FETCH: &str = "(UID FLAGS INTERNALDATE BODY.PEEK[])";

#[derive(Debug, Default)]
pub struct SyncReport {
    /// New unread messages in the inbox (not counted on a folder's first sync).
    pub new_inbox: Vec<MailMessage>,
    /// Folders that failed while others synced (message per folder).
    pub folder_errors: Vec<String>,
}

/// Runs blocking database work off the async workers (like `db_call` in lib.rs).
async fn db<T, F>(db: &Arc<Database>, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce(&Database) -> Result<T, String> + Send + 'static,
{
    let db = db.clone();
    tokio::task::spawn_blocking(move || f(&db))
        .await
        .map_err(step_err("Datenbank-Task fehlgeschlagen", "Database task failed"))?
}

/// Connects, syncs all role folders of the account and logs out.
pub async fn sync_account(database: &Arc<Database>, account: &Account, password: &str) -> Result<SyncReport, String> {
    let account_id = account.id.clone();
    let mut config = db(database, move |d| d.get_imap_config(&account_id))
        .await?
        .ok_or_else(|| {
            crate::i18n::tr(
                "Für dieses Konto fehlen die Server-Einstellungen.",
                "The server settings for this account are missing.",
            )
        })?;
    let mut session = connect::open(&config.imap, &config.username, password).await?;
    let result = sync_with_session(&mut session, database, &account.id, &mut config).await;
    let _ = session.logout().await;
    result
}

pub async fn sync_with_session(
    session: &mut ImapSession,
    database: &Arc<Database>,
    account_id: &str,
    config: &mut ImapAccountConfig,
) -> Result<SyncReport, String> {
    // The folder list (one LIST command) tells which folders exist now.
    let (list, delimiter) = list_folders(session).await?;
    let mut config_changed = false;
    if config.folders == FolderRoles::default() {
        config.folders = folders::detect_roles(&list, delimiter.as_deref());
        config_changed = true;
    }
    if config.delimiter != delimiter {
        config.delimiter = delimiter.clone();
        config_changed = true;
    }
    if config_changed {
        let to_save = config.clone();
        db(database, move |d| d.upsert_imap_config(&to_save)).await?;
    }

    let condstore = session
        .capabilities()
        .await
        .map(|c| c.has_str("CONDSTORE"))
        .unwrap_or(false);

    let roles = config.folders.clone();
    let mut targets: Vec<String> = vec!["INBOX".to_string()];
    for name in [&roles.sent, &roles.drafts, &roles.archive, &roles.spam, &roles.trash].into_iter().flatten() {
        if !targets.iter().any(|t| t.eq_ignore_ascii_case(name)) {
            targets.push(name.clone());
        }
    }
    // The user's own folders, after the standard ones.
    let mut extra: Vec<String> = list
        .iter()
        .filter(|f| f.is_selectable() && !folders::is_virtual(f))
        .map(|f| f.name.clone())
        .filter(|n| !targets.iter().any(|t| t.eq_ignore_ascii_case(n)))
        .collect();
    extra.sort();
    targets.extend(extra.into_iter().take(MAX_EXTRA_FOLDERS));

    // Folders deleted or renamed on the server: drop their local copies.
    let account = account_id.to_string();
    let known = db(database, move |d| d.imap_folder_names(&account)).await?;
    for gone in known.into_iter().filter(|k| !list.iter().any(|f| &f.name == k)) {
        let account = account_id.to_string();
        db(database, move |d| d.delete_imap_folder(&account, &gone)).await?;
    }

    let mut report = SyncReport::default();
    for folder in targets {
        let label = folders::label_for_folder(&folder, &roles);
        match sync_folder(session, database, account_id, &folder, &label, condstore).await {
            Ok(mut new) => report.new_inbox.append(&mut new),
            // Without the inbox the account is not usable: report that as the account's error.
            Err(e) if folder == "INBOX" => return Err(e),
            Err(e) => report.folder_errors.push(format!("{folder}: {e}")),
        }
    }
    Ok(report)
}

/// The server's folder list and its hierarchy delimiter.
pub async fn list_folders(session: &mut ImapSession) -> Result<(Vec<ServerFolder>, Option<String>), String> {
    let names: Vec<_> = session
        .list(Some(""), Some("*"))
        .await
        .map_err(step_err("Ordnerliste", "Folder list"))?
        .try_collect()
        .await
        .map_err(step_err("Ordnerliste", "Folder list"))?;
    let delimiter = names.iter().find_map(|n| n.delimiter().map(str::to_string));
    let list = names
        .iter()
        .map(|n| ServerFolder {
            name: n.name().to_string(),
            attributes: n.attributes().iter().map(attribute_name).collect(),
        })
        .collect();
    Ok((list, delimiter))
}

fn attribute_name(attr: &NameAttribute<'_>) -> String {
    match attr {
        NameAttribute::NoInferiors => "\\Noinferiors".into(),
        NameAttribute::NoSelect => "\\Noselect".into(),
        NameAttribute::Marked => "\\Marked".into(),
        NameAttribute::Unmarked => "\\Unmarked".into(),
        NameAttribute::All => "\\All".into(),
        NameAttribute::Archive => "\\Archive".into(),
        NameAttribute::Drafts => "\\Drafts".into(),
        NameAttribute::Flagged => "\\Flagged".into(),
        NameAttribute::Junk => "\\Junk".into(),
        NameAttribute::Sent => "\\Sent".into(),
        NameAttribute::Trash => "\\Trash".into(),
        NameAttribute::Extension(e) => e.to_string(),
        _ => String::new(),
    }
}

fn flag_names(fetch: &Fetch) -> Vec<String> {
    fetch
        .flags()
        .map(|f| match f {
            Flag::Seen => "\\Seen".to_string(),
            Flag::Answered => "\\Answered".to_string(),
            Flag::Flagged => "\\Flagged".to_string(),
            Flag::Deleted => "\\Deleted".to_string(),
            Flag::Draft => "\\Draft".to_string(),
            Flag::Recent => "\\Recent".to_string(),
            Flag::MayCreate => "\\*".to_string(),
            Flag::Custom(c) => c.to_string(),
        })
        .collect()
}

/// Syncs one folder; returns new unread messages when it is the inbox.
async fn sync_folder(
    session: &mut ImapSession,
    database: &Arc<Database>,
    account_id: &str,
    folder: &str,
    label: &str,
    condstore: bool,
) -> Result<Vec<MailMessage>, String> {
    let mailbox = if condstore {
        session.select_condstore(folder).await
    } else {
        session.select(folder).await
    }
    .map_err(step_err("Ordner öffnen", "Opening folder"))?;
    let validity = mailbox.uid_validity.unwrap_or(0);
    let server_modseq = mailbox.highest_modseq.unwrap_or(0);

    let (acc, f) = (account_id.to_string(), folder.to_string());
    let saved = db(database, move |d| d.get_imap_folder_state(&acc, &f)).await?;
    let (acc, f) = (account_id.to_string(), folder.to_string());
    let local = db(database, move |d| d.imap_message_ids_in_folder(&acc, &f)).await?;

    let first_sync = saved.as_ref().is_none_or(|s| s.uid_validity != validity);
    let mut new_inbox = Vec::new();
    let mut last_uid = saved.as_ref().map_or(0, |s| s.last_uid);

    if first_sync {
        // New folder, or the server renumbered it (UIDVALIDITY changed): local copies of this
        // folder are stale; load the newest messages again.
        let stale: Vec<String> = local.iter().map(|(id, _, _)| id.clone()).collect();
        if !stale.is_empty() {
            let acc = account_id.to_string();
            db(database, move |d| d.delete_messages(&acc, &stale)).await?;
        }
        let mut uids: Vec<u32> = if mailbox.exists == 0 {
            Vec::new()
        } else {
            session
                .uid_search("ALL")
                .await
                .map_err(step_err("Suche", "Search"))?
                .into_iter()
                .collect()
        };
        uids.sort_unstable();
        let keep = if folder.eq_ignore_ascii_case("INBOX") { INITIAL_INBOX } else { INITIAL_OTHER };
        let start = uids.len().saturating_sub(keep);
        let newest = uids[start..].to_vec();
        fetch_and_store(session, database, account_id, folder, validity, label, &newest).await?;
        last_uid = uids.last().copied().unwrap_or(0).max(mailbox.uid_next.unwrap_or(1).saturating_sub(1));
    } else {
        // 1. New messages: UIDs above the last one stored.
        let new_uids: Vec<u32> = if mailbox.uid_next.is_some_and(|next| next <= last_uid + 1) {
            Vec::new()
        } else {
            let mut found: Vec<u32> = session
                .uid_search(format!("UID {}:*", last_uid + 1))
                .await
                .map_err(step_err("Suche", "Search"))?
                .into_iter()
                // "n:*" also matches the highest UID when nothing is above n.
                .filter(|uid| *uid > last_uid)
                .collect();
            found.sort_unstable();
            found
        };
        let stored = fetch_and_store(session, database, account_id, folder, validity, label, &new_uids).await?;
        if folder.eq_ignore_ascii_case("INBOX") {
            new_inbox.extend(stored.into_iter().filter(|m| m.is_unread));
        }
        if let Some(max) = new_uids.last() {
            last_uid = last_uid.max(*max);
        }

        // 2. Flag changes (read/unread, starred) of messages stored before this run.
        if !local.is_empty() {
            let min = local.iter().map(|(_, _, uid)| *uid).min().unwrap_or(1);
            let max = local.iter().map(|(_, _, uid)| *uid).max().unwrap_or(1);
            let saved_modseq = saved.as_ref().map_or(0, |s| s.highest_modseq);
            let query = if condstore && saved_modseq > 0 && server_modseq > 0 {
                if server_modseq == saved_modseq {
                    None // nothing changed in this folder
                } else {
                    Some(format!("(UID FLAGS) (CHANGEDSINCE {saved_modseq})"))
                }
            } else {
                Some("(UID FLAGS)".to_string())
            };
            if let Some(query) = query {
                let fetches: Vec<Fetch> = session
                    .uid_fetch(format!("{min}:{max}"), query)
                    .await
                    .map_err(step_err("Flags", "Flags"))?
                    .try_collect()
                    .await
                    .map_err(step_err("Flags", "Flags"))?;
                let known: HashSet<u32> = local.iter().map(|(_, _, uid)| *uid).collect();
                let updates: Vec<(String, Vec<String>)> = fetches
                    .iter()
                    .filter_map(|f| f.uid.filter(|uid| known.contains(uid)).map(|uid| (uid, f)))
                    .map(|(uid, f)| {
                        (folders::message_id(folder, validity, uid), folders::labels_for(label, &flag_names(f)))
                    })
                    .collect();
                let acc = account_id.to_string();
                db(database, move |d| {
                    for (id, labels) in &updates {
                        d.update_message_labels(&acc, id, labels)?;
                    }
                    Ok(())
                })
                .await?;
            }

            // 3. Deletions: stored messages the server no longer has.
            let on_server: HashSet<u32> = session
                .uid_search(format!("UID {min}:{max}"))
                .await
                .map_err(step_err("Abgleich", "Reconciling"))?
                .into_iter()
                .collect();
            let gone: Vec<String> = local
                .iter()
                .filter(|(_, _, uid)| !on_server.contains(uid))
                .map(|(id, _, _)| id.clone())
                .collect();
            if !gone.is_empty() {
                let acc = account_id.to_string();
                db(database, move |d| d.delete_messages(&acc, &gone)).await?;
            }
        }
    }

    let state = ImapFolderState {
        name: folder.to_string(),
        uid_validity: validity,
        last_uid,
        highest_modseq: server_modseq,
    };
    let acc = account_id.to_string();
    db(database, move |d| d.set_imap_folder_state(&acc, &state)).await?;
    Ok(new_inbox)
}

/// Loads up to `count` messages of `folder` that are older than the ones stored locally
/// (infinite scroll). Returns how many were stored; 0 means the folder has nothing older, or
/// it was never synced / renumbered (the next regular sync takes care of that).
pub async fn load_older(
    session: &mut ImapSession,
    database: &Arc<Database>,
    account_id: &str,
    folder: &str,
    label: &str,
    count: usize,
) -> Result<usize, String> {
    let mailbox = session.select(folder).await.map_err(step_err("Ordner öffnen", "Opening folder"))?;
    let validity = mailbox.uid_validity.unwrap_or(0);
    let (acc, f) = (account_id.to_string(), folder.to_string());
    let Some(saved) = db(database, move |d| d.get_imap_folder_state(&acc, &f)).await? else {
        return Ok(0);
    };
    if saved.uid_validity != validity || mailbox.exists == 0 {
        return Ok(0);
    }
    let (acc, f) = (account_id.to_string(), folder.to_string());
    let local = db(database, move |d| d.imap_message_ids_in_folder(&acc, &f)).await?;
    let lowest = local
        .iter()
        .filter(|(_, v, _)| *v == validity)
        .map(|(_, _, uid)| *uid)
        .min()
        .unwrap_or(saved.last_uid.saturating_add(1));
    if lowest <= 1 {
        return Ok(0);
    }
    let mut older: Vec<u32> = session
        .uid_search(format!("UID 1:{}", lowest - 1))
        .await
        .map_err(step_err("Suche", "Search"))?
        .into_iter()
        .filter(|uid| *uid < lowest)
        .collect();
    older.sort_unstable();
    let batch = older[older.len().saturating_sub(count)..].to_vec();
    let stored = fetch_and_store(session, database, account_id, folder, validity, label, &batch).await?;
    Ok(stored.len())
}

/// Fetches full messages by UID in batches, parses and stores them; returns what was stored.
async fn fetch_and_store(
    session: &mut ImapSession,
    database: &Arc<Database>,
    account_id: &str,
    folder: &str,
    validity: u32,
    label: &str,
    uids: &[u32],
) -> Result<Vec<MailMessage>, String> {
    let mut stored = Vec::new();
    for chunk in uids.chunks(FETCH_BATCH) {
        let set = chunk.iter().map(u32::to_string).collect::<Vec<_>>().join(",");
        let fetches: Vec<Fetch> = session
            .uid_fetch(&set, FULL_FETCH)
            .await
            .map_err(step_err("Nachrichten laden", "Loading messages"))?
            .try_collect()
            .await
            .map_err(step_err("Nachrichten laden", "Loading messages"))?;
        let mut batch = Vec::new();
        for f in &fetches {
            let (Some(uid), Some(body)) = (f.uid, f.body()) else { continue };
            let id = folders::message_id(folder, validity, uid);
            let labels = folders::labels_for(label, &flag_names(f));
            let arrived = f.internal_date().map(|d| d.timestamp_millis());
            batch.push(parse_message(account_id, &id, body, labels, arrived));
        }
        let to_store = batch.clone();
        db(database, move |d| d.upsert_messages(&to_store)).await?;
        stored.extend(batch);
    }
    Ok(stored)
}
