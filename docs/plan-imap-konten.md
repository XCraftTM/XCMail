# Plan: Normale Mail-Konten (IMAP/SMTP) neben Google

**Ziel:** XCMail kann zusätzlich zu Google-Konten (OAuth, unverändert) beliebige Mail-Konten per IMAP/SMTP verbinden: GMX, WEB.DE, T-Online, iCloud, Yahoo, Posteo, mailbox.org, IONOS, eigene Server und auch Google per App-Passwort.

**Grundsatz:** Der Google-Kern bleibt, wie er ist. Gmail-Code wird nicht umgebaut, sondern nur an den Stellen, an denen ein Befehl auf ein Konto wirkt, um eine Weiche ergänzt: Google-Konto → bisheriger Code, IMAP-Konto → neuer Code.

## 1. Datenmodell (gemeinsame Datenbank, kein zweites Schema)

- `accounts` bekommt eine Spalte `kind` (`google` | `imap`). Bestehende Konten werden per Migration zu `google`.
- Neue Tabelle `imap_accounts`: IMAP-Host/Port/Verschlüsselung, SMTP-Host/Port/Verschlüsselung, Benutzername, Anbieter-Preset, Ordner-Zuordnung (welcher Ordner ist Gesendet/Entwürfe/Papierkorb/Spam/Archiv).
- Neue Tabelle `imap_folders`: je Ordner `UIDVALIDITY`, letzter UID, `HIGHESTMODSEQ` (für schnellen Abgleich).
- Das **Passwort** liegt wie die Google-Tokens DPAPI-verschlüsselt im bestehenden Token-Speicher, nie in der Datenbank.
- **Nachrichten** landen in den vorhandenen Tabellen `messages`/`message_labels`. Ordner werden auf die bekannten Label-IDs abgebildet: Posteingang → `INBOX`, Gesendet → `SENT`, Entwürfe → `DRAFT`, Papierkorb → `TRASH`, Spam → `SPAM`, eigene Ordner → `FOLDER:<Name>`. Die Flags `\Seen` und `\Flagged` werden zu `UNREAD` und `STARRED`.
  - Nachrichten-ID: `<Ordner>/<UIDVALIDITY>/<UID>`.
  - Thread-ID aus `References`/`In-Reply-To`/`Message-ID`, damit Antworten wie bei Gmail zu Unterhaltungen gruppiert werden, auch über Posteingang und Gesendet hinweg.
- Dadurch funktionieren Liste, Suche (FTS5), Zähler, Lesen, Darstellung und Rückgängig ohne Änderung.

## 2. Backend (Rust)

- **IMAP-Client:** `async-imap` (tokio) für den Abgleich. Die IDLE-Verbindung aus `imap_idle.rs` wird um Passwort-Anmeldung und beliebige Hosts erweitert, die Sofort-Zustellung gilt dann für alle Konten.
- **MIME-Parser:** `mail-parser` für Betreff, Absender, Text, HTML, Anhänge und eingebettete Bilder.
- **Abgleich pro Ordner:**
  - Ersteinrichtung: die neuesten ~200 Nachrichten aus Posteingang und Gesendet; andere Ordner beim ersten Öffnen.
  - Danach: neue UIDs holen, geänderte Flags (per CONDSTORE `CHANGEDSINCE`, sonst Flag-Abgleich der neuesten Nachrichten), gelöschte Nachrichten per UID-Abgleich entfernen.
  - Bei geänderter `UIDVALIDITY` wird der Ordner neu geladen.
- **Aktionen per Weiche:**
  - gelesen/ungelesen, Stern → `UID STORE` (Flags)
  - Archivieren, Verschieben, Papierkorb → `UID MOVE`, ersatzweise `COPY` + `EXPUNGE`
  - Rückgängig → Zurückverschieben (die neue UID kommt per `COPYUID`/`MOVE`-Antwort)
  - Anhänge, Original-Quelltext, `.eml` speichern → aus der lokal zwischengespeicherten Rohnachricht
- **Senden:** gleicher MIME-Aufbau wie bisher (`lettre`), Versand per **SMTP** (TLS/STARTTLS), danach `APPEND` in den Gesendet-Ordner. Bei Gmail entfällt das, weil Gmail selbst ablegt.
- **Entwürfe:** `APPEND` in den Entwürfe-Ordner.
- **Verbindungstest** beim Hinzufügen: IMAP-Login, Ordnerliste, SMTP-Login, mit verständlichen Fehlermeldungen (falsches Passwort, App-Passwort nötig, Server nicht erreichbar).

## 3. Oberfläche

- **„Konto hinzufügen“-Dialog**: Auswahl Google (OAuth) oder Anbieter-Kachel bzw. „Anderer Anbieter“.
  - Presets füllen die Server automatisch.
  - Für Google, iCloud und Yahoo erklärt eine kurze Anleitung das App-Passwort, mit direktem Link (z. B. `myaccount.google.com/apppasswords`).
  - „Erweitert“ zeigt die Server-Felder; „Verbindung testen“ prüft alles vor dem Speichern.
- **Ordnerleiste**: IMAP-Konten zeigen Posteingang, Markiert, Gesendet, Entwürfe, Archiv, Spam, Papierkorb und eigene Ordner. Die Gmail-Kategorien (Allgemein, Werbung …) gibt es nur bei Google-Konten. Ziehen auf einen Ordner verschiebt, mit Rückgängig-Toast.
- **Kalender und Kontakte**: zeigen nur Google-Konten (vorerst).
- **Einstellungen → Konten**: Kontotyp-Badge, Server-Daten bearbeiten, Passwort ändern.

## 4. Website & Datenschutz

- Datenschutzerklärung: IMAP/SMTP-Konten kommunizieren direkt mit dem Server des jeweiligen Anbieters. Das Passwort wird DPAPI-verschlüsselt nur lokal gespeichert.
- Startseite: „Funktioniert mit Gmail und allen IMAP-Anbietern“.

## 5. Bewusst später

- Kalender/Kontakte für IMAP-Konten (CalDAV/CardDAV)
- Outlook.com/Hotmail (nur mit Microsoft-OAuth möglich, kein Passwort-IMAP mehr)
- POP3

## Reihenfolge

1. Datenmodell + Migration, Kontotyp-Weiche (Gmail-Verhalten unverändert, Tests grün)
2. IMAP-Abgleich + Lesen + Sofort-Zustellung für IMAP
3. Aktionen (Flags, Verschieben, Papierkorb, Rückgängig) + Senden/Entwürfe per SMTP
4. „Konto hinzufügen“-Dialog mit Presets, Anleitungen, Verbindungstest
5. Ordnerleiste für IMAP, Einstellungen, Website/Datenschutz
6. Test mit echten Konten (z. B. GMX und Google per App-Passwort), Release

Jede Stufe endet mit grünen Tests und einem Commit. Gmail-Konten werden in jeder Stufe gegengeprüft.
