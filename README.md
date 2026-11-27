# XCMail

Nativer Windows-11-Client für **Gmail, Google Calendar und Google Contacts** – gebaut mit **Tauri v2, Rust, React, TypeScript und Microsoft Fluent UI 9**.

## Architektur

- **Frontend (`src/`)**: React 19 + TypeScript + **Microsoft Fluent UI 9** (`@fluentui/react-components`).
  - 3-Spalten-Desktop-Layout wie New Outlook kombiniert mit Gmail-Kategorien (*Alle Posteingänge*, *Allgemein*, *Werbung*, *Soziale Netzwerke*, *Benachrichtigungen*, *Markiert*, *Wichtig*, *Gesendet*, *Entwürfe*, *Alle E-Mails*, *Papierkorb*).
  - Datums-Gruppierung (*Heute / Gestern / Diese Woche / Älter*), runde Absender-Avatare, Inline-Sterne, Hover-Aktionen und Gmail-artiger Account-Switcher mit Profilbild & Ungelesen-Zähler.
  - Lesbare HTML-Mails in sandboxed `<iframe>` auf weißer Lesefläche (mit optionalem Dark-Toggle) und 1-Klick-Freigabe für externe Bilder.
- **Backend (`src-tauri/src/`)**: Rust mit `rusqlite` (SQLite WAL + FTS5), Windows DPAPI (`CryptProtectData`), OAuth 2.0 PKCE, `lettre` (MIME), `reqwest`, System-Tray & Windows-11-Benachrichtigungen.

## Entwickeln, Testen & Bauen

```powershell
# Frontend bauen
npm run build

# Rust Unit-Tests (DPAPI, MIME, HTML-Sanitizer, SQLite FTS5 & Unified Inbox)
cargo test --manifest-path src-tauri/Cargo.toml

# Desktop-App im Dev-Modus starten
npm run tauri dev

# Release-Build erstellen
npm run tauri build
```
