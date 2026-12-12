use crate::models::*;
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::path::PathBuf;
use std::sync::Mutex;

/// Schema version stored in `PRAGMA user_version`; see `migrate`.
const SCHEMA_VERSION: i64 = 2;

/// Which messages belong to the "Primary" folder: in the inbox and either not sorted into
/// Promotions / Social / Updates, or listed by Gmail's `category:primary` search (see
/// `gmail_primary`: Gmail shows e.g. security alerts in Primary although their label is
/// CATEGORY_UPDATES). Shared by `list_threads` and `get_folder_counts`, so the unread badge
/// always matches the list.
const PRIMARY_FILTER_SQL: &str = "INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id AND ml.label_id = 'INBOX'
     AND (EXISTS (SELECT 1 FROM gmail_primary gp WHERE gp.account_id = m.account_id AND gp.message_id = m.id)
          OR NOT EXISTS (SELECT 1 FROM message_labels mlc WHERE mlc.account_id = m.account_id AND mlc.message_id = m.id AND mlc.label_id IN ('CATEGORY_PROMOTIONS','CATEGORY_SOCIAL','CATEGORY_UPDATES')))";

/// Gmail's category tabs (Werbung, Soziale Netzwerke, …) show only conversations that are
/// still in the inbox (archived or trashed mail keeps its CATEGORY_* label but leaves the
/// tab), and not the ones Gmail shows in Primary instead.
const IN_INBOX_SQL: &str = "AND EXISTS (SELECT 1 FROM message_labels mi WHERE mi.account_id = m.account_id AND mi.message_id = m.id AND mi.label_id = 'INBOX')
     AND NOT EXISTS (SELECT 1 FROM gmail_primary gp WHERE gp.account_id = m.account_id AND gp.message_id = m.id)";

/// Starred, Important and "Alle E-Mails" leave out mail in the trash and in spam.
const NOT_TRASH_SPAM_SQL: &str = "AND NOT EXISTS (SELECT 1 FROM message_labels ml2 WHERE ml2.account_id = m.account_id AND ml2.message_id = m.id AND ml2.label_id IN ('TRASH','SPAM'))";

const LABEL_JOIN_SQL: &str = "INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id AND ml.label_id = :label";

fn is_category_tab(folder: &str) -> bool {
    matches!(folder, "CATEGORY_PROMOTIONS" | "CATEGORY_SOCIAL" | "CATEGORY_UPDATES" | "CATEGORY_FORUMS")
}

/// Extra condition a folder view puts on its label (same in list and counts).
fn folder_extra_sql(folder: &str) -> &'static str {
    if is_category_tab(folder) {
        IN_INBOX_SQL
    } else if matches!(folder, "STARRED" | "IMPORTANT") {
        NOT_TRASH_SPAM_SQL
    } else {
        ""
    }
}

/// Join, extra condition and `:label` value that select the messages of a folder view
/// (shared by the list and `oldest_date_in_folder`).
fn folder_view_sql(folder: &str) -> (&'static str, &'static str, Option<&str>) {
    match folder {
        "ALL_INBOXES" | "INBOX" => (
            "INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id AND ml.label_id = 'INBOX'",
            "",
            None,
        ),
        "PRIMARY" => (PRIMARY_FILTER_SQL, "", None),
        "ALL" => ("", NOT_TRASH_SPAM_SQL, None),
        other => (LABEL_JOIN_SQL, folder_extra_sql(other), Some(other)),
    }
}

pub struct Database {
    /// Connection for all writes (and the few reads that must happen inside a write).
    conn: Mutex<Connection>,
    /// Separate read-only connection. In WAL mode readers don't wait for the writer, so the
    /// UI's list/count queries keep working while a sync holds a large write transaction.
    read: Mutex<Connection>,
}

