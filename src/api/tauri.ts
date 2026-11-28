import { invoke } from "@tauri-apps/api/core";
import { ask, message } from "@tauri-apps/plugin-dialog";

export interface Account {
  id: string;
  email: string;
  displayName: string;
  avatarUrl: string | null;
  grantedScopes: string;
  isDefault: boolean;
  /** "google": OAuth + Gmail/Calendar/People APIs; "imap": plain mail account (IMAP/SMTP). */
  kind: "google" | "imap";
  unreadCount: number;
}

export interface MailAttachment {
  id: string;
  messageId: string;
  accountId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  contentId: string | null;
  isInline: boolean;
}

export interface MailMessage {
  id: string;
  threadId: string;
  accountId: string;
  fromRaw: string;
  fromName: string;
  fromEmail: string;
  toRaw: string;
  ccRaw: string;
  subject: string;
  snippet: string;
  bodyText: string;
  bodyHtml: string;
  dateUnixMs: number;
  isUnread: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  labelIds: string[];
  messageIdHeader: string | null;
  attachments: MailAttachment[];
}

export interface MailThreadSummary {
  threadId: string;
  accountId: string;
  accountEmail: string;
  latestMessageId: string;
  fromName: string;
  fromEmail: string;
  subject: string;
  snippet: string;
  latestDateUnixMs: number;
  isUnread: boolean;
  isStarred: boolean;
  hasAttachments: boolean;
  messageCount: number;
}

export interface FolderCounts {
  allInboxes: number;
  /** Unread in this account's inbox ("Posteingang" of IMAP accounts). */
  inbox: number;
  /** Unread per IMAP folder label ("FOLDER:<name>"). */
  folders: Record<string, number>;
  primary: number;
  promotions: number;
  social: number;
  updates: number;
  starred: number;
  important: number;
  drafts: number;
}

export interface ComposeRequest {
  accountId: string;
  to: string;
  cc?: string | null;
  bcc?: string | null;
  subject: string;
  bodyText: string;
  bodyHtml: string;
  attachmentPaths: string[];
  inReplyTo?: string | null;
  references?: string | null;
  threadId?: string | null;
}

export interface EventAttendee {
  email: string;
  displayName?: string | null;
  responseStatus: string;
}

export interface CalendarInfo {
  id: string;
  accountId: string;
  summary: string;
  colorHex: string;
  isPrimary: boolean;
  isVisible: boolean;
}

export interface CalendarEvent {
  id: string;
  accountId: string;
  calendarId: string;
  title: string;
  description: string;
  location: string;
  startUnixMs: number;
  endUnixMs: number;
  isAllDay: boolean;
  attendees: EventAttendee[];
  recurrenceRule: string | null;
  status: string;
}

export interface UpsertEventRequest {
  accountId: string;
  calendarId?: string | null;
  eventId?: string | null;
  title: string;
  description: string;
  location: string;
  startIso: string;
  endIso: string;
  isAllDay: boolean;
  attendeeEmails: string[];
  recurrence: string;
  /** IANA time zone, e.g. "Europe/Berlin". Required by Google for recurring timed events. */
  timeZone?: string | null;
}

export interface Contact {
  id: string;
  accountId: string;
  resourceName: string;
  displayName: string;
  primaryEmail: string;
  emails: string[];
  phones: string[];
  organization: string;
  notes: string;
  etag: string;
}

export interface UpsertContactRequest {
  accountId: string;
  resourceName?: string | null;
  etag?: string | null;
  displayName: string;
  email: string;
  phone: string;
  organization: string;
  notes: string;
}

export interface AppSettings {
  theme: "dark" | "light" | "system";
  minimizeToTray: boolean;
  syncIntervalSeconds: number;
  autoLoadRemoteImages: boolean;
  /** Desktop notification for new mail in the inbox. */
  notificationsEnabled: boolean;
  /** Show subject and preview text in the notification (off: only the sender). */
  notificationPreview: boolean;
  /** "system" follows the Windows display language. */
  language: "system" | "de" | "en";
}

