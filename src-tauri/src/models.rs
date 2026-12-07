use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub email: String,
    pub display_name: String,
    pub avatar_url: Option<String>,
    pub granted_scopes: String,
    pub is_default: bool,
    pub unread_count: i64,
    /// Google (OAuth + Gmail/Calendar/People APIs) or a plain mail account (IMAP + SMTP).
    #[serde(default)]
    pub kind: AccountKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AccountKind {
    #[default]
    Google,
    Imap,
}

impl AccountKind {
    pub fn as_db(self) -> &'static str {
        match self {
            AccountKind::Google => "google",
            AccountKind::Imap => "imap",
        }
    }

    pub fn from_db(value: &str) -> Self {
        if value == "imap" {
            AccountKind::Imap
        } else {
            AccountKind::Google
        }
    }
}

/// How the connection to a mail server is encrypted. Unencrypted connections are not offered:
/// the password would travel in plain text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TlsMode {
    /// TLS from the first byte (IMAP 993, SMTP 465).
    Tls,
    /// Plain connection upgraded with STARTTLS (IMAP 143, SMTP 587).
    StartTls,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub security: TlsMode,
}

/// Which server folder plays which role. Filled from the folder list (SPECIAL-USE flags or
/// well-known names) when the account is added; can be changed later.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderRoles {
    pub sent: Option<String>,
    pub drafts: Option<String>,
    pub trash: Option<String>,
    pub spam: Option<String>,
    pub archive: Option<String>,
}

/// Connection settings of a plain mail account. The password is not part of it: it is stored
/// DPAPI-encrypted next to the OAuth tokens (see `dpapi::TokenStore`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapAccountConfig {
    pub account_id: String,
    /// Login name, usually the email address.
    pub username: String,
    pub imap: ServerConfig,
    pub smtp: ServerConfig,
    /// Preset the account was created from ("gmx", "gmail", ...), None for manual settings.
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub folders: FolderRoles,
    /// The server files sent mail itself (Gmail does); otherwise XCMail appends a copy to
    /// the Sent folder after sending.
    #[serde(default)]
    pub server_saves_sent: bool,
    /// Hierarchy delimiter of folder names ("/" or "."), learned from the folder list.
    #[serde(default)]
    pub delimiter: Option<String>,
}

/// One folder of an IMAP account for the sidebar.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapFolderInfo {
    /// Local label of its messages: INBOX, SENT, DRAFT, TRASH, SPAM or FOLDER:<raw name>.
    pub label: String,
    /// Name for display (decoded, without "INBOX." prefix, levels joined with " / ").
    pub name: String,
    /// "archive" for the archive folder (shown with the standard folders).
    pub role: Option<String>,
}

/// What the "Konto hinzufügen" dialog sends for a plain mail account.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapAccountRequest {
    pub email: String,
    /// Sender name shown to recipients.
    pub display_name: String,
    pub username: String,
    pub password: String,
    pub imap: ServerConfig,
    pub smtp: ServerConfig,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub server_saves_sent: bool,
}

/// Result of the connection test: one error per server (None = fine) and the folders found.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImapTestResult {
    pub imap_error: Option<String>,
    pub smtp_error: Option<String>,
    pub folders: FolderRoles,
}

/// Mail servers found for an address's domain (DNS SRV/MX, common names).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredServers {
    pub imap: Option<ServerConfig>,
    pub smtp: Option<ServerConfig>,
    /// A known provider (preset id) recognized by its MX record; use its preset.
    pub provider: Option<String>,
    /// Where the result comes from, for the dialog ("MX-Eintrag: kweb01.de").
    pub source: String,
}