impl Database {
    pub fn open(path: &PathBuf) -> Result<Self, String> {
        let conn = Connection::open(path).map_err(|e| e.to_string())?;
        conn.busy_timeout(std::time::Duration::from_secs(10))
            .map_err(|e| e.to_string())?;
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;
            PRAGMA synchronous = NORMAL;

            CREATE TABLE IF NOT EXISTS accounts (
                id TEXT PRIMARY KEY,
                email TEXT NOT NULL,
                display_name TEXT NOT NULL,
                avatar_url TEXT,
                granted_scopes TEXT NOT NULL,
                is_default INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS sync_states (
                account_id TEXT NOT NULL,
                service TEXT NOT NULL,
                cursor TEXT NOT NULL,
                updated_at_unix INTEGER NOT NULL,
                PRIMARY KEY (account_id, service),
                FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS messages (
                account_id TEXT NOT NULL,
                id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                from_raw TEXT NOT NULL,
                from_name TEXT NOT NULL,
                from_email TEXT NOT NULL,
                to_raw TEXT NOT NULL,
                cc_raw TEXT NOT NULL,
                subject TEXT NOT NULL,
                snippet TEXT NOT NULL,
                body_text TEXT NOT NULL,
                body_html TEXT NOT NULL,
                date_unix_ms INTEGER NOT NULL,
                is_unread INTEGER NOT NULL DEFAULT 0,
                is_starred INTEGER NOT NULL DEFAULT 0,
                has_attachments INTEGER NOT NULL DEFAULT 0,
                label_ids_json TEXT NOT NULL,
                message_id_header TEXT,
                PRIMARY KEY (account_id, id),
                FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS ix_messages_thread ON messages(account_id, thread_id, date_unix_ms DESC);
            CREATE INDEX IF NOT EXISTS ix_messages_date ON messages(date_unix_ms DESC);

            CREATE TABLE IF NOT EXISTS message_labels (
                account_id TEXT NOT NULL,
                message_id TEXT NOT NULL,
                label_id TEXT NOT NULL,
                PRIMARY KEY (account_id, message_id, label_id),
                FOREIGN KEY (account_id, message_id) REFERENCES messages(account_id, id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS ix_msg_labels ON message_labels(account_id, label_id, message_id);

            -- Google messages Gmail's category:primary search lists (see PRIMARY_FILTER_SQL).
            -- Kept apart from message_labels, which every label update rewrites. No schema
            -- version: older versions just ignore the table.
            CREATE TABLE IF NOT EXISTS gmail_primary (
                account_id TEXT NOT NULL,
                message_id TEXT NOT NULL,
                PRIMARY KEY (account_id, message_id),
                FOREIGN KEY (account_id, message_id) REFERENCES messages(account_id, id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS attachments (
                account_id TEXT NOT NULL,
                message_id TEXT NOT NULL,
                id TEXT NOT NULL,
                file_name TEXT NOT NULL,
                mime_type TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                content_id TEXT,
                is_inline INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (account_id, message_id, id),
                FOREIGN KEY (account_id, message_id) REFERENCES messages(account_id, id) ON DELETE CASCADE
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
                account_id UNINDEXED,
                message_id UNINDEXED,
                subject,
                from_raw,
                to_raw,
                body_text
            );

            CREATE TABLE IF NOT EXISTS calendars (
                account_id TEXT NOT NULL,
                id TEXT NOT NULL,
                summary TEXT NOT NULL,
                color_hex TEXT NOT NULL,
                is_primary INTEGER NOT NULL DEFAULT 0,
                is_visible INTEGER NOT NULL DEFAULT 1,
                PRIMARY KEY (account_id, id),
                FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS calendar_events (
                account_id TEXT NOT NULL,
                id TEXT NOT NULL,
                calendar_id TEXT NOT NULL,
                title TEXT NOT NULL,
                description TEXT NOT NULL,
                location TEXT NOT NULL,
                start_unix_ms INTEGER NOT NULL,
                end_unix_ms INTEGER NOT NULL,
                is_all_day INTEGER NOT NULL DEFAULT 0,
                attendees_json TEXT NOT NULL,
                recurrence_rule TEXT,
                status TEXT NOT NULL,
                PRIMARY KEY (account_id, id),
                FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS ix_cal_range ON calendar_events(account_id, start_unix_ms, end_unix_ms);

            CREATE TABLE IF NOT EXISTS contacts (
                account_id TEXT NOT NULL,
                resource_name TEXT NOT NULL,
                id TEXT NOT NULL,
                display_name TEXT NOT NULL,
                primary_email TEXT NOT NULL,
                emails_json TEXT NOT NULL,
                phones_json TEXT NOT NULL,
                organization TEXT NOT NULL,
                notes TEXT NOT NULL,
                etag TEXT NOT NULL,
                PRIMARY KEY (account_id, resource_name),
                FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS contacts_fts USING fts5(
                account_id UNINDEXED,
                resource_name UNINDEXED,
                display_name,
                primary_email,
                organization
            );
            ",
        )
        .map_err(|e| e.to_string())?;

        migrate(&conn)?;
        run_repairs(&conn)?;

        let read = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(|e| e.to_string())?;
        read.busy_timeout(std::time::Duration::from_secs(10))
            .map_err(|e| e.to_string())?;

        Ok(Self {
            conn: Mutex::new(conn),
            read: Mutex::new(read),
        })
    }

    fn reader(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.read.lock().map_err(|e| e.to_string())
    }

    // ---- Accounts ----
    pub fn list_accounts(&self) -> Result<Vec<Account>, String> {
        let conn = self.reader()?;
        let mut stmt = conn
            .prepare(
                "SELECT a.id, a.email, a.display_name, a.avatar_url, a.granted_scopes, a.is_default, a.kind,
                        (SELECT COUNT(DISTINCT m.thread_id)
                         FROM messages m
                         INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id AND ml.label_id = 'INBOX'
                         WHERE m.account_id = a.id AND m.is_unread = 1) AS unread_count
                 FROM accounts a
                 ORDER BY a.is_default DESC, a.email ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map([], |r| {
                Ok(Account {
                    id: r.get(0)?,
                    email: r.get(1)?,
                    display_name: r.get(2)?,
                    avatar_url: r.get(3)?,
                    granted_scopes: r.get(4)?,
                    is_default: r.get::<_, i64>(5)? != 0,
                    kind: AccountKind::from_db(&r.get::<_, String>(6)?),
                    unread_count: r.get(7)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    /// The account's type without the unread counting of `list_accounts`.
    pub fn account_kind(&self, account_id: &str) -> Result<Option<AccountKind>, String> {
        let conn = self.reader()?;
        conn.query_row("SELECT kind FROM accounts WHERE id = ?1", params![account_id], |r| {
            r.get::<_, String>(0)
        })
        .optional()
        .map(|k| k.map(|k| AccountKind::from_db(&k)))
        .map_err(|e| e.to_string())
    }

    pub fn get_account(&self, account_id: &str) -> Result<Option<Account>, String> {
        let conn = self.reader()?;
        conn.query_row(
            "SELECT id, email, display_name, avatar_url, granted_scopes, is_default, kind
             FROM accounts WHERE id = ?1",
            params![account_id],
            |r| {
                Ok(Account {
                    id: r.get(0)?,
                    email: r.get(1)?,
                    display_name: r.get(2)?,
                    avatar_url: r.get(3)?,
                    granted_scopes: r.get(4)?,
                    is_default: r.get::<_, i64>(5)? != 0,
                    kind: AccountKind::from_db(&r.get::<_, String>(6)?),
                    unread_count: 0,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn upsert_account(&self, account: &Account) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        if account.is_default {
            tx.execute("UPDATE accounts SET is_default = 0 WHERE id <> ?1", params![account.id])
                .map_err(|e| e.to_string())?;
        }
        tx.execute(
            "INSERT INTO accounts (id, email, display_name, avatar_url, granted_scopes, is_default, kind)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT(id) DO UPDATE SET
                email = excluded.email,
                display_name = excluded.display_name,
                avatar_url = excluded.avatar_url,
                granted_scopes = excluded.granted_scopes,
                is_default = excluded.is_default,
                kind = excluded.kind",
            params![
                account.id,
                account.email,
                account.display_name,
                account.avatar_url,
                account.granted_scopes,
                if account.is_default { 1 } else { 0 },
                account.kind.as_db()
            ],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_account(&self, account_id: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        // Messages and contacts go by ON DELETE CASCADE; their FTS rows by the
        // AFTER DELETE triggers (see `migrate`).
        tx.execute("DELETE FROM accounts WHERE id = ?1", params![account_id])
            .map_err(|e| e.to_string())?;
        let has_default: bool = tx
            .query_row("SELECT EXISTS(SELECT 1 FROM accounts WHERE is_default = 1)", [], |r| {
                Ok(r.get::<_, i64>(0)? != 0)
            })
            .map_err(|e| e.to_string())?;
        if !has_default {
            tx.execute(
                "UPDATE accounts SET is_default = 1
                 WHERE id = (SELECT id FROM accounts ORDER BY email ASC LIMIT 1)",
                [],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- IMAP accounts ----

    pub fn upsert_imap_config(&self, config: &ImapAccountConfig) -> Result<(), String> {
        let json = serde_json::to_string(config).map_err(|e| e.to_string())?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO imap_accounts (account_id, config_json) VALUES (?1, ?2)
             ON CONFLICT(account_id) DO UPDATE SET config_json = excluded.config_json",
            params![config.account_id, json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_imap_config(&self, account_id: &str) -> Result<Option<ImapAccountConfig>, String> {
        let conn = self.reader()?;
        let json: Option<String> = conn
            .query_row(
                "SELECT config_json FROM imap_accounts WHERE account_id = ?1",
                params![account_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        json.map(|j| serde_json::from_str(&j).map_err(|e| e.to_string())).transpose()
    }

    pub fn get_imap_folder_state(&self, account_id: &str, folder: &str) -> Result<Option<ImapFolderState>, String> {
        let conn = self.reader()?;
        conn.query_row(
            "SELECT name, uid_validity, last_uid, highest_modseq FROM imap_folders
             WHERE account_id = ?1 AND name = ?2",
            params![account_id, folder],
            |r| {
                Ok(ImapFolderState {
                    name: r.get(0)?,
                    uid_validity: r.get::<_, i64>(1)? as u32,
                    last_uid: r.get::<_, i64>(2)? as u32,
                    highest_modseq: r.get::<_, i64>(3)? as u64,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    /// Names of all folders synced for the account.
    pub fn imap_folder_names(&self, account_id: &str) -> Result<Vec<String>, String> {
        let conn = self.reader()?;
        let mut stmt = conn
            .prepare("SELECT name FROM imap_folders WHERE account_id = ?1 ORDER BY name")
            .map_err(|e| e.to_string())?;
        let names = stmt
            .query_map(params![account_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string());
        names
    }

    /// A folder that no longer exists on the server: forget its sync state and messages.
    pub fn delete_imap_folder(&self, account_id: &str, folder: &str) -> Result<(), String> {
        let ids: Vec<String> = self
            .imap_message_ids_in_folder(account_id, folder)?
            .into_iter()
            .map(|(id, _, _)| id)
            .collect();
        self.delete_messages(account_id, &ids)?;
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "DELETE FROM imap_folders WHERE account_id = ?1 AND name = ?2",
            params![account_id, folder],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_imap_folder_state(&self, account_id: &str, state: &ImapFolderState) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO imap_folders (account_id, name, uid_validity, last_uid, highest_modseq)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(account_id, name) DO UPDATE SET
                uid_validity = excluded.uid_validity,
                last_uid = excluded.last_uid,
                highest_modseq = excluded.highest_modseq",
            params![
                account_id,
                state.name,
                state.uid_validity as i64,
                state.last_uid as i64,
                state.highest_modseq as i64
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- Sync state ----
    pub fn get_sync_cursor(&self, account_id: &str, service: &str) -> Result<Option<String>, String> {
        let conn = self.reader()?;
        conn.query_row(
            "SELECT cursor FROM sync_states WHERE account_id = ?1 AND service = ?2",
            params![account_id, service],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn set_sync_cursor(&self, account_id: &str, service: &str, cursor: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO sync_states (account_id, service, cursor, updated_at_unix)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(account_id, service) DO UPDATE SET
                cursor = excluded.cursor,
                updated_at_unix = excluded.updated_at_unix",
            params![account_id, service, cursor, chrono::Utc::now().timestamp()],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- Mail ----
    pub fn upsert_messages(&self, messages: &[MailMessage]) -> Result<(), String> {
        if messages.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;

        for msg in messages {
            let labels_json = serde_json::to_string(&msg.label_ids).unwrap_or_else(|_| "[]".into());
            let old_fts_rowid: Option<i64> = tx
                .prepare_cached("SELECT fts_rowid FROM messages WHERE account_id = ?1 AND id = ?2")
                .and_then(|mut st| st.query_row(params![msg.account_id, msg.id], |r| r.get(0)).optional())
                .map_err(|e| e.to_string())?
                .flatten();
            tx.prepare_cached(
                "INSERT INTO messages (
                    account_id, id, thread_id, from_raw, from_name, from_email, to_raw, cc_raw,
                    subject, snippet, body_text, body_html, date_unix_ms, is_unread, is_starred,
                    has_attachments, label_ids_json, message_id_header
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
                ON CONFLICT(account_id, id) DO UPDATE SET
                    thread_id = excluded.thread_id,
                    from_raw = excluded.from_raw,
                    from_name = excluded.from_name,
                    from_email = excluded.from_email,
                    to_raw = excluded.to_raw,
                    cc_raw = excluded.cc_raw,
                    subject = excluded.subject,
                    snippet = excluded.snippet,
                    body_text = excluded.body_text,
                    body_html = excluded.body_html,
                    date_unix_ms = excluded.date_unix_ms,
                    is_unread = excluded.is_unread,
                    is_starred = excluded.is_starred,
                    has_attachments = excluded.has_attachments,
                    label_ids_json = excluded.label_ids_json,
                    message_id_header = excluded.message_id_header",
            )
            .and_then(|mut st| st.execute(params![
                    msg.account_id,
                    msg.id,
                    msg.thread_id,
                    msg.from_raw,
                    msg.from_name,
                    msg.from_email,
                    msg.to_raw,
                    msg.cc_raw,
                    msg.subject,
                    msg.snippet,
                    msg.body_text,
                    msg.body_html,
                    msg.date_unix_ms,
                    if msg.is_unread { 1 } else { 0 },
                    if msg.is_starred { 1 } else { 0 },
                    if msg.has_attachments { 1 } else { 0 },
                    labels_json,
                    msg.message_id_header
                ]))
            .map_err(|e| e.to_string())?;

            tx.prepare_cached("DELETE FROM message_labels WHERE account_id = ?1 AND message_id = ?2")
                .and_then(|mut st| st.execute(params![msg.account_id, msg.id]))
                .map_err(|e| e.to_string())?;

            for label in &msg.label_ids {
                tx.prepare_cached(
                    "INSERT OR IGNORE INTO message_labels (account_id, message_id, label_id) VALUES (?1, ?2, ?3)",
                )
                .and_then(|mut st| st.execute(params![msg.account_id, msg.id, label]))
                .map_err(|e| e.to_string())?;
            }

            tx.prepare_cached("DELETE FROM attachments WHERE account_id = ?1 AND message_id = ?2")
                .and_then(|mut st| st.execute(params![msg.account_id, msg.id]))
                .map_err(|e| e.to_string())?;

            for att in &msg.attachments {
                tx.prepare_cached(
                    "INSERT OR REPLACE INTO attachments (account_id, message_id, id, file_name, mime_type, size_bytes, content_id, is_inline)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                )
                .and_then(|mut st| st.execute(params![
                        msg.account_id,
                        msg.id,
                        att.id,
                        att.file_name,
                        att.mime_type,
                        att.size_bytes,
                        att.content_id,
                        if att.is_inline { 1 } else { 0 }
                    ]))
                .map_err(|e| e.to_string())?;
            }

            // The FTS row is found by its rowid (stored in messages.fts_rowid), not by the
            // UNINDEXED account_id/message_id columns, which would scan the whole index.
            if let Some(rowid) = old_fts_rowid {
                tx.prepare_cached("DELETE FROM messages_fts WHERE rowid = ?1")
                    .and_then(|mut st| st.execute(params![rowid]))
                    .map_err(|e| e.to_string())?;
            }
            tx.prepare_cached(
                "INSERT INTO messages_fts (rowid, account_id, message_id, subject, from_raw, to_raw, body_text)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            )
            .and_then(|mut st| {
                st.execute(params![
                    old_fts_rowid,
                    msg.account_id,
                    msg.id,
                    msg.subject,
                    msg.from_raw,
                    msg.to_raw,
                    msg.body_text
                ])
            })
            .map_err(|e| e.to_string())?;
            if old_fts_rowid.is_none() {
                let rowid = tx.last_insert_rowid();
                tx.prepare_cached("UPDATE messages SET fts_rowid = ?1 WHERE account_id = ?2 AND id = ?3")
                    .and_then(|mut st| st.execute(params![rowid, msg.account_id, msg.id]))
                    .map_err(|e| e.to_string())?;
            }
        }

        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_message(&self, account_id: &str, message_id: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        // The FTS row is removed by the messages_fts_ad trigger.
        conn.execute(
            "DELETE FROM messages WHERE account_id = ?1 AND id = ?2",
            params![account_id, message_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Deletes several messages in one transaction (labels, attachments and FTS rows follow by
    /// cascade and trigger).
    pub fn delete_messages(&self, account_id: &str, message_ids: &[String]) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("DELETE FROM messages WHERE account_id = ?1 AND id = ?2")
                .map_err(|e| e.to_string())?;
            for id in message_ids {
                stmt.execute(params![account_id, id]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// Date of the oldest locally stored message in one account's folder view (same filter as
    /// `list_threads`); None when the folder holds nothing locally.
    pub fn oldest_date_in_folder(&self, account_id: &str, folder: &str) -> Result<Option<i64>, String> {
        let (join_label, where_extra, label_param) = folder_view_sql(folder);
        let conn = self.reader()?;
        let sql = format!("SELECT MIN(m.date_unix_ms) FROM messages m {join_label} WHERE m.account_id = :acc {where_extra}");
        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut named: Vec<(&str, &dyn rusqlite::ToSql)> = vec![(":acc", &account_id)];
        if let Some(l) = label_param.as_ref() {
            named.push((":label", l));
        }
        stmt.query_row(named.as_slice(), |r| r.get::<_, Option<i64>>(0)).map_err(|e| e.to_string())
    }

    /// Records which inbox messages Gmail shows in Primary. `listed` are the ids of the newest
    /// `category:primary` results; with `complete` they are all of them. Stored messages from
    /// the oldest listed one on (all with `complete`) are in Primary exactly when listed;
    /// older ones keep what an earlier refresh found.
    pub fn set_gmail_primary(&self, account_id: &str, listed: &[String], complete: bool) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let mut from_ms = i64::MIN;
        if !complete {
            let mut stmt = tx
                .prepare_cached("SELECT date_unix_ms FROM messages WHERE account_id = ?1 AND id = ?2")
                .map_err(|e| e.to_string())?;
            let mut oldest = None::<i64>;
            for id in listed {
                if let Some(ms) = stmt.query_row(params![account_id, id], |r| r.get::<_, i64>(0)).optional().map_err(|e| e.to_string())? {
                    oldest = Some(oldest.map_or(ms, |o| o.min(ms)));
                }
            }
            // None of the listed messages is stored: nothing to compare yet.
            let Some(o) = oldest else { return Ok(()) };
            from_ms = o;
        }
        tx.execute(
            "DELETE FROM gmail_primary WHERE account_id = ?1 AND message_id IN
             (SELECT id FROM messages WHERE account_id = ?1 AND date_unix_ms >= ?2)",
            params![account_id, from_ms],
        )
        .map_err(|e| e.to_string())?;
        {
            let mut insert = tx
                .prepare_cached(
                    "INSERT OR IGNORE INTO gmail_primary (account_id, message_id)
                     SELECT account_id, id FROM messages WHERE account_id = ?1 AND id = ?2",
                )
                .map_err(|e| e.to_string())?;
            for id in listed {
                insert.execute(params![account_id, id]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// Marks stored messages as shown in Gmail's Primary tab (older mail loaded for it).
    pub fn mark_gmail_primary(&self, account_id: &str, ids: &[String]) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut insert = tx
                .prepare_cached(
                    "INSERT OR IGNORE INTO gmail_primary (account_id, message_id)
                     SELECT account_id, id FROM messages WHERE account_id = ?1 AND id = ?2",
                )
                .map_err(|e| e.to_string())?;
            for id in ids {
                insert.execute(params![account_id, id]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// The ids among `ids` that are already stored for the account.
    pub fn known_message_ids(&self, account_id: &str, ids: &[String]) -> Result<std::collections::HashSet<String>, String> {
        let conn = self.reader()?;
        let mut stmt = conn
            .prepare_cached("SELECT 1 FROM messages WHERE account_id = ?1 AND id = ?2")
            .map_err(|e| e.to_string())?;
        let mut known = std::collections::HashSet::new();
        for id in ids {
            if stmt.exists(params![account_id, id]).map_err(|e| e.to_string())? {
                known.insert(id.clone());
            }
        }
        Ok(known)
    }

    /// Locally stored messages of one IMAP folder as (id, uid_validity, uid). Message ids are
    /// `<folder>/<uidvalidity>/<uid>` (see `imap::folders::message_id`).
    pub fn imap_message_ids_in_folder(&self, account_id: &str, folder: &str) -> Result<Vec<(String, u32, u32)>, String> {
        // Range query uses the primary-key index `(account_id, id)` directly (`'0'` is `'/' + 1`).
        let lower = format!("{folder}/");
        let upper = format!("{folder}0");
        let conn = self.reader()?;
        let mut stmt = conn
            .prepare("SELECT id FROM messages WHERE account_id = ?1 AND id >= ?2 AND id < ?3")
            .map_err(|e| e.to_string())?;
        let ids = stmt
            .query_map(params![account_id, lower, upper], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|e| e.to_string())?;
        // The prefix range also matches subfolders ("Projekte" vs "Projekte/2026/…"): keep exact ones.
        Ok(ids
            .into_iter()
            .filter_map(|id| {
                let (f, validity, uid) = crate::imap::folders::split_message_id(&id)?;
                (f == folder).then(|| (id.clone(), validity, uid))
            })
            .collect())
    }

    /// Whether any message of the conversation carries `label` locally.
    pub fn thread_has_label(&self, account_id: &str, thread_id: &str, label: &str) -> Result<bool, String> {
        let conn = self.reader()?;
        conn.query_row(
            "SELECT 1 FROM messages m
             INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id
             WHERE m.account_id = ?1 AND m.thread_id = ?2 AND ml.label_id = ?3
             LIMIT 1",
            params![account_id, thread_id, label],
            |_| Ok(()),
        )
        .optional()
        .map(|r| r.is_some())
        .map_err(|e| e.to_string())
    }

    /// All labels any message of the conversation carries locally (for undoing a move).
    pub fn thread_labels(&self, account_id: &str, thread_id: &str) -> Result<Vec<String>, String> {
        let conn = self.reader()?;
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT ml.label_id FROM messages m
                 INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id
                 WHERE m.account_id = ?1 AND m.thread_id = ?2",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_id, thread_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())
    }

    pub fn message_exists(&self, account_id: &str, message_id: &str) -> Result<bool, String> {
        let conn = self.reader()?;
        conn.query_row(
            "SELECT 1 FROM messages WHERE account_id = ?1 AND id = ?2",
            params![account_id, message_id],
            |_| Ok(()),
        )
        .optional()
        .map(|r| r.is_some())
        .map_err(|e| e.to_string())
    }

    /// Adds/removes labels on the local copy of the given messages (or of every message in
    /// `thread_id` when `message_id` is None), mirroring a successful Gmail modify call so
    /// the UI is correct right away without refetching from Gmail.
    pub fn apply_label_delta(
        &self,
        account_id: &str,
        thread_id: Option<&str>,
        message_id: Option<&str>,
        add: &[String],
        remove: &[String],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let rows: Vec<(String, String)> = {
            let (sql, key) = match (message_id, thread_id) {
                (Some(mid), _) => ("SELECT id, label_ids_json FROM messages WHERE account_id = ?1 AND id = ?2", mid),
                (None, Some(tid)) => (
                    "SELECT id, label_ids_json FROM messages WHERE account_id = ?1 AND thread_id = ?2",
                    tid,
                ),
                (None, None) => return Ok(()),
            };
            let mut stmt = tx.prepare(sql).map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map(params![account_id, key], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in mapped {
                out.push(row.map_err(|e| e.to_string())?);
            }
            out
        };
        let drops_primary = add.iter().any(|l| is_category_tab(l))
            || remove.iter().any(|l| l == "INBOX" || l == "CATEGORY_PERSONAL");
        let adds_primary = add.iter().any(|l| l == "CATEGORY_PERSONAL")
            && !add.iter().any(|l| is_category_tab(l));
        for (id, labels_json) in rows {
            let mut labels: Vec<String> = serde_json::from_str(&labels_json).unwrap_or_default();
            labels.retain(|l| !remove.contains(l));
            for l in add {
                if !labels.contains(l) {
                    labels.push(l.clone());
                }
            }
            write_labels(&tx, account_id, &id, &labels)?;
            if drops_primary {
                tx.prepare_cached("DELETE FROM gmail_primary WHERE account_id = ?1 AND message_id = ?2")
                    .and_then(|mut st| st.execute(params![account_id, id]))
                    .map_err(|e| e.to_string())?;
            } else if adds_primary {
                tx.prepare_cached("INSERT OR IGNORE INTO gmail_primary (account_id, message_id) VALUES (?1, ?2)")
                    .and_then(|mut st| st.execute(params![account_id, id]))
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Local messages with `label` newer than `after_ms` that aren't in `keep_ids`.
    /// Used after expired history so callers can verify via Gmail whether they were archived
    /// (label removed) or deleted on the server instead of blindly deleting local messages.
    pub fn stale_ids_in_label_window(
        &self,
        account_id: &str,
        label: &str,
        after_ms: i64,
        keep_ids: &std::collections::HashSet<String>,
    ) -> Result<Vec<String>, String> {
        let conn = self.reader()?;
        let mut stmt = conn
            .prepare(
                "SELECT m.id FROM messages m
                 INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id AND ml.label_id = ?2
                 WHERE m.account_id = ?1 AND m.date_unix_ms > ?3",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_id, label, after_ms], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            let id = row.map_err(|e| e.to_string())?;
            if !keep_ids.contains(&id) {
                out.push(id);
            }
        }
        Ok(out)
    }

    /// After a full mail resync that re-listed the newest messages of `label`, removes local
    /// messages with that label that are newer than `after_ms` (the oldest re-listed message)
    /// but were not fetched again: they were deleted (or lost the label) on the server while
    /// incremental history was unavailable. Older mail was not re-checked and is kept.
    /// Returns how many messages were removed.
    pub fn prune_label_window(
        &self,
        account_id: &str,
        label: &str,
        after_ms: i64,
        keep_ids: &std::collections::HashSet<String>,
    ) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let local_ids: Vec<String> = {
            let mut stmt = tx
                .prepare(
                    "SELECT m.id FROM messages m
                     INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id AND ml.label_id = ?2
                     WHERE m.account_id = ?1 AND m.date_unix_ms > ?3",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![account_id, label, after_ms], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
            out
        };
        let mut removed = 0;
        for id in local_ids.iter().filter(|id| !keep_ids.contains(*id)) {
            // Attachments and labels go by ON DELETE CASCADE, the FTS row by its trigger.
            removed += tx
                .execute(
                    "DELETE FROM messages WHERE account_id = ?1 AND id = ?2",
                    params![account_id, id],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn update_message_labels(
        &self,
        account_id: &str,
        message_id: &str,
        label_ids: &[String],
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        write_labels(&tx, account_id, message_id, label_ids)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_message_labels_batch(
        &self,
        account_id: &str,
        updates: &[(String, Vec<String>)],
    ) -> Result<(), String> {
        if updates.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for (message_id, label_ids) in updates {
            write_labels(&tx, account_id, message_id, label_ids)?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_folder_counts(&self, account_id: Option<&str>) -> Result<FolderCounts, String> {
        let conn = self.reader()?;

        let count_for = |label: &str, acc: Option<&str>, unread_only: bool| -> Result<i64, String> {
            let unread_clause = if unread_only { "AND m.is_unread = 1" } else { "" };
            let extra = folder_extra_sql(label);
            if let Some(a) = acc {
                let sql = format!(
                    "SELECT COUNT(DISTINCT m.thread_id)
                     FROM messages m
                     INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id AND ml.label_id = ?1
                     WHERE m.account_id = ?2 {unread_clause} {extra}"
                );
                conn.query_row(&sql, params![label, a], |r| r.get(0))
                    .map_err(|e| e.to_string())
            } else {
                let sql = format!(
                    "SELECT COUNT(DISTINCT m.account_id || ':' || m.thread_id)
                     FROM messages m
                     INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id AND ml.label_id = ?1
                     WHERE 1=1 {unread_clause} {extra}"
                );
                conn.query_row(&sql, params![label], |r| r.get(0))
                    .map_err(|e| e.to_string())
            }
        };

        // Unread threads with the exact filter `list_threads(.., "PRIMARY", ..)` uses.
        let primary: i64 = match account_id {
            Some(a) => conn.query_row(
                &format!(
                    "SELECT COUNT(DISTINCT m.thread_id) FROM messages m {PRIMARY_FILTER_SQL}
                     WHERE m.account_id = ?1 AND m.is_unread = 1"
                ),
                params![a],
                |r| r.get(0),
            ),
            None => conn.query_row(
                &format!(
                    "SELECT COUNT(DISTINCT m.account_id || ':' || m.thread_id) FROM messages m {PRIMARY_FILTER_SQL}
                     WHERE m.is_unread = 1"
                ),
                [],
                |r| r.get(0),
            ),
        }
        .map_err(|e| e.to_string())?;

        // Unread per IMAP folder label (FOLDER:<name>) of this account.
        let mut folders = std::collections::HashMap::new();
        if let Some(a) = account_id {
            let mut stmt = conn
                .prepare(
                    "SELECT ml.label_id, COUNT(DISTINCT m.thread_id)
                     FROM messages m
                     INNER JOIN message_labels ml ON ml.account_id = m.account_id AND ml.message_id = m.id
                     WHERE m.account_id = ?1 AND m.is_unread = 1 AND ml.label_id LIKE 'FOLDER:%'
                     GROUP BY ml.label_id",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![a], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (label, n) = row.map_err(|e| e.to_string())?;
                folders.insert(label, n);
            }
        }

        Ok(FolderCounts {
            all_inboxes: count_for("INBOX", None, true)?,
            inbox: match account_id {
                Some(a) => count_for("INBOX", Some(a), true)?,
                None => 0,
            },
            folders,
            primary,
            promotions: count_for("CATEGORY_PROMOTIONS", account_id, true)?,
            social: count_for("CATEGORY_SOCIAL", account_id, true)?,
            updates: count_for("CATEGORY_UPDATES", account_id, true)?,
            starred: count_for("STARRED", account_id, false)?,
            important: count_for("IMPORTANT", account_id, true)?,
            drafts: count_for("DRAFT", account_id, false)?,
        })
    }

    pub fn list_threads(
        &self,
        account_id: Option<&str>,
        folder: &str,
        search_query: Option<&str>,
        limit: i64,
    ) -> Result<Vec<MailThreadSummary>, String> {
        let conn = self.reader()?;
        let is_unified = folder == "ALL_INBOXES" || account_id.is_none();

        let (join_label, where_extra, label_param) = folder_view_sql(folder);

        let fts_query = search_query
            .map(build_fts_query)
            .filter(|q| !q.is_empty());
        let join_fts = if fts_query.is_some() {
            "INNER JOIN messages_fts fts ON fts.account_id = m.account_id AND fts.message_id = m.id AND messages_fts MATCH :fts"
        } else {
            ""
        };

        let acc_clause = if !is_unified && account_id.is_some() {
            "AND m.account_id = :acc"
        } else {
            ""
        };

        let sql = format!(
            "WITH filtered AS (
                SELECT m.thread_id, m.account_id, m.id, m.from_name, m.from_email, m.subject,
                       m.snippet, m.date_unix_ms, m.is_unread, m.is_starred, m.has_attachments,
                       a.email AS account_email
                FROM messages m
                INNER JOIN accounts a ON a.id = m.account_id
                {join_label}
                {join_fts}
                WHERE 1=1
                {acc_clause}
                {where_extra}
            ),
            ranked AS (
                SELECT
                    thread_id,
                    account_id,
                    account_email,
                    id AS latest_message_id,
                    from_name,
                    from_email,
                    subject,
                    snippet,
                    date_unix_ms,
                    MAX(is_unread) OVER (PARTITION BY account_id, thread_id) AS thread_unread,
                    MAX(is_starred) OVER (PARTITION BY account_id, thread_id) AS thread_starred,
                    MAX(has_attachments) OVER (PARTITION BY account_id, thread_id) AS thread_has_attachments,
                    COUNT(*) OVER (PARTITION BY account_id, thread_id) AS message_count,
                    ROW_NUMBER() OVER (PARTITION BY account_id, thread_id ORDER BY date_unix_ms DESC) AS rn
                FROM filtered
            )
            SELECT thread_id, account_id, account_email, latest_message_id, from_name, from_email,
                   subject, snippet, date_unix_ms, thread_unread, thread_starred, thread_has_attachments, message_count
            FROM ranked
            WHERE rn = 1
            ORDER BY date_unix_ms DESC
            LIMIT :limit"
        );

        let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
        let mut named: Vec<(&str, &dyn rusqlite::ToSql)> = vec![(":limit", &limit)];
        let acc_owned: String;
        if !is_unified {
            if let Some(a) = account_id {
                acc_owned = a.to_string();
                named.push((":acc", &acc_owned));
            }
        }
        let label_owned: String;
        if let Some(l) = label_param {
            label_owned = l.to_string();
            named.push((":label", &label_owned));
        }
        let fts_owned: String;
        if let Some(f) = fts_query {
            fts_owned = f;
            named.push((":fts", &fts_owned));
        }

        let rows = stmt
            .query_map(named.as_slice(), |r| {
                Ok(MailThreadSummary {
                    thread_id: r.get(0)?,
                    account_id: r.get(1)?,
                    account_email: r.get(2)?,
                    latest_message_id: r.get(3)?,
                    from_name: r.get(4)?,
                    from_email: r.get(5)?,
                    subject: r.get(6)?,
                    snippet: r.get(7)?,
                    latest_date_unix_ms: r.get(8)?,
                    is_unread: r.get::<_, i64>(9)? != 0,
                    is_starred: r.get::<_, i64>(10)? != 0,
                    has_attachments: r.get::<_, i64>(11)? != 0,
                    message_count: r.get(12)?,
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(|e| e.to_string())?);
        }
        Ok(list)
    }

    pub fn get_thread_messages(&self, account_id: &str, thread_id: &str) -> Result<Vec<MailMessage>, String> {
        let conn = self.reader()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, thread_id, account_id, from_raw, from_name, from_email, to_raw, cc_raw,
                        subject, snippet, body_text, body_html, date_unix_ms, is_unread, is_starred,
                        has_attachments, label_ids_json, message_id_header
                 FROM messages
                 WHERE account_id = ?1 AND thread_id = ?2
                 ORDER BY date_unix_ms ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![account_id, thread_id], |r| {
                let labels_json: String = r.get(16)?;
                let label_ids: Vec<String> = serde_json::from_str(&labels_json).unwrap_or_default();
                Ok(MailMessage {
                    id: r.get(0)?,
                    thread_id: r.get(1)?,
                    account_id: r.get(2)?,
                    from_raw: r.get(3)?,
                    from_name: r.get(4)?,
                    from_email: r.get(5)?,
                    to_raw: r.get(6)?,
                    cc_raw: r.get(7)?,
                    subject: r.get(8)?,
                    snippet: r.get(9)?,
                    body_text: r.get(10)?,
                    body_html: r.get(11)?,
                    date_unix_ms: r.get(12)?,
                    is_unread: r.get::<_, i64>(13)? != 0,
                    is_starred: r.get::<_, i64>(14)? != 0,
                    has_attachments: r.get::<_, i64>(15)? != 0,
                    label_ids,
                    message_id_header: r.get(17)?,
                    attachments: vec![],
                })
            })
            .map_err(|e| e.to_string())?;

        let mut list = Vec::new();
        for row in rows {
            list.push(row.map_err(|e| e.to_string())?);
        }
        if !list.is_empty() {
            let mut astmt = conn
                .prepare(
                    "SELECT a.message_id, a.id, a.file_name, a.mime_type, a.size_bytes, a.content_id, a.is_inline
                     FROM attachments a
                     INNER JOIN messages m ON m.account_id = a.account_id AND m.id = a.message_id
                     WHERE a.account_id = ?1 AND m.thread_id = ?2",
                )
                .map_err(|e| e.to_string())?;
            let arows = astmt
                .query_map(params![account_id, thread_id], |ar| {
                    let message_id: String = ar.get(0)?;
                    Ok((
                        message_id.clone(),
                        MailAttachment {
                            id: ar.get(1)?,
                            message_id,
                            account_id: account_id.to_string(),
                            file_name: ar.get(2)?,
                            mime_type: ar.get(3)?,
                            size_bytes: ar.get(4)?,
                            content_id: ar.get(5)?,
                            is_inline: ar.get::<_, i64>(6).unwrap_or(0) != 0,
                        },
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut by_msg: std::collections::HashMap<String, Vec<MailAttachment>> = std::collections::HashMap::new();
            for a in arows {
                let (mid, att) = a.map_err(|e| e.to_string())?;
                by_msg.entry(mid).or_default().push(att);
            }
            for msg in &mut list {
                if let Some(atts) = by_msg.remove(&msg.id) {
                    msg.attachments = atts;
                }
            }
        }
        Ok(list)
    }

    pub fn get_message(&self, account_id: &str, message_id: &str) -> Result<Option<MailMessage>, String> {
        let conn = self.reader()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, thread_id, account_id, from_raw, from_name, from_email, to_raw, cc_raw,
                        subject, snippet, body_text, body_html, date_unix_ms, is_unread, is_starred,
                        has_attachments, label_ids_json, message_id_header
                 FROM messages
                 WHERE account_id = ?1 AND id = ?2",
            )
            .map_err(|e| e.to_string())?;

        let mut msg = match stmt
            .query_row(params![account_id, message_id], |r| {
                let labels_json: String = r.get(16)?;
                let label_ids: Vec<String> = serde_json::from_str(&labels_json).unwrap_or_default();
                Ok(MailMessage {
                    id: r.get(0)?,
                    thread_id: r.get(1)?,
                    account_id: r.get(2)?,
                    from_raw: r.get(3)?,
                    from_name: r.get(4)?,
                    from_email: r.get(5)?,
                    to_raw: r.get(6)?,
                    cc_raw: r.get(7)?,
                    subject: r.get(8)?,
                    snippet: r.get(9)?,
                    body_text: r.get(10)?,
                    body_html: r.get(11)?,
                    date_unix_ms: r.get(12)?,
                    is_unread: r.get::<_, i64>(13)? != 0,
                    is_starred: r.get::<_, i64>(14)? != 0,
                    has_attachments: r.get::<_, i64>(15)? != 0,
                    label_ids,
                    message_id_header: r.get(17)?,
                    attachments: vec![],
                })
            })
            .optional()
            .map_err(|e| e.to_string())?
        {
            Some(m) => m,
            None => return Ok(None),
        };

        let mut astmt = conn
            .prepare("SELECT id, file_name, mime_type, size_bytes, content_id, is_inline FROM attachments WHERE account_id = ?1 AND message_id = ?2")
            .map_err(|e| e.to_string())?;
        let arows = astmt
            .query_map(params![account_id, message_id], |ar| {
                Ok(MailAttachment {
                    id: ar.get(0)?,
                    message_id: message_id.to_string(),
                    account_id: account_id.to_string(),
                    file_name: ar.get(1)?,
                    mime_type: ar.get(2)?,
                    size_bytes: ar.get(3)?,
                    content_id: ar.get(4)?,
                    is_inline: ar.get::<_, i64>(5).unwrap_or(0) != 0,
                })
            })
            .map_err(|e| e.to_string())?;
        for a in arows {
            msg.attachments.push(a.map_err(|e| e.to_string())?);
        }
        Ok(Some(msg))
    }

    // ---- Calendar ----
    pub fn upsert_calendars(&self, calendars: &[CalendarInfo]) -> Result<(), String> {
        if calendars.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for c in calendars {
            tx.execute(
                "INSERT INTO calendars (account_id, id, summary, color_hex, is_primary, is_visible)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(account_id, id) DO UPDATE SET
                    summary = excluded.summary,
                    color_hex = excluded.color_hex,
                    is_primary = excluded.is_primary",
                params![
                    c.account_id,
                    c.id,
                    c.summary,
                    c.color_hex,
                    if c.is_primary { 1 } else { 0 },
                    if c.is_visible { 1 } else { 0 }
                ],
            )
            .map_err(|e| e.to_string())?;
            if c.is_primary && c.id != "primary" {
                // Normalize any legacy/fallback events saved with literal "primary" to the real ID.
                tx.execute(
                    "UPDATE calendar_events SET calendar_id = ?2 WHERE account_id = ?1 AND calendar_id = 'primary'",
                    params![c.account_id, c.id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// Removes calendars (and their cached events) that are no longer in Google's calendar list.
    pub fn prune_calendars_except(
        &self,
        account_id: &str,
        keep_ids: &std::collections::HashSet<String>,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let existing: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT id FROM calendars WHERE account_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![account_id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            out
        };
        for id in existing.into_iter().filter(|id| !keep_ids.contains(id)) {
            tx.execute(
                "DELETE FROM calendar_events WHERE account_id = ?1 AND calendar_id = ?2",
                params![account_id, id],
            )
            .map_err(|e| e.to_string())?;
            tx.execute(
                "DELETE FROM calendars WHERE account_id = ?1 AND id = ?2",
                params![account_id, id],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn primary_calendar_id(&self, account_id: &str) -> Result<Option<String>, String> {
        let conn = self.reader()?;
        conn.query_row(
            "SELECT id FROM calendars WHERE account_id = ?1 AND is_primary = 1 LIMIT 1",
            params![account_id],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_calendars(&self, account_id: Option<&str>) -> Result<Vec<CalendarInfo>, String> {
        let conn = self.reader()?;
        let mut list = Vec::new();
        if let Some(acc) = account_id {
            let mut stmt = conn
                .prepare(
                    "SELECT id, account_id, summary, color_hex, is_primary, is_visible
                     FROM calendars
                     WHERE account_id = ?1
                     ORDER BY is_primary DESC, LOWER(summary) ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map(params![acc], map_calendar).map_err(|e| e.to_string())?;
            for r in rows {
                list.push(r.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, account_id, summary, color_hex, is_primary, is_visible
                     FROM calendars
                     ORDER BY account_id ASC, is_primary DESC, LOWER(summary) ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map([], map_calendar).map_err(|e| e.to_string())?;
            for r in rows {
                list.push(r.map_err(|e| e.to_string())?);
            }
        }
        Ok(list)
    }

    pub fn set_calendar_visibility(&self, account_id: &str, calendar_id: &str, is_visible: bool) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|e| e.to_string())?;
        conn.execute(
            "UPDATE calendars SET is_visible = ?1 WHERE account_id = ?2 AND id = ?3",
            params![if is_visible { 1 } else { 0 }, account_id, calendar_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_events(&self, events: &[CalendarEvent]) -> Result<(), String> {
        if events.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for ev in events {
            let att_json = serde_json::to_string(&ev.attendees).unwrap_or_else(|_| "[]".into());
            tx.execute(
                "INSERT INTO calendar_events (
                    account_id, id, calendar_id, title, description, location,
                    start_unix_ms, end_unix_ms, is_all_day, attendees_json, recurrence_rule, status
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
                ON CONFLICT(account_id, id) DO UPDATE SET
                    calendar_id = excluded.calendar_id,
                    title = excluded.title,
                    description = excluded.description,
                    location = excluded.location,
                    start_unix_ms = excluded.start_unix_ms,
                    end_unix_ms = excluded.end_unix_ms,
                    is_all_day = excluded.is_all_day,
                    attendees_json = excluded.attendees_json,
                    recurrence_rule = excluded.recurrence_rule,
                    status = excluded.status",
                params![
                    ev.account_id,
                    ev.id,
                    ev.calendar_id,
                    ev.title,
                    ev.description,
                    ev.location,
                    ev.start_unix_ms,
                    ev.end_unix_ms,
                    if ev.is_all_day { 1 } else { 0 },
                    att_json,
                    ev.recurrence_rule,
                    ev.status
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    /// After a full fetch of one calendar's sync window, removes local events of that calendar
    /// inside the window that Google no longer returned (deleted or moved out of the window).
    /// Returns how many were removed.
    pub fn prune_calendar_window(
        &self,
        account_id: &str,
        calendar_id: &str,
        window_start_ms: i64,
        window_end_ms: i64,
        keep_ids: &std::collections::HashSet<String>,
    ) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let local_ids: Vec<String> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id FROM calendar_events
                     WHERE account_id = ?1 AND calendar_id = ?2
                       AND end_unix_ms > ?3 AND start_unix_ms < ?4",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![account_id, calendar_id, window_start_ms, window_end_ms], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
            out
        };
        let mut removed = 0;
        for id in local_ids.iter().filter(|id| !keep_ids.contains(*id)) {
            removed += tx
                .execute(
                    "DELETE FROM calendar_events WHERE account_id = ?1 AND calendar_id = ?2 AND id = ?3",
                    params![account_id, calendar_id, id],
                )
                .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(removed)
    }

    pub fn delete_events(&self, account_id: &str, ids: &[String]) -> Result<(), String> {
        if ids.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("DELETE FROM calendar_events WHERE account_id = ?1 AND id = ?2")
                .map_err(|e| e.to_string())?;
            for id in ids {
                stmt.execute(params![account_id, id]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn list_events(&self, account_id: Option<&str>, start_ms: i64, end_ms: i64) -> Result<Vec<CalendarEvent>, String> {
        let conn = self.reader()?;
        let mut list = Vec::new();
        if let Some(acc) = account_id {
            let mut stmt = conn
                .prepare(
                    "SELECT e.id, e.account_id, e.calendar_id, e.title, e.description, e.location,
                            e.start_unix_ms, e.end_unix_ms, e.is_all_day, e.attendees_json, e.recurrence_rule, e.status
                     FROM calendar_events e
                     LEFT JOIN calendars c ON c.account_id = e.account_id AND c.id = e.calendar_id
                     WHERE e.account_id = ?1
                       AND e.status <> 'cancelled'
                       AND e.end_unix_ms >= ?2
                       AND e.start_unix_ms <= ?3
                       AND COALESCE(c.is_visible, 1) = 1
                     ORDER BY e.start_unix_ms ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map(params![acc, start_ms, end_ms], map_event).map_err(|e| e.to_string())?;
            for row in rows {
                list.push(row.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT e.id, e.account_id, e.calendar_id, e.title, e.description, e.location,
                            e.start_unix_ms, e.end_unix_ms, e.is_all_day, e.attendees_json, e.recurrence_rule, e.status
                     FROM calendar_events e
                     LEFT JOIN calendars c ON c.account_id = e.account_id AND c.id = e.calendar_id
                     WHERE e.status <> 'cancelled'
                       AND e.end_unix_ms >= ?1
                       AND e.start_unix_ms <= ?2
                       AND COALESCE(c.is_visible, 1) = 1
                     ORDER BY e.start_unix_ms ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map(params![start_ms, end_ms], map_event).map_err(|e| e.to_string())?;
            for row in rows {
                list.push(row.map_err(|e| e.to_string())?);
            }
        }
        Ok(list)
    }

    // ---- Contacts ----
    pub fn upsert_contacts(&self, contacts: &[Contact]) -> Result<(), String> {
        if contacts.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        for c in contacts {
            let old_fts_rowid: Option<i64> = tx
                .prepare_cached("SELECT fts_rowid FROM contacts WHERE account_id = ?1 AND resource_name = ?2")
                .and_then(|mut st| st.query_row(params![c.account_id, c.resource_name], |r| r.get(0)).optional())
                .map_err(|e| e.to_string())?
                .flatten();
            let emails_json = serde_json::to_string(&c.emails).unwrap_or_else(|_| "[]".into());
            let phones_json = serde_json::to_string(&c.phones).unwrap_or_else(|_| "[]".into());
            tx.execute(
                "INSERT INTO contacts (account_id, resource_name, id, display_name, primary_email, emails_json, phones_json, organization, notes, etag)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(account_id, resource_name) DO UPDATE SET
                    display_name = excluded.display_name,
                    primary_email = excluded.primary_email,
                    emails_json = excluded.emails_json,
                    phones_json = excluded.phones_json,
                    organization = excluded.organization,
                    notes = excluded.notes,
                    etag = excluded.etag",
                params![
                    c.account_id,
                    c.resource_name,
                    c.id,
                    c.display_name,
                    c.primary_email,
                    emails_json,
                    phones_json,
                    c.organization,
                    c.notes,
                    c.etag
                ],
            )
            .map_err(|e| e.to_string())?;

            if let Some(rowid) = old_fts_rowid {
                tx.prepare_cached("DELETE FROM contacts_fts WHERE rowid = ?1")
                    .and_then(|mut st| st.execute(params![rowid]))
                    .map_err(|e| e.to_string())?;
            }
            tx.prepare_cached(
                "INSERT INTO contacts_fts (rowid, account_id, resource_name, display_name, primary_email, organization)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )
            .and_then(|mut st| {
                st.execute(params![
                    old_fts_rowid,
                    c.account_id,
                    c.resource_name,
                    c.display_name,
                    c.primary_email,
                    c.organization
                ])
            })
            .map_err(|e| e.to_string())?;
            if old_fts_rowid.is_none() {
                let rowid = tx.last_insert_rowid();
                tx.prepare_cached("UPDATE contacts SET fts_rowid = ?1 WHERE account_id = ?2 AND resource_name = ?3")
                    .and_then(|mut st| st.execute(params![rowid, c.account_id, c.resource_name]))
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_contacts(&self, account_id: &str, resource_names: &[String]) -> Result<(), String> {
        if resource_names.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("DELETE FROM contacts WHERE account_id = ?1 AND resource_name = ?2")
                .map_err(|e| e.to_string())?;
            for res in resource_names {
                // The FTS row is removed by the contacts_fts_ad trigger.
                stmt.execute(params![account_id, res]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    /// Removes local contacts absent from a full People API resync (e.g. after expired syncToken).
    pub fn prune_contacts_except(
        &self,
        account_id: &str,
        keep_resources: &std::collections::HashSet<String>,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().map_err(|e| e.to_string())?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        let existing: Vec<String> = {
            let mut stmt = tx
                .prepare("SELECT resource_name FROM contacts WHERE account_id = ?1")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![account_id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            out
        };
        {
            let mut del = tx
                .prepare("DELETE FROM contacts WHERE account_id = ?1 AND resource_name = ?2")
                .map_err(|e| e.to_string())?;
            for res in existing.into_iter().filter(|r| !keep_resources.contains(r)) {
                del.execute(params![account_id, res]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn search_contacts(&self, account_id: &str, query: Option<&str>, limit: i64) -> Result<Vec<Contact>, String> {
        let conn = self.reader()?;
        let fts = query.map(build_fts_query).filter(|q| !q.is_empty());

        let mut list = Vec::new();
        if let Some(q) = fts {
            let mut stmt = conn
                .prepare(
                    "SELECT c.id, c.account_id, c.resource_name, c.display_name, c.primary_email,
                            c.emails_json, c.phones_json, c.organization, c.notes, c.etag
                     FROM contacts c
                     INNER JOIN contacts_fts f ON f.account_id = c.account_id AND f.resource_name = c.resource_name AND contacts_fts MATCH ?1
                     WHERE c.account_id = ?2
                     ORDER BY LOWER(c.display_name) ASC
                     LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map(params![q, account_id, limit], map_contact).map_err(|e| e.to_string())?;
            for r in rows {
                list.push(r.map_err(|e| e.to_string())?);
            }
        } else {
            let mut stmt = conn
                .prepare(
                    "SELECT id, account_id, resource_name, display_name, primary_email,
                            emails_json, phones_json, organization, notes, etag
                     FROM contacts
                     WHERE account_id = ?1
                     ORDER BY LOWER(CASE WHEN display_name <> '' THEN display_name ELSE primary_email END) ASC
                     LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt.query_map(params![account_id, limit], map_contact).map_err(|e| e.to_string())?;
            for r in rows {
                list.push(r.map_err(|e| e.to_string())?);
            }
        }
        Ok(list)
    }
}

fn has_column(conn: &Connection, table: &str, column: &str) -> Result<bool, String> {
    let mut stmt = conn
        .prepare(&format!("PRAGMA table_info({table})"))
        .map_err(|e| e.to_string())?;
    let names = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| e.to_string())?;
    for n in names {
        if n.map_err(|e| e.to_string())? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Brings an existing database up to `SCHEMA_VERSION`, one step per version, each in its
/// own transaction. New databases run through the same steps (on empty tables).
fn migrate(conn: &Connection) -> Result<(), String> {
    let version: i64 = conn
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if version > SCHEMA_VERSION {
        return Err(if crate::i18n::is_en() {
            format!("The database is from a newer version of XCMail (schema {version}, expected {SCHEMA_VERSION}).")
        } else {
            format!("Die Datenbank stammt von einer neueren XCMail-Version (Schema {version}, erwartet {SCHEMA_VERSION}).")
        });
    }

    if version < 1 {
        // v1: attachment CID columns (formerly added by ALTERs whose errors were ignored) and
        // FTS rows addressed by rowid. Each message/contact stores the rowid of its FTS row in
        // fts_rowid, so updates and deletes no longer scan the whole FTS table. AFTER DELETE
        // triggers keep the index in sync on deletes, including ON DELETE CASCADE.
        // The FTS tables are rebuilt once from the stored rows.
        run_in_transaction(conn, 1, |conn| {
            if !has_column(conn, "attachments", "content_id")? {
                conn.execute("ALTER TABLE attachments ADD COLUMN content_id TEXT", [])
                    .map_err(|e| e.to_string())?;
            }
            if !has_column(conn, "attachments", "is_inline")? {
                conn.execute("ALTER TABLE attachments ADD COLUMN is_inline INTEGER NOT NULL DEFAULT 0", [])
                    .map_err(|e| e.to_string())?;
            }
            if !has_column(conn, "messages", "fts_rowid")? {
                conn.execute("ALTER TABLE messages ADD COLUMN fts_rowid INTEGER", [])
                    .map_err(|e| e.to_string())?;
            }
            if !has_column(conn, "contacts", "fts_rowid")? {
                conn.execute("ALTER TABLE contacts ADD COLUMN fts_rowid INTEGER", [])
                    .map_err(|e| e.to_string())?;
            }
            conn.execute_batch(
                "
                DROP TABLE IF EXISTS messages_fts;
                CREATE VIRTUAL TABLE messages_fts USING fts5(
                    account_id UNINDEXED,
                    message_id UNINDEXED,
                    subject,
                    from_raw,
                    to_raw,
                    body_text
                );
                UPDATE messages SET fts_rowid = rowid;
                INSERT INTO messages_fts (rowid, account_id, message_id, subject, from_raw, to_raw, body_text)
                    SELECT fts_rowid, account_id, id, subject, from_raw, to_raw, body_text FROM messages;
                DROP TRIGGER IF EXISTS messages_fts_ad;
                CREATE TRIGGER messages_fts_ad AFTER DELETE ON messages
                WHEN old.fts_rowid IS NOT NULL BEGIN
                    DELETE FROM messages_fts WHERE rowid = old.fts_rowid;
                END;

                DROP TABLE IF EXISTS contacts_fts;
                CREATE VIRTUAL TABLE contacts_fts USING fts5(
                    account_id UNINDEXED,
                    resource_name UNINDEXED,
                    display_name,
                    primary_email,
                    organization
                );
                UPDATE contacts SET fts_rowid = rowid;
                INSERT INTO contacts_fts (rowid, account_id, resource_name, display_name, primary_email, organization)
                    SELECT fts_rowid, account_id, resource_name, display_name, primary_email, organization FROM contacts;
                DROP TRIGGER IF EXISTS contacts_fts_ad;
                CREATE TRIGGER contacts_fts_ad AFTER DELETE ON contacts
                WHEN old.fts_rowid IS NOT NULL BEGIN
                    DELETE FROM contacts_fts WHERE rowid = old.fts_rowid;
                END;
                ",
            )
            .map_err(|e| e.to_string())
        })?;
    }

    if version < 2 {
        // v2: plain mail accounts (IMAP/SMTP) next to Google accounts. Existing accounts are
        // Google accounts. Connection settings live in imap_accounts (as JSON; the password is
        // not stored in the database), imap_folders keeps each folder's sync position.
        run_in_transaction(conn, 2, |conn| {
            if !has_column(conn, "accounts", "kind")? {
                conn.execute("ALTER TABLE accounts ADD COLUMN kind TEXT NOT NULL DEFAULT 'google'", [])
                    .map_err(|e| e.to_string())?;
            }
            conn.execute_batch(
                "
                CREATE TABLE IF NOT EXISTS imap_accounts (
                    account_id TEXT PRIMARY KEY,
                    config_json TEXT NOT NULL,
                    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
                );
                CREATE TABLE IF NOT EXISTS imap_folders (
                    account_id TEXT NOT NULL,
                    name TEXT NOT NULL,
                    uid_validity INTEGER NOT NULL,
                    last_uid INTEGER NOT NULL,
                    highest_modseq INTEGER NOT NULL DEFAULT 0,
                    PRIMARY KEY (account_id, name),
                    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
                );
                ",
            )
            .map_err(|e| e.to_string())
        })?;
    }
    Ok(())
}

/// One-time fixes of stored data. Unlike schema steps they don't raise `user_version`, so
/// older XCMail versions can still open the database. Each fix runs once and is recorded in
/// `repairs`, all or nothing.
fn run_repairs(conn: &Connection) -> Result<(), String> {
    conn.execute_batch("CREATE TABLE IF NOT EXISTS repairs (name TEXT PRIMARY KEY)")
        .map_err(|e| e.to_string())?;
    let done = |name: &str| -> Result<bool, String> {
        conn.query_row("SELECT 1 FROM repairs WHERE name = ?1", [name], |_| Ok(()))
            .optional()
            .map(|r| r.is_some())
            .map_err(|e| e.to_string())
    };
    const DOUBLE_DECODED: &str = "gmail_double_decoded_bodies";
    if !done(DOUBLE_DECODED)? {
        conn.execute_batch("BEGIN IMMEDIATE").map_err(|e| e.to_string())?;
        let res = repair_double_decoded_bodies(conn).and_then(|()| {
            conn.execute("INSERT INTO repairs (name) VALUES (?1)", [DOUBLE_DECODED])
                .map(|_| ())
                .map_err(|e| e.to_string())
        });
        match res {
            Ok(()) => conn.execute_batch("COMMIT").map_err(|e| e.to_string())?,
            Err(e) => {
                let _ = conn.execute_batch("ROLLBACK");
                return Err(e);
            }
        }
    }
    Ok(())
}

/// Google messages whose part declared ISO-8859-1/windows-1252 were stored with umlauts
/// as "Ã¼" up to 0.5.1 (see `gmail::decode_text_bytes`). Fixes body text and HTML, and the
/// search index for the body text.
fn repair_double_decoded_bodies(conn: &Connection) -> Result<(), String> {
    let rows: Vec<(String, String, String, String, Option<i64>)> = {
        let mut stmt = conn
            .prepare(
                "SELECT m.account_id, m.id, m.body_text, m.body_html, m.fts_rowid FROM messages m
                 JOIN accounts a ON a.id = m.account_id WHERE a.kind = 'google'",
            )
            .map_err(|e| e.to_string())?;
        let mapped = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)))
            .map_err(|e| e.to_string())?;
        mapped.collect::<Result<_, _>>().map_err(|e| e.to_string())?
    };
    for (account_id, id, body_text, body_html, fts_rowid) in rows {
        let text = crate::gmail::repair_double_decoded(&body_text);
        let html = crate::gmail::repair_double_decoded(&body_html);
        if text.is_none() && html.is_none() {
            continue;
        }
        let text = text.unwrap_or(body_text);
        let html = html.unwrap_or(body_html);
        conn.execute(
            "UPDATE messages SET body_text = ?1, body_html = ?2 WHERE account_id = ?3 AND id = ?4",
            rusqlite::params![text, html, account_id, id],
        )
        .map_err(|e| e.to_string())?;
        if let Some(rowid) = fts_rowid {
            conn.execute("UPDATE messages_fts SET body_text = ?1 WHERE rowid = ?2", rusqlite::params![text, rowid])
                .map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

/// Runs one migration step and sets `user_version` to `version`, all or nothing.
fn run_in_transaction(
    conn: &Connection,
    version: i64,
    step: impl FnOnce(&Connection) -> Result<(), String>,
) -> Result<(), String> {
    conn.execute_batch("BEGIN IMMEDIATE").map_err(|e| e.to_string())?;
    let res = step(conn).and_then(|()| {
        conn.execute_batch(&format!("PRAGMA user_version = {version}"))
            .map_err(|e| e.to_string())
    });
    match res {
        Ok(()) => conn.execute_batch("COMMIT").map_err(|e| e.to_string()),
        Err(e) => {
            let _ = conn.execute_batch("ROLLBACK");
            Err(if crate::i18n::is_en() {
                format!("Database migration to version {version} failed: {e}")
            } else {
                format!("Datenbank-Migration auf Version {version} fehlgeschlagen: {e}")
            })
        }
    }
}

fn map_calendar(r: &rusqlite::Row<'_>) -> rusqlite::Result<CalendarInfo> {
    Ok(CalendarInfo {
        id: r.get(0)?,
        account_id: r.get(1)?,
        summary: r.get(2)?,
        color_hex: r.get(3)?,
        is_primary: r.get::<_, i64>(4)? != 0,
        is_visible: r.get::<_, i64>(5)? != 0,
    })
}

/// Replaces a message's labels (JSON column, unread/starred flags and the label index table).
fn write_labels(conn: &Connection, account_id: &str, message_id: &str, label_ids: &[String]) -> Result<(), String> {
    let is_unread = label_ids.iter().any(|l| l == "UNREAD");
    let is_starred = label_ids.iter().any(|l| l == "STARRED");
    let labels_json = serde_json::to_string(label_ids).unwrap_or_else(|_| "[]".into());

    conn.execute(
        "UPDATE messages SET label_ids_json = ?1, is_unread = ?2, is_starred = ?3 WHERE account_id = ?4 AND id = ?5",
        params![
            labels_json,
            if is_unread { 1 } else { 0 },
            if is_starred { 1 } else { 0 },
            account_id,
            message_id
        ],
    )
    .map_err(|e| e.to_string())?;

    conn.execute(
        "DELETE FROM message_labels WHERE account_id = ?1 AND message_id = ?2",
        params![account_id, message_id],
    )
    .map_err(|e| e.to_string())?;

    for l in label_ids {
        conn.execute(
            "INSERT OR IGNORE INTO message_labels (account_id, message_id, label_id) VALUES (?1, ?2, ?3)",
            params![account_id, message_id, l],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn map_event(r: &rusqlite::Row<'_>) -> rusqlite::Result<CalendarEvent> {
    let att_json: String = r.get(9)?;
    Ok(CalendarEvent {
        id: r.get(0)?,
        account_id: r.get(1)?,
        calendar_id: r.get(2)?,
        title: r.get(3)?,
        description: r.get(4)?,
        location: r.get(5)?,
        start_unix_ms: r.get(6)?,
        end_unix_ms: r.get(7)?,
        is_all_day: r.get::<_, i64>(8)? != 0,
        attendees: serde_json::from_str(&att_json).unwrap_or_default(),
        recurrence_rule: r.get(10)?,
        status: r.get(11)?,
    })
}

fn map_contact(r: &rusqlite::Row<'_>) -> rusqlite::Result<Contact> {
    let emails_json: String = r.get(5)?;
    let phones_json: String = r.get(6)?;
    Ok(Contact {
        id: r.get(0)?,
        account_id: r.get(1)?,
        resource_name: r.get(2)?,
        display_name: r.get(3)?,
        primary_email: r.get(4)?,
        emails: serde_json::from_str(&emails_json).unwrap_or_default(),
        phones: serde_json::from_str(&phones_json).unwrap_or_default(),
        organization: r.get(7)?,
        notes: r.get(8)?,
        etag: r.get(9)?,
    })
}

pub fn build_fts_query(raw: &str) -> String {
    raw.split_whitespace()
        .map(|t| t.replace('"', "").trim().to_string())
        .filter(|t| !t.is_empty())
        .map(|t| format!("\"{}\"*", t))
        .collect::<Vec<_>>()
        .join(" AND ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_db_path() -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("xcmail_db_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        (dir.join("xcmail.db"), dir)
    }

    fn account(id: &str) -> Account {
        Account {
            id: id.into(),
            email: format!("{id}@gmail.com"),
            display_name: id.into(),
            avatar_url: None,
            granted_scopes: "".into(),
            is_default: false,
            unread_count: 0,
            kind: AccountKind::Google,
        }
    }

    fn msg(account_id: &str, id: &str, subject: &str, body: &str) -> MailMessage {
        MailMessage {
            id: id.into(),
            thread_id: format!("t_{id}"),
            account_id: account_id.into(),
            from_raw: "A <a@x.de>".into(),
            from_name: "A".into(),
            from_email: "a@x.de".into(),
            to_raw: "me@gmail.com".into(),
            cc_raw: "".into(),
            subject: subject.into(),
            snippet: "".into(),
            body_text: body.into(),
            body_html: "<p>gross</p>".into(),
            date_unix_ms: 1_700_000_000_000,
            is_unread: false,
            is_starred: false,
            has_attachments: false,
            label_ids: vec!["INBOX".into()],
            message_id_header: None,
            attachments: vec![],
        }
    }

    fn contact(account_id: &str, res: &str, name: &str) -> Contact {
        Contact {
            id: res.into(),
            account_id: account_id.into(),
            resource_name: res.into(),
            display_name: name.into(),
            primary_email: format!("{}@example.com", res.replace('/', "_")),
            emails: vec![],
            phones: vec![],
            organization: "".into(),
            notes: "".into(),
            etag: "e".into(),
        }
    }

    fn search(db: &Database, account_id: &str, q: &str) -> Vec<String> {
        db.list_threads(Some(account_id), "ALL", Some(q), 50)
            .unwrap()
            .into_iter()
            .map(|t| t.latest_message_id)
            .collect()
    }

    fn count(db: &Database, sql: &str) -> i64 {
        db.conn.lock().unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn gmail_primary_search_overrides_category_labels() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        let in_tab = |id: &str, cat: &str, ms: i64| {
            let mut m = msg("u1", id, id, "x");
            m.label_ids = vec!["INBOX".into(), cat.into()];
            m.date_unix_ms = ms;
            m
        };
        db.upsert_messages(&[
            in_tab("alert", "CATEGORY_UPDATES", 3_000),
            in_tab("views", "CATEGORY_UPDATES", 2_000),
            in_tab("old", "CATEGORY_UPDATES", 1_000),
            in_tab("mine", "CATEGORY_PERSONAL", 2_500),
        ])
        .unwrap();
        let tab = |f: &str| -> Vec<String> {
            let mut ids: Vec<String> = db.list_threads(Some("u1"), f, None, 50).unwrap().into_iter().map(|t| t.latest_message_id).collect();
            ids.sort();
            ids
        };
        assert_eq!(tab("PRIMARY"), vec!["mine"]);

        // Gmail lists the alert (and "mine") as Primary; "views" stays in Updates. "old" is
        // older than every listed message, so an incomplete refresh doesn't decide it.
        db.set_gmail_primary("u1", &["alert".into(), "mine".into()], false).unwrap();
        assert_eq!(tab("PRIMARY"), vec!["alert", "mine"]);
        assert_eq!(tab("CATEGORY_UPDATES"), vec!["old", "views"]);
        assert_eq!(db.get_folder_counts(Some("u1")).unwrap().primary, 0);

        // Loaded for Primary later; a label update doesn't drop the mark.
        db.mark_gmail_primary("u1", &["old".into()]).unwrap();
        db.update_message_labels("u1", "old", &["INBOX".into(), "CATEGORY_UPDATES".into(), "UNREAD".into()]).unwrap();
        assert_eq!(tab("CATEGORY_UPDATES"), vec!["views"]);
        assert_eq!(db.get_folder_counts(Some("u1")).unwrap().primary, 1);

        // A complete refresh decides everything: the alert moved back to Updates.
        db.set_gmail_primary("u1", &["mine".into()], true).unwrap();
        assert_eq!(tab("PRIMARY"), vec!["mine"]);
        assert_eq!(db.oldest_date_in_folder("u1", "CATEGORY_UPDATES").unwrap(), Some(1_000));
        assert_eq!(db.oldest_date_in_folder("u1", "SPAM").unwrap(), None);

        // Deleting a message removes its mark.
        db.delete_message("u1", "mine").unwrap();
        assert_eq!(count(&db, "SELECT COUNT(*) FROM gmail_primary"), 0);
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn repairs_double_decoded_google_bodies_once() {
        let (path, dir) = temp_db_path();
        {
            let db = Database::open(&path).unwrap();
            db.upsert_account(&account("u1")).unwrap();
            let mut broken = msg("u1", "m1", "Kleinanzeigen", "SchÃ¼tze dich vor Betrug");
            broken.body_html = "<p>VerstÃ¶ÃŸen</p>".into();
            let ok = msg("u1", "m2", "Hallo", "Grüße aus Bayern");
            db.upsert_messages(&[broken, ok]).unwrap();
            // As written by 0.5.1: the repair has not run for these rows yet.
            db.conn.lock().unwrap().execute("DELETE FROM repairs", []).unwrap();
        }
        let db = Database::open(&path).unwrap();
        let body = |id: &str| -> (String, String) {
            db.conn.lock().unwrap()
                .query_row("SELECT body_text, body_html FROM messages WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap()
        };
        assert_eq!(body("m1"), ("Schütze dich vor Betrug".into(), "<p>Verstößen</p>".into()));
        assert_eq!(body("m2").0, "Grüße aus Bayern");
        let fts: String = db.conn.lock().unwrap()
            .query_row("SELECT f.body_text FROM messages_fts f JOIN messages m ON m.fts_rowid = f.rowid WHERE m.id = 'm1'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(fts, "Schütze dich vor Betrug");
        assert_eq!(count(&db, "SELECT COUNT(*) FROM repairs"), 1);
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn fts_follows_upsert_update_and_delete() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        db.upsert_messages(&[msg("u1", "m1", "Rechnung", "Ihre Rechnung"), msg("u1", "m2", "Hallo", "Gutschein")])
            .unwrap();
        assert_eq!(search(&db, "u1", "Rechnung"), vec!["m1"]);
        assert_eq!(search(&db, "u1", "Gutschein"), vec!["m2"]);

        // Re-upserting replaces the FTS row instead of adding a second one.
        db.upsert_messages(&[msg("u1", "m1", "Mahnung", "Zweite Mahnung")]).unwrap();
        assert!(search(&db, "u1", "Rechnung").is_empty());
        assert_eq!(search(&db, "u1", "Mahnung"), vec!["m1"]);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM messages_fts"), 2);

        db.delete_message("u1", "m1").unwrap();
        assert!(search(&db, "u1", "Mahnung").is_empty());
        assert_eq!(search(&db, "u1", "Gutschein"), vec!["m2"]);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM messages_fts"), 1);

        // A later message gets a fresh FTS row and is searchable.
        db.upsert_messages(&[msg("u1", "m3", "Neu", "Rechnung Nummer drei")]).unwrap();
        assert_eq!(search(&db, "u1", "Rechnung"), vec!["m3"]);

        // Deleting the account cascades to messages and contacts, and the triggers clean FTS.
        db.upsert_contacts(&[contact("u1", "people/1", "Erika Muster")]).unwrap();
        db.delete_account("u1").unwrap();
        assert_eq!(count(&db, "SELECT COUNT(*) FROM messages_fts"), 0);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM contacts_fts"), 0);

        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn contacts_fts_follows_upsert_and_delete() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        db.upsert_contacts(&[contact("u1", "people/1", "Erika Muster"), contact("u1", "people/2", "Max Beispiel")])
            .unwrap();
        db.upsert_contacts(&[contact("u1", "people/1", "Erika Neuname")]).unwrap();
        let names = |q: &str| -> Vec<String> {
            db.search_contacts("u1", Some(q), 50)
                .unwrap()
                .into_iter()
                .map(|c| c.display_name)
                .collect()
        };
        assert!(names("Muster").is_empty());
        assert_eq!(names("Neuname"), vec!["Erika Neuname"]);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM contacts_fts"), 2);
        db.delete_contacts("u1", &["people/2".to_string()]).unwrap();
        assert!(names("Max").is_empty());
        assert_eq!(count(&db, "SELECT COUNT(*) FROM contacts_fts"), 1);

        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A database as written by XCMail <= 0.3.0 (user_version 0, FTS rows keyed only by the
    /// UNINDEXED id columns, attachments without CID columns) is migrated once and stays
    /// searchable.
    #[test]
    fn category_tabs_and_starred_hide_trashed_and_archived_mail() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        let mut promo = msg("u1", "p1", "Angebot", "Rabatt");
        promo.label_ids = vec!["INBOX".into(), "CATEGORY_PROMOTIONS".into(), "UNREAD".into(), "STARRED".into()];
        promo.is_unread = true;
        promo.is_starred = true;
        db.upsert_messages(&[promo]).unwrap();
        let shown = |folder: &str| db.list_threads(Some("u1"), folder, None, 50).unwrap().len();
        assert_eq!(shown("CATEGORY_PROMOTIONS"), 1);
        assert_eq!(db.get_folder_counts(Some("u1")).unwrap().promotions, 1);

        // Deleting moves it to the trash; it keeps CATEGORY_PROMOTIONS but leaves the tab.
        db.apply_label_delta("u1", None, Some("p1"), &["TRASH".into()], &["INBOX".into()]).unwrap();
        assert_eq!(shown("CATEGORY_PROMOTIONS"), 0);
        assert_eq!(shown("STARRED"), 0);
        assert_eq!(shown("TRASH"), 1);
        let counts = db.get_folder_counts(Some("u1")).unwrap();
        assert_eq!((counts.promotions, counts.starred), (0, 0));

        // Archived (out of the inbox, not in trash): gone from the tab, still starred.
        db.apply_label_delta("u1", None, Some("p1"), &[], &["TRASH".into()]).unwrap();
        assert_eq!(shown("CATEGORY_PROMOTIONS"), 0);
        assert_eq!(shown("STARRED"), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn imap_account_config_and_folder_state_roundtrip_and_cascade() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        let mut acc = account("imap:1");
        acc.kind = AccountKind::Imap;
        acc.email = "erika@gmx.de".into();
        db.upsert_account(&acc).unwrap();
        db.upsert_account(&account("g1")).unwrap();

        let kinds: Vec<(String, AccountKind)> =
            db.list_accounts().unwrap().into_iter().map(|a| (a.id, a.kind)).collect();
        assert!(kinds.contains(&("imap:1".into(), AccountKind::Imap)));
        assert!(kinds.contains(&("g1".into(), AccountKind::Google)));

        let config = ImapAccountConfig {
            account_id: "imap:1".into(),
            username: "erika@gmx.de".into(),
            imap: ServerConfig { host: "imap.gmx.net".into(), port: 993, security: TlsMode::Tls },
            smtp: ServerConfig { host: "mail.gmx.net".into(), port: 587, security: TlsMode::StartTls },
            provider: Some("gmx".into()),
            folders: FolderRoles { sent: Some("Gesendet".into()), trash: Some("Papierkorb".into()), ..Default::default() },
            server_saves_sent: false,
            delimiter: None,
        };
        db.upsert_imap_config(&config).unwrap();
        assert_eq!(db.get_imap_config("imap:1").unwrap(), Some(config));
        assert_eq!(db.get_imap_config("g1").unwrap(), None);

        let state = ImapFolderState { name: "INBOX".into(), uid_validity: 7, last_uid: 4711, highest_modseq: 99 };
        db.set_imap_folder_state("imap:1", &state).unwrap();
        assert_eq!(db.get_imap_folder_state("imap:1", "INBOX").unwrap(), Some(state));

        // Removing the account removes its settings and sync state too.
        db.delete_account("imap:1").unwrap();
        assert_eq!(db.get_imap_config("imap:1").unwrap(), None);
        assert_eq!(db.get_imap_folder_state("imap:1", "INBOX").unwrap(), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn migrates_v0_database_and_keeps_search_working() {
        let (path, dir) = temp_db_path();
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch(
                r#"
                PRAGMA journal_mode = WAL;
                CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL, display_name TEXT NOT NULL,
                    avatar_url TEXT, granted_scopes TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0);
                CREATE TABLE messages (account_id TEXT NOT NULL, id TEXT NOT NULL, thread_id TEXT NOT NULL,
                    from_raw TEXT NOT NULL, from_name TEXT NOT NULL, from_email TEXT NOT NULL, to_raw TEXT NOT NULL,
                    cc_raw TEXT NOT NULL, subject TEXT NOT NULL, snippet TEXT NOT NULL, body_text TEXT NOT NULL,
                    body_html TEXT NOT NULL, date_unix_ms INTEGER NOT NULL, is_unread INTEGER NOT NULL DEFAULT 0,
                    is_starred INTEGER NOT NULL DEFAULT 0, has_attachments INTEGER NOT NULL DEFAULT 0,
                    label_ids_json TEXT NOT NULL, message_id_header TEXT, PRIMARY KEY (account_id, id),
                    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE);
                CREATE TABLE attachments (account_id TEXT NOT NULL, message_id TEXT NOT NULL, id TEXT NOT NULL,
                    file_name TEXT NOT NULL, mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL,
                    PRIMARY KEY (account_id, message_id, id),
                    FOREIGN KEY (account_id, message_id) REFERENCES messages(account_id, id) ON DELETE CASCADE);
                CREATE VIRTUAL TABLE messages_fts USING fts5(account_id UNINDEXED, message_id UNINDEXED,
                    subject, from_raw, to_raw, body_text);
                CREATE TABLE contacts (account_id TEXT NOT NULL, resource_name TEXT NOT NULL, id TEXT NOT NULL,
                    display_name TEXT NOT NULL, primary_email TEXT NOT NULL, emails_json TEXT NOT NULL,
                    phones_json TEXT NOT NULL, organization TEXT NOT NULL, notes TEXT NOT NULL, etag TEXT NOT NULL,
                    PRIMARY KEY (account_id, resource_name),
                    FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE);
                CREATE VIRTUAL TABLE contacts_fts USING fts5(account_id UNINDEXED, resource_name UNINDEXED,
                    display_name, primary_email, organization);

                INSERT INTO accounts VALUES ('u1', 'u1@gmail.com', 'U1', NULL, '', 1);
                INSERT INTO messages VALUES ('u1', 'old1', 't1', 'A <a@x.de>', 'A', 'a@x.de', 'me', '',
                    'Altbestand', '', 'Archivierte Steuerunterlagen', '', 1700000000000, 0, 0, 0, '["INBOX"]', NULL);
                INSERT INTO messages VALUES ('u1', 'old2', 't2', 'B <b@x.de>', 'B', 'b@x.de', 'me', '',
                    'Zweite', '', 'Urlaubsfotos', '', 1700000001000, 0, 0, 0, '["INBOX"]', NULL);
                INSERT INTO messages_fts VALUES ('u1', 'old1', 'Altbestand', 'A <a@x.de>', 'me', 'Archivierte Steuerunterlagen');
                INSERT INTO messages_fts VALUES ('u1', 'old2', 'Zweite', 'B <b@x.de>', 'me', 'Urlaubsfotos');
                -- an orphaned row whose message is gone
                INSERT INTO messages_fts VALUES ('u1', 'gone', 'Weg', '', '', 'Steuerunterlagen');
                INSERT INTO contacts VALUES ('u1', 'people/1', 'people/1', 'Erika Muster', 'e@x.de', '[]', '[]', '', '', 'e');
                INSERT INTO contacts_fts VALUES ('u1', 'people/1', 'Erika Muster', 'e@x.de', '');
                "#,
            )
            .unwrap();
        }

        let db = Database::open(&path).unwrap();
        assert_eq!(count(&db, "PRAGMA user_version"), SCHEMA_VERSION);
        // The FTS table was rebuilt from the messages table: one row per message.
        assert_eq!(count(&db, "SELECT COUNT(*) FROM messages_fts"), 2);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM messages WHERE fts_rowid IS NULL"), 0);
        assert_eq!(search(&db, "u1", "Steuerunterlagen"), vec!["old1"]);
        assert_eq!(search(&db, "u1", "Urlaub"), vec!["old2"]);
        assert_eq!(db.search_contacts("u1", Some("Erika"), 10).unwrap().len(), 1);
        // v2: accounts from before IMAP support are Google accounts.
        assert_eq!(db.list_accounts().unwrap()[0].kind, AccountKind::Google);

        // Messages from before the migration update and delete cleanly afterwards.
        db.upsert_messages(&[msg("u1", "old1", "Altbestand", "Neue Steuererklaerung")]).unwrap();
        assert!(search(&db, "u1", "Steuerunterlagen").is_empty());
        assert_eq!(search(&db, "u1", "Steuererklaerung"), vec!["old1"]);
        db.delete_message("u1", "old2").unwrap();
        assert!(search(&db, "u1", "Urlaub").is_empty());
        assert_eq!(count(&db, "SELECT COUNT(*) FROM messages_fts"), 1);

        // Attachments got the CID columns.
        let mut m = msg("u1", "withatt", "Bild", "");
        m.attachments.push(MailAttachment {
            id: "a1".into(),
            message_id: "withatt".into(),
            account_id: "u1".into(),
            file_name: "logo.png".into(),
            mime_type: "image/png".into(),
            size_bytes: 10,
            content_id: Some("logo".into()),
            is_inline: true,
        });
        db.upsert_messages(&[m]).unwrap();
        let stored = db.get_message("u1", "withatt").unwrap().unwrap();
        assert_eq!(stored.attachments[0].content_id.as_deref(), Some("logo"));

        // Opening again doesn't migrate (or rebuild) a second time.
        drop(db);
        let db = Database::open(&path).unwrap();
        assert_eq!(search(&db, "u1", "Steuererklaerung"), vec!["old1"]);
        assert_eq!(count(&db, "SELECT COUNT(*) FROM messages_fts"), 2);

        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rejects_database_from_newer_version() {
        let (path, dir) = temp_db_path();
        {
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch("PRAGMA user_version = 99").unwrap();
        }
        assert!(Database::open(&path).is_err());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The UI's read queries use their own connection and must not wait for a write
    /// transaction (e.g. a sync's large upsert) to finish.
    #[test]
    fn reads_are_not_blocked_by_an_open_write_transaction() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        db.upsert_messages(&[msg("u1", "m1", "Erste", "")]).unwrap();

        let writer = db.conn.lock().unwrap();
        writer.execute_batch("BEGIN IMMEDIATE").unwrap();
        writer
            .execute("UPDATE messages SET subject = 'Geaendert' WHERE id = 'm1'", [])
            .unwrap();

        // With a single shared connection this call would deadlock on the mutex.
        let before = db.list_threads(Some("u1"), "ALL_INBOXES", None, 10).unwrap();
        assert_eq!(before[0].subject, "Erste", "readers see the last committed state");
        assert_eq!(db.get_folder_counts(Some("u1")).unwrap().starred, 0);

        writer.execute_batch("COMMIT").unwrap();
        drop(writer);
        let after = db.list_threads(Some("u1"), "ALL_INBOXES", None, 10).unwrap();
        assert_eq!(after[0].subject, "Geaendert", "committed writes are visible right away");

        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn primary_count_matches_primary_list() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        db.upsert_account(&account("u2")).unwrap();
        let m = |acc: &str, id: &str, thread: &str, labels: &[&str]| {
            let mut m = msg(acc, id, "Betreff", "");
            m.thread_id = thread.into();
            m.is_unread = labels.contains(&"UNREAD");
            m.label_ids = labels.iter().map(|s| s.to_string()).collect();
            m
        };
        db.upsert_messages(&[
            m("u1", "a1", "t1", &["INBOX", "UNREAD"]),
            m("u1", "a2", "t1", &["INBOX", "UNREAD", "CATEGORY_PERSONAL"]), // same thread
            m("u1", "b1", "t2", &["INBOX", "UNREAD", "CATEGORY_PROMOTIONS"]),
            m("u1", "c1", "t3", &["INBOX"]),                                  // read
            m("u1", "d1", "t4", &["INBOX", "UNREAD", "CATEGORY_PERSONAL"]),
            m("u1", "e1", "t5", &["UNREAD", "CATEGORY_PERSONAL"]),            // archived
            m("u1", "f1", "t6", &["INBOX", "UNREAD", "CATEGORY_UPDATES"]),
            m("u1", "g1", "t7", &["INBOX", "CATEGORY_PERSONAL"]),             // read
            m("u1", "g2", "t7", &["UNREAD", "CATEGORY_PERSONAL"]),            // unread, but not in the inbox
            m("u2", "h1", "t1", &["INBOX", "UNREAD"]),                        // other account
        ])
        .unwrap();

        let unread_in_list = |acc: Option<&str>| {
            db.list_threads(acc, "PRIMARY", None, 1000)
                .unwrap()
                .iter()
                .filter(|t| t.is_unread)
                .count() as i64
        };
        let counts = db.get_folder_counts(Some("u1")).unwrap();
        assert_eq!(counts.primary, unread_in_list(Some("u1")));
        assert_eq!(counts.primary, 2, "t1 and t4");
        let unified = db.get_folder_counts(None).unwrap();
        assert_eq!(unified.primary, unread_in_list(None));
        assert_eq!(unified.primary, 3);

        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn label_window_prune_only_touches_the_relisted_window() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        db.upsert_account(&account("u2")).unwrap();
        let m = |acc: &str, id: &str, date: i64, labels: &[&str]| {
            let mut m = msg(acc, id, id, "inhalt");
            m.date_unix_ms = date;
            m.label_ids = labels.iter().map(|s| s.to_string()).collect();
            m
        };
        db.upsert_messages(&[
            m("u1", "old", 1_000, &["INBOX"]),         // older than the window: not re-checked
            m("u1", "oldest_kept", 2_000, &["INBOX"]), // the oldest re-fetched message
            m("u1", "kept", 3_000, &["INBOX"]),
            m("u1", "gone", 4_000, &["INBOX"]),        // deleted on the server meanwhile
            m("u1", "archived", 5_000, &["CATEGORY_PERSONAL"]), // no INBOX label
            m("u1", "sent", 6_000, &["SENT"]),         // other label, other window
            m("u2", "other_acc", 4_000, &["INBOX"]),
        ])
        .unwrap();

        let keep: std::collections::HashSet<String> =
            ["oldest_kept", "kept"].iter().map(|s| s.to_string()).collect();
        assert_eq!(db.prune_label_window("u1", "INBOX", 2_000, &keep).unwrap(), 1);

        assert!(!db.message_exists("u1", "gone").unwrap());
        for id in ["old", "oldest_kept", "kept", "archived", "sent"] {
            assert!(db.message_exists("u1", id).unwrap(), "{id} must stay");
        }
        assert!(db.message_exists("u2", "other_acc").unwrap());
        // The FTS row went with the message.
        assert!(search(&db, "u1", "gone").is_empty());
        assert_eq!(count(&db, "SELECT COUNT(*) FROM messages_fts"), 6);

        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn label_only_update_keeps_body_and_search() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        db.upsert_messages(&[msg("u1", "m1", "Betreff", "Inhalt bleibt")]).unwrap();
        db.update_message_labels("u1", "m1", &["STARRED".to_string(), "UNREAD".to_string()])
            .unwrap();
        let m = db.get_message("u1", "m1").unwrap().unwrap();
        assert!(m.is_starred && m.is_unread);
        assert_eq!(m.body_text, "Inhalt bleibt");
        assert_eq!(search(&db, "u1", "Inhalt"), vec!["m1"]);
        assert!(db.list_threads(Some("u1"), "INBOX", None, 10).unwrap().is_empty());
        assert_eq!(db.list_threads(Some("u1"), "STARRED", None, 10).unwrap().len(), 1);

        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn opens_database_in_path_with_hash_and_percent() {
        let dir = std::env::temp_dir().join(format!("xcmail#test%20_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("xcmail#v2.db");
        let db = Database::open(&path).unwrap();
        assert!(db.list_accounts().unwrap().is_empty());
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn moving_out_of_primary_drops_gmail_primary_mark() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("u1")).unwrap();
        let mut m = msg("u1", "m1", "Alert", "Body");
        m.label_ids = vec!["INBOX".into(), "CATEGORY_UPDATES".into()];
        db.upsert_messages(&[m]).unwrap();
        db.mark_gmail_primary("u1", &["m1".into()]).unwrap();
        assert_eq!(db.list_threads(Some("u1"), "PRIMARY", None, 10).unwrap().len(), 1);
        assert_eq!(db.list_threads(Some("u1"), "CATEGORY_PROMOTIONS", None, 10).unwrap().len(), 0);

        db.apply_label_delta(
            "u1",
            None,
            Some("m1"),
            &["CATEGORY_PROMOTIONS".into()],
            &["CATEGORY_PERSONAL".into(), "CATEGORY_UPDATES".into()],
        )
        .unwrap();
        assert_eq!(db.list_threads(Some("u1"), "PRIMARY", None, 10).unwrap().len(), 0);
        assert_eq!(db.list_threads(Some("u1"), "CATEGORY_PROMOTIONS", None, 10).unwrap().len(), 1);
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn deleting_default_account_promotes_another() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        let mut a1 = account("u1");
        a1.is_default = true;
        let mut a2 = account("u2");
        a2.is_default = false;
        db.upsert_account(&a1).unwrap();
        db.upsert_account(&a2).unwrap();
        db.delete_account("u1").unwrap();
        let remaining = db.list_accounts().unwrap();
        assert_eq!(remaining.len(), 1);
        assert!(remaining[0].is_default);
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn imap_folder_range_query_matches_exact_folder_only() {
        let (path, dir) = temp_db_path();
        let db = Database::open(&path).unwrap();
        db.upsert_account(&account("imap:1")).unwrap();
        db.upsert_messages(&[
            msg("imap:1", "Projekte/1/10", "A", ""),
            msg("imap:1", "Projekte/2026/1/11", "B", ""),
            msg("imap:1", "Projekte2/1/12", "C", ""),
        ])
        .unwrap();
        let found = db.imap_message_ids_in_folder("imap:1", "Projekte").unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].0, "Projekte/1/10");
        drop(db);
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[cfg(test)]
mod real_db_check {
    use super::*;

    /// Migrates a copy of a real database (path in XCMAIL_TEST_DB) and checks it stays usable.
    /// `XCMAIL_TEST_DB=… cargo test real_db -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn real_db_migrates_to_current_schema() {
        let path = PathBuf::from(std::env::var("XCMAIL_TEST_DB").expect("XCMAIL_TEST_DB"));
        let db = Database::open(&path).unwrap();
        let accounts = db.list_accounts().unwrap();
        let version: i64 = db.reader().unwrap().query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
        println!("schema {version}, {} accounts", accounts.len());
        assert_eq!(version, SCHEMA_VERSION);
        println!("repairs: {:?}", db.reader().unwrap().query_row("SELECT COUNT(*) FROM repairs", [], |r| r.get::<_, i64>(0)));
        for a in &accounts {
            let threads = db.list_threads(Some(&a.id), "PRIMARY", None, 5).unwrap();
            println!("account …{}: {} unread, {} threads in Allgemein (first page)", &a.id[a.id.len().saturating_sub(4)..], a.unread_count, threads.len());
        }
    }
}