/** Server of a plain mail account. "tls": encrypted from the start (993/465); "startTls": upgraded (143/587). */
export interface ServerConfig {
  host: string;
  port: number;
  security: "tls" | "startTls";
}

export interface FolderRoles {
  sent: string | null;
  drafts: string | null;
  trash: string | null;
  spam: string | null;
  archive: string | null;
}

/** Stored settings of a plain mail account (the password is never returned). */
export interface ImapAccountConfig {
  accountId: string;
  username: string;
  imap: ServerConfig;
  smtp: ServerConfig;
  provider: string | null;
  folders: FolderRoles;
  serverSavesSent: boolean;
}

export interface ImapAccountRequest {
  email: string;
  displayName: string;
  username: string;
  password: string;
  imap: ServerConfig;
  smtp: ServerConfig;
  provider: string | null;
  serverSavesSent: boolean;
}

/** A folder of an IMAP account for the sidebar. */
export interface ImapFolderInfo {
  /** INBOX, SENT, DRAFT, TRASH, SPAM or FOLDER:<raw name>. */
  label: string;
  /** Display name ("Projekte / 2026"). */
  name: string;
  role: "archive" | null;
}

/** Mail servers found for a domain (DNS SRV/MX records, common names). */
export interface DiscoveredServers {
  imap: ServerConfig | null;
  smtp: ServerConfig | null;
  /** A known provider recognized by its MX record (preset id). */
  provider: string | null;
  source: string;
}

export interface ImapTestResult {
  imapError: string | null;
  smtpError: string | null;
  folders: FolderRoles;
}

/** Instant delivery (IMAP IDLE) per account. */
export interface IdleStatus {
  accountId: string;
  state: "connecting" | "live" | "needsScope" | "error";
  message: string | null;
}

export interface ConfigStatus {
  hasClientConfig: boolean;
  /** "embedded": XCMail's built-in Google client; "imported": the user's own google-client.json. */
  clientSource: "embedded" | "imported" | "none";
  hasEmbeddedClient: boolean;
  clientConfigPath: string;
  dataDir: string;
}

export interface SanitizedHtmlResult {
  html: string;
  hasBlockedRemoteImages: boolean;
}

export interface SyncResult {
  accountId: string;
  newInboxCount: number;
  updatedEvents: number;
  updatedContacts: number;
  error: string | null;
}

export interface RawMessageResult {
  /** Raw RFC 822 source as text (MIME parts stay encoded); only the beginning if truncated. */
  source: string;
  /** Size of the complete raw source in bytes. */
  totalBytes: number;
  /** True when the source was larger than 2 MiB and only its first 2 MiB are in `source`. */
  truncated: boolean;
}

