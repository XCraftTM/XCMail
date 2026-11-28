# Plan: Regular mail accounts (IMAP/SMTP) alongside Google

**Goal:** In addition to Google accounts (OAuth, unchanged), XCMail can connect any mail account via IMAP/SMTP: GMX, WEB.DE, T-Online, iCloud, Yahoo, Posteo, mailbox.org, IONOS, custom servers, and also Google via app password.

**Principle:** The Google core stays as it is. Gmail code is not restructured; instead, a switch is added only at the places where a command acts on an account: Google account → existing code, IMAP account → new code.

## 1. Data model (shared database, no second schema)

- `accounts` gets a column `kind` (`google` | `imap`). Existing accounts are migrated to `google`.
- New table `imap_accounts`: IMAP host/port/encryption, SMTP host/port/encryption, username, provider preset, folder mapping (which folder is Sent/Drafts/Trash/Spam/Archive).
- New table `imap_folders`: per folder `UIDVALIDITY`, last UID, `HIGHESTMODSEQ` (for fast sync).
- The **password** is stored DPAPI-encrypted in the existing token store, like the Google tokens, never in the database.
- **Messages** go into the existing tables `messages`/`message_labels`. Folders are mapped to the known label IDs: Inbox → `INBOX`, Sent → `SENT`, Drafts → `DRAFT`, Trash → `TRASH`, Spam → `SPAM`, custom folders → `FOLDER:<name>`. The flags `\Seen` and `\Flagged` become `UNREAD` and `STARRED`.
  - Message ID: `<folder>/<UIDVALIDITY>/<UID>`.
  - Thread ID from `References`/`In-Reply-To`/`Message-ID`, so replies are grouped into conversations as in Gmail, also across Inbox and Sent.
- As a result, list, search (FTS5), counters, reading, rendering and undo work without changes.

## 2. Backend (Rust)

- **IMAP client:** `async-imap` (tokio) for syncing. The IDLE connection from `imap_idle.rs` is extended with password login and arbitrary hosts, so instant delivery then works for all accounts.
- **MIME parser:** `mail-parser` for subject, sender, text, HTML, attachments and inline images.
- **Sync per folder:**
  - Initial setup: the newest ~200 messages from Inbox and Sent; other folders when first opened.
  - Afterwards: fetch new UIDs, changed flags (via CONDSTORE `CHANGEDSINCE`, otherwise flag sync of the newest messages), remove deleted messages via UID comparison.
  - If `UIDVALIDITY` changes, the folder is reloaded.
- **Actions via the switch:**
  - read/unread, star → `UID STORE` (flags)
  - Archive, move, trash → `UID MOVE`, falling back to `COPY` + `EXPUNGE`
  - Undo → move back (the new UID comes from the `COPYUID`/`MOVE` response)
  - Attachments, raw source, save as `.eml` → from the locally cached raw message
- **Sending:** same MIME construction as before (`lettre`), delivery via **SMTP** (TLS/STARTTLS), then `APPEND` to the Sent folder. Not needed for Gmail, because Gmail files sent mail itself.
- **Drafts:** `APPEND` to the Drafts folder.
- **Connection test** when adding an account: IMAP login, folder list, SMTP login, with understandable error messages (wrong password, app password required, server unreachable).

## 3. User interface

- **“Add account” dialog**: choose Google (OAuth) or a provider tile or “Other provider”.
  - Presets fill in the servers automatically.
  - For Google, iCloud and Yahoo, a short guide explains the app password, with a direct link (e.g. `myaccount.google.com/apppasswords`).
  - “Advanced” shows the server fields; “Test connection” checks everything before saving.
- **Folder pane**: IMAP accounts show Inbox, Starred, Sent, Drafts, Archive, Spam, Trash and custom folders. The Gmail categories (Primary, Promotions …) exist only for Google accounts. Dragging onto a folder moves the message, with an undo toast.
- **Calendar and contacts**: show only Google accounts (for now).
- **Settings → Accounts**: account type badge, edit server data, change password.

## 4. Website & privacy policy

- Privacy policy: IMAP/SMTP accounts communicate directly with the respective provider's server. The password is stored DPAPI-encrypted, locally only.
- Homepage: “Works with Gmail and all IMAP providers”.

## 5. Deliberately later

- Calendar/contacts for IMAP accounts (CalDAV/CardDAV)
- Outlook.com/Hotmail (only possible with Microsoft OAuth, no more password IMAP)
- POP3

## Order

1. Data model + migration, account type switch (Gmail behavior unchanged, tests green)
2. IMAP sync + reading + instant delivery for IMAP
3. Actions (flags, move, trash, undo) + sending/drafts via SMTP
4. “Add account” dialog with presets, guides, connection test
5. Folder pane for IMAP, settings, website/privacy policy
6. Test with real accounts (e.g. GMX and Google via app password), release

Each stage ends with green tests and a commit. Gmail accounts are re-checked in every stage.