/// Sync position of one IMAP folder.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImapFolderState {
    pub name: String,
    pub uid_validity: u32,
    /// Highest UID already stored locally.
    pub last_uid: u32,
    /// CONDSTORE position (0 when the server doesn't support it).
    pub highest_modseq: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthToken {
    pub account_id: String,
    pub access_token: String,
    pub refresh_token: String,
    pub expires_at_unix: i64,
    pub scopes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailAttachment {
    pub id: String,
    pub message_id: String,
    pub account_id: String,
    pub file_name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub content_id: Option<String>,
    pub is_inline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailMessage {
    pub id: String,
    pub thread_id: String,
    pub account_id: String,
    pub from_raw: String,
    pub from_name: String,
    pub from_email: String,
    pub to_raw: String,
    pub cc_raw: String,
    pub subject: String,
    pub snippet: String,
    pub body_text: String,
    pub body_html: String,
    pub date_unix_ms: i64,
    pub is_unread: bool,
    pub is_starred: bool,
    pub has_attachments: bool,
    pub label_ids: Vec<String>,
    pub message_id_header: Option<String>,
    pub attachments: Vec<MailAttachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailThreadSummary {
    pub thread_id: String,
    pub account_id: String,
    pub account_email: String,
    pub latest_message_id: String,
    pub from_name: String,
    pub from_email: String,
    pub subject: String,
    pub snippet: String,
    pub latest_date_unix_ms: i64,
    pub is_unread: bool,
    pub is_starred: bool,
    pub has_attachments: bool,
    pub message_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderCounts {
    pub all_inboxes: i64,
    /// Unread in this account's inbox (the IMAP accounts' "Posteingang").
    #[serde(default)]
    pub inbox: i64,
    /// Unread per IMAP folder label ("FOLDER:<name>").
    #[serde(default)]
    pub folders: std::collections::HashMap<String, i64>,
    pub primary: i64,
    pub promotions: i64,
    pub social: i64,
    pub updates: i64,
    pub starred: i64,
    pub important: i64,
    pub drafts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposeRequest {
    pub account_id: String,
    pub to: String,
    pub cc: Option<String>,
    pub bcc: Option<String>,
    pub subject: String,
    pub body_text: String,
    pub body_html: String,
    pub attachment_paths: Vec<String>,
    pub in_reply_to: Option<String>,
    pub references: Option<String>,
    pub thread_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EventAttendee {
    pub email: String,
    pub display_name: Option<String>,
    pub response_status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarInfo {
    pub id: String,
    pub account_id: String,
    pub summary: String,
    pub color_hex: String,
    pub is_primary: bool,
    pub is_visible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    pub id: String,
    pub account_id: String,
    pub calendar_id: String,
    pub title: String,
    pub description: String,
    pub location: String,
    pub start_unix_ms: i64,
    pub end_unix_ms: i64,
    pub is_all_day: bool,
    pub attendees: Vec<EventAttendee>,
    pub recurrence_rule: Option<String>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertEventRequest {
    pub account_id: String,
    pub calendar_id: Option<String>,
    pub event_id: Option<String>,
    pub title: String,
    pub description: String,
    pub location: String,
    pub start_iso: String,
    pub end_iso: String,
    pub is_all_day: bool,
    pub attendee_emails: Vec<String>,
    pub recurrence: String, // "NONE" | "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"
    /// IANA time zone of the user (e.g. "Europe/Berlin"), sent with timed events.
    #[serde(default)]
    pub time_zone: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Contact {
    pub id: String,
    pub account_id: String,
    pub resource_name: String,
    pub display_name: String,
    pub primary_email: String,
    pub emails: Vec<String>,
    pub phones: Vec<String>,
    pub organization: String,
    pub notes: String,
    pub etag: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertContactRequest {
    pub account_id: String,
    pub resource_name: Option<String>,
    pub etag: Option<String>,
    pub display_name: String,
    pub email: String,
    pub phone: String,
    pub organization: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub theme: String, // "dark" | "light" | "system"
    pub minimize_to_tray: bool,
    pub sync_interval_seconds: u64,
    #[serde(default)]
    pub auto_load_remote_images: bool,
    /// Desktop notification for new inbox mail.
    #[serde(default = "default_true")]
    pub notifications_enabled: bool,
    /// Subject and snippet in the notification; off shows only the sender.
    #[serde(default = "default_true")]
    pub notification_preview: bool,
    /// "system" (Windows display language), "de" or "en".
    #[serde(default = "default_language")]
    pub language: String,
}

fn default_language() -> String {
    "system".to_string()
}

fn default_true() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: "dark".to_string(),
            minimize_to_tray: true,
            sync_interval_seconds: 30,
            auto_load_remote_images: false,
            notifications_enabled: true,
            notification_preview: true,
            language: default_language(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResult {
    pub account_id: String,
    pub new_inbox_count: usize,
    pub updated_events: usize,
    pub updated_contacts: usize,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SanitizedHtmlResult {
    pub html: String,
    pub has_blocked_remote_images: bool,
}