export const api = {
  getConfigStatus: () => invoke<ConfigStatus>("get_config_status"),
  importClientConfig: (path: string) => invoke<void>("import_client_config", { path }),
  listAccounts: () => invoke<Account[]>("list_accounts"),
  /** loginHint preselects the account in Google's sign-in (reconnecting). */
  connectGoogleAccount: (loginHint?: string) => invoke<Account>("connect_google_account", { loginHint: loginHint ?? null }),
  removeImportedClientConfig: () => invoke<void>("remove_imported_client_config"),
  getThreadLabels: (accountId: string, threadId: string) =>
    invoke<string[]>("get_thread_labels", { accountId, threadId }),
  listImapFolders: (accountId: string) => invoke<ImapFolderInfo[]>("list_imap_folders", { accountId }),
  discoverMailServers: (email: string) => invoke<DiscoveredServers | null>("discover_mail_servers", { email }),
  testImapAccount: (request: ImapAccountRequest) => invoke<ImapTestResult>("test_imap_account", { request }),
  addImapAccount: (request: ImapAccountRequest) => invoke<Account>("add_imap_account", { request }),
  getImapAccountSettings: (accountId: string) =>
    invoke<ImapAccountConfig | null>("get_imap_account_settings", { accountId }),
  getIdleStatus: () => invoke<IdleStatus[]>("get_idle_status"),
  disconnectGoogleAccount: (accountId: string) => invoke<void>("disconnect_google_account", { accountId }),
  getFolderCounts: (accountId: string | null) => invoke<FolderCounts>("get_folder_counts", { accountId }),
  listThreads: (accountId: string | null, folder: string, searchQuery?: string | null, limit = 100) =>
    invoke<MailThreadSummary[]>("list_threads", { accountId, folder, searchQuery: searchQuery || null, limit }),
  searchGmailRemote: (accountId: string, query: string) =>
    invoke<number>("search_gmail_remote", { accountId, query }),
  getThreadMessages: (accountId: string, threadId: string) =>
    invoke<MailMessage[]>("get_thread_messages", { accountId, threadId }),
  renderMailHtml: (accountId: string, messageId: string, allowRemoteImages: boolean, darkCanvas: boolean) =>
    invoke<SanitizedHtmlResult>("render_mail_html", { accountId, messageId, allowRemoteImages, darkCanvas }),
  sanitizeMailHtml: (rawHtml: string, fallbackText: string, allowRemoteImages: boolean, darkCanvas: boolean) =>
    invoke<SanitizedHtmlResult>("sanitize_mail_html", { rawHtml, fallbackText, allowRemoteImages, darkCanvas }),
  modifyMessageLabels: (accountId: string, messageId: string, addLabels: string[], removeLabels: string[]) =>
    invoke<void>("modify_message_labels", { accountId, messageId, addLabels, removeLabels }),
  trashMessage: (accountId: string, messageId: string) =>
    invoke<void>("trash_message", { accountId, messageId }),
  /** Label change for every message of a conversation (archive, read, move, unstar …). */
  modifyThreadLabels: (accountId: string, threadId: string, addLabels: string[], removeLabels: string[]) =>
    invoke<void>("modify_thread_labels", { accountId, threadId, addLabels, removeLabels }),
  /** Resolves to whether the thread was in the inbox (pass that to untrashThread for undo). */
  trashThread: (accountId: string, threadId: string) => invoke<boolean>("trash_thread", { accountId, threadId }),
  untrashThread: (accountId: string, threadId: string, restoreInbox: boolean) =>
    invoke<void>("untrash_thread", { accountId, threadId, restoreInbox }),
  sendMail: (request: ComposeRequest) => invoke<string>("send_mail", { request }),
  saveGmailDraft: (request: ComposeRequest) => invoke<string>("save_gmail_draft", { request }),
  /** Rejects with an error starting with DANGEROUS_ATTACHMENT_PREFIX for executable files
   *  unless allowDangerous is set; use openAttachmentSafely() from the UI. */
  downloadAndOpenAttachment: (
    accountId: string,
    messageId: string,
    attachmentId: string,
    fileName: string,
    allowDangerous = false
  ) =>
    invoke<string>("download_and_open_attachment", { accountId, messageId, attachmentId, fileName, allowDangerous }),
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),
  saveImageFromSrc: (src: string, targetPath: string) => invoke<void>("save_image_from_src", { src, targetPath }),
  /** Raw source of a message ("Original anzeigen"), cut to 2 MiB for display. */
  getRawMessage: (accountId: string, messageId: string) =>
    invoke<RawMessageResult>("get_raw_message", { accountId, messageId }),
  /** Writes the complete raw source to a .eml/.txt path picked in a save dialog. */
  saveRawMessage: (accountId: string, messageId: string, targetPath: string) =>
    invoke<void>("save_raw_message", { accountId, messageId, targetPath }),
  listCalendars: (accountId: string | null) => invoke<CalendarInfo[]>("list_calendars", { accountId }),
  setCalendarVisibility: (accountId: string, calendarId: string, isVisible: boolean) =>
    invoke<void>("set_calendar_visibility", { accountId, calendarId, isVisible }),
  syncCalendarNow: (accountId: string | null) => invoke<number>("sync_calendar_now", { accountId }),
  listCalendarEvents: (accountId: string | null, startMs: number, endMs: number) =>
    invoke<CalendarEvent[]>("list_calendar_events", { accountId, startMs, endMs }),
  upsertCalendarEvent: (request: UpsertEventRequest) => invoke<CalendarEvent>("upsert_calendar_event", { request }),
  deleteCalendarEvent: (accountId: string, eventId: string, calendarId?: string | null) =>
    invoke<void>("delete_calendar_event", { accountId, calendarId: calendarId ?? null, eventId }),
  searchContacts: (accountId: string, query?: string | null, limit = 200) =>
    invoke<Contact[]>("search_contacts", { accountId, query: query || null, limit }),
  upsertContact: (request: UpsertContactRequest) => invoke<Contact>("upsert_contact", { request }),
  deleteContact: (accountId: string, resourceName: string) =>
    invoke<void>("delete_contact", { accountId, resourceName }),
  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) => invoke<void>("save_settings", { settings }),
  syncAllAccounts: () => invoke<SyncResult[]>("sync_all_accounts"),
};

