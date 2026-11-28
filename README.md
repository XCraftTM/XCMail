# XCMail

Nativer Windows-Client für **Gmail, Google Kalender und Google Kontakte**, gebaut mit **Tauri v2, Rust, React, TypeScript und Microsoft Fluent UI 9**.

**Website:** [xcmail.xcrafttm.dev](https://xcmail.xcrafttm.dev) · **Datenschutz:** [xcmail.xcrafttm.dev/datenschutz](https://xcmail.xcrafttm.dev/datenschutz)

## Funktionen

- **E-Mail-Konten aller Anbieter** (IMAP/SMTP): GMX, WEB.DE, iCloud, Telekom, Yahoo, Posteo, eigene Server …, Server-Erkennung über DNS
- Mehrere Konten (Google und andere gemischt) mit gemeinsamem Posteingang und Gmail-Kategorien (*Allgemein*, *Werbung*, *Soziale Netzwerke*, *Benachrichtigungen* …)
- **Sofort-Zustellung** über IMAP IDLE: neue E-Mails erscheinen innerhalb von Sekunden, mit Windows-Benachrichtigung
- Verfassen als formatierter Text, **Markdown** oder **HTML**, mit Anhängen (Drag & Drop), eingebetteten Bildern und Signatur pro Konto
- Rückgängig für Archivieren, Löschen und Verschieben; Tastenkürzel; Original-Quelltext jeder E-Mail
- Kalender und Kontakte lesen und bearbeiten
- Start mit Windows (unsichtbar im Tray), Design Hell/Dunkel/System
- **Kein eigener Server:** Die App spricht direkt mit Google, alle Daten werden nur lokal zwischengespeichert

## Architektur

- **Frontend (`src/`)**: React 19 + TypeScript + Fluent UI 9 (`@fluentui/react-components`). E-Mails werden bereinigt in einem sandboxed `<iframe>` angezeigt.
- **Backend (`src-tauri/src/`)**: Rust mit `rusqlite` (SQLite WAL + FTS5), Windows DPAPI für die Tokens, OAuth 2.0 mit PKCE, `lettre` (MIME), `reqwest`, IMAP IDLE über `tokio-rustls`, System-Tray und Windows-Benachrichtigungen.
- **Website (`website/`)**: VitePress, veröffentlicht über GitHub Pages.

## Google-OAuth-Client

XCMail braucht einen Google-OAuth-Client vom Typ **Desktop-App** (Gmail API, Google Calendar API und People API aktiviert). Zwei Wege:

- **Eingebaut (für Release-Builds):** Die JSON aus der Google Cloud Console als `src-tauri/google-client.embedded.json` ablegen oder die Umgebungsvariable `XCMAIL_GOOGLE_CLIENT_JSON` auf sie zeigen lassen. `build.rs` kompiliert sie in die App. Die Datei ist per `.gitignore` ausgeschlossen.
- **Importiert:** Ohne eingebauten Client importiert man die JSON in der App unter *Einstellungen → Konten*.

Bei Desktop-Apps gilt das Client-Secret laut Google nicht als vertraulich, die Anmeldung ist durch PKCE geschützt.

## Entwickeln, Testen & Bauen

```powershell
# Abhängigkeiten
npm install

# Desktop-App im Dev-Modus
npm run tauri dev

# Rust-Tests (DPAPI, MIME, HTML-Bereinigung, SQLite, IMAP-Parser …)
cargo test --manifest-path src-tauri/Cargo.toml

# Release-Build mit MSI- und NSIS-Installer
npm run tauri build

# Website lokal
npm --prefix website install
npm --prefix website run dev
```

## Lizenz

[GNU General Public License v3.0](LICENSE). © 2026 Erik Selesnev (XCraftTM)
