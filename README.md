# XCMail

Native Windows client for **Gmail, Google Calendar and Google Contacts** and for mail accounts of any other provider (IMAP/SMTP), built with **Tauri v2, Rust, React, TypeScript and Microsoft Fluent UI 9**. The app is available in English and German (switchable in Settings).

**Website:** [xcmail.xcrafttm.dev](https://xcmail.xcrafttm.dev) · **Privacy Policy:** [xcmail.xcrafttm.dev/datenschutz](https://xcmail.xcrafttm.dev/datenschutz)

## Features

- **Mail accounts of any provider** (IMAP/SMTP): GMX, WEB.DE, iCloud, Telekom, Yahoo, Posteo, your own server …, with server discovery via DNS
- Multiple accounts (Google and other providers mixed) with a unified inbox and Gmail categories (*Primary*, *Promotions*, *Social*, *Updates* …)
- **Instant delivery** via IMAP IDLE: new mail shows up within seconds, with a Windows notification
- Compose as rich text, **Markdown** or **HTML**, with attachments (drag & drop), inline images and a signature per account
- Undo for archive, delete and move; keyboard shortcuts; raw source of every email
- View and edit calendars and contacts (Google accounts)
- Start with Windows (hidden in the tray), light/dark/system theme
- User interface in English and German
- **No XCMail server:** the app talks directly to Google and your mail provider; all data is cached only locally

## Architecture

- **Frontend (`src/`)**: React 19 + TypeScript + Fluent UI 9 (`@fluentui/react-components`). Emails are sanitized and displayed in a sandboxed `<iframe>`.
- **Backend (`src-tauri/src/`)**: Rust with `rusqlite` (SQLite WAL + FTS5), Windows DPAPI for tokens and passwords, OAuth 2.0 with PKCE, `lettre` (MIME), `reqwest`, IMAP (sync and IDLE) over `tokio-rustls`, SMTP, system tray and Windows notifications.
- **Website (`website/`)**: VitePress, published via GitHub Pages.

## Google OAuth client

XCMail needs a Google OAuth client of type **Desktop app** (with the Gmail API, Google Calendar API and People API enabled). There are two ways to provide it:

- **Embedded (for release builds):** Put the JSON from the Google Cloud Console at `src-tauri/google-client.embedded.json`, or point the environment variable `XCMAIL_GOOGLE_CLIENT_JSON` to it. `build.rs` compiles it into the app. The file is excluded via `.gitignore`.
- **Imported:** Without an embedded client, import the JSON in the app under *Settings → Accounts*.

For desktop apps, Google does not consider the client secret confidential; sign-in is protected by PKCE.

## Develop, test & build

```powershell
# Dependencies
npm install

# Desktop app in dev mode
npm run tauri dev

# Rust tests (DPAPI, MIME, HTML sanitizing, SQLite, IMAP parser …)
cargo test --manifest-path src-tauri/Cargo.toml

# IMAP/SMTP end-to-end tests against a local GreenMail server (ignored by default)
# Start GreenMail first:
#   java -Dgreenmail.setup.test.all -Dgreenmail.users=test:secret@localhost -jar greenmail.jar
cargo test --manifest-path src-tauri/Cargo.toml greenmail -- --ignored --test-threads=1

# Release build with MSI and NSIS installers
npm run tauri build

# Website locally
npm --prefix website install
npm --prefix website run dev
```

The GreenMail tests are marked `#[ignore]` because they need a running GreenMail standalone server on localhost (IMAP on port 3143, SMTP on port 3025).

## License

[GNU General Public License v3.0](LICENSE). © 2026 Erik Selesnev (XCraftTM)