export const DANGEROUS_ATTACHMENT_PREFIX = "DANGEROUS_ATTACHMENT:";

/**
 * Opens an attachment. Files that can run code (.exe, .js, .lnk, …) are only opened after
 * the user confirms a warning.
 */
export async function openAttachmentSafely(att: MailAttachment): Promise<void> {
  try {
    try {
      await api.downloadAndOpenAttachment(att.accountId, att.messageId, att.id, att.fileName);
    } catch (e) {
      const msg = String(e);
      if (!msg.startsWith(DANGEROUS_ATTACHMENT_PREFIX)) throw e;
      const name = msg.slice(DANGEROUS_ATTACHMENT_PREFIX.length);
      const confirmed = await ask(
        `„${name}" kann Programme auf deinem Computer ausführen. Öffne solche Anhänge nur, wenn du sie erwartet hast und dem Absender vertraust.`,
        { title: "Potenziell gefährlicher Anhang", kind: "warning", okLabel: "Trotzdem öffnen", cancelLabel: "Abbrechen" }
      );
      if (confirmed) {
        await api.downloadAndOpenAttachment(att.accountId, att.messageId, att.id, att.fileName, true);
      }
    }
  } catch (e) {
    await message(String(e), { title: "Anhang konnte nicht geöffnet werden", kind: "error" });
  }
}

export function formatRelativeDate(unixMs: number): string {
  const d = new Date(unixMs);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  if (isToday) {
    return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) {
    return "Gestern";
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString("de-DE", { day: "2-digit", month: "short" });
  }
  return d.toLocaleDateString("de-DE", { day: "2-digit", month: "2-digit", year: "numeric" });
}

/**
 * Group label for the thread list: Heute, Gestern, Diese Woche (calendar week, Monday
 * first), Letzte Woche, then one group per month ("Oktober", or "Oktober 2025" for
 * earlier years).
 */
export function getDateGroup(unixMs: number): string {
  const d = new Date(unixMs);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const today = startOfDay(now);
  const day = startOfDay(d);
  const daysAgo = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (daysAgo <= 0) return "Heute";
  if (daysAgo === 1) return "Gestern";

  const thisWeekStart = new Date(today);
  thisWeekStart.setDate(today.getDate() - ((today.getDay() + 6) % 7)); // Monday
  if (day >= thisWeekStart) return "Diese Woche";
  const lastWeekStart = new Date(thisWeekStart);
  lastWeekStart.setDate(thisWeekStart.getDate() - 7);
  if (day >= lastWeekStart) return "Letzte Woche";

  const month = d.toLocaleDateString("de-DE", { month: "long" });
  return d.getFullYear() === now.getFullYear() ? month : `${month} ${d.getFullYear()}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
