---
title: Datenschutzerklärung
outline: [2, 2]
---

# Datenschutzerklärung

Für die Windows-App „XCMail“ · Stand: 28. November 2026 · [English version below](#english)

## 1. Kurz zusammengefasst

- XCMail ist eine Desktop-App für Windows. Sie verbindet sich direkt mit deinem Google-Konto oder mit den Servern deines E-Mail-Anbieters.
- Es gibt **keinen XCMail-Server**. Deine E-Mails, Termine und Kontakte gehen nur zwischen deinem PC und Google hin und her und werden nur auf deinem PC zwischengespeichert.
- Der Entwickler erhält, sieht und speichert **keine** deiner Daten. Es gibt keine Werbung, kein Tracking und keine Nutzungsstatistik.
- Daten aus Google-Diensten werden nicht verkauft, nicht weitergegeben, nicht für Werbung und nicht zum Trainieren von KI-Modellen verwendet.
- Der Quellcode ist [öffentlich auf GitHub](https://github.com/XCraftTM/XCMail), alle Angaben hier lassen sich dort nachprüfen.

## 2. Verantwortlicher {#kontakt}

Erik Selesnev<br>
Max-Peschel-Str. 27<br>
86633 Neuburg an der Donau<br>
Bayern, Deutschland<br>
E-Mail: [erikselesnev31@gmail.com](mailto:erikselesnev31@gmail.com)

## 3. Welche Google-Daten XCMail verwendet und wofür

Beim Verbinden eines Kontos meldest du dich über die offizielle Google-Anmeldung (OAuth 2.0) an. XCMail sieht dein Passwort nicht. Google zeigt dir vorher, welche Berechtigungen die App anfragt. XCMail nutzt sie ausschließlich für die folgenden Funktionen, die du in der App direkt verwendest:

| Berechtigung (Scope) | Daten | Verwendung |
| --- | --- | --- |
| `gmail.modify` | E-Mails, Anhänge, Labels, Entwürfe | Postfach anzeigen und durchsuchen, E-Mails senden und als Entwurf speichern, archivieren, in Kategorien verschieben, als gelesen markieren, in den Papierkorb legen. |
| `https://mail.google.com/` | Postfach über IMAP | Nur für die Sofort-Zustellung: Eine Verbindung zu `imap.gmail.com` wartet darauf, dass Gmail neue E-Mails meldet. Über diese Verbindung werden keine Inhalte geladen. |
| `calendar` | Kalender und Termine | Termine anzeigen, anlegen, ändern und löschen. |
| `contacts` | Kontakte | Kontakte anzeigen und bearbeiten, Empfänger beim Schreiben vorschlagen. |
| `openid`, `email`, `profile` | Name, E-Mail-Adresse, Profilbild | Das verbundene Konto in der App anzeigen und unterscheiden. |

## 3a. E-Mail-Konten anderer Anbieter (IMAP/SMTP)

Neben Google-Konten kannst du E-Mail-Konten anderer Anbieter verbinden, z. B. GMX, WEB.DE, iCloud oder deinen eigenen Server. Für diese Konten gilt:

- XCMail verbindet sich mit Benutzername und Passwort (bzw. App-Passwort) **direkt mit den Servern deines Anbieters** (IMAP zum Empfangen, SMTP zum Senden), immer verschlüsselt (TLS). Es gibt keinen Umweg über einen XCMail-Server.
- Das Passwort wird mit der Windows-Datenschutz-API (DPAPI) verschlüsselt auf deinem PC gespeichert und nur an die Server deines Anbieters gesendet.
- E-Mails werden wie bei Google-Konten nur lokal auf deinem PC zwischengespeichert. Für die Verarbeitung auf den Servern gilt die Datenschutzerklärung deines Anbieters.
- Beim Einrichten über „Anderer Anbieter“ sucht XCMail die Server deiner Domain über das DNS (SRV- und MX-Einträge). Dabei erfährt der in Windows eingestellte DNS-Server die Domain deiner Adresse (z. B. `example.de`), nicht die Adresse selbst. Gefundene Server prüft XCMail mit einem kurzen Verbindungsaufbau.

## 4. Speicherung auf deinem PC

Damit die App schnell und auch offline lesbar ist, speichert XCMail eine Kopie deiner E-Mails, Termine und Kontakte lokal im Ordner `%LOCALAPPDATA%\XCMail` deines Windows-Benutzerkontos. Die Anmeldedaten (Zugriffs- und Aktualisierungs-Token) werden mit der Windows-Datenschutz-API (DPAPI) verschlüsselt und sind nur für dein Windows-Benutzerkonto lesbar. Einstellungen werden ebenfalls in diesem Ordner gespeichert.

Die Daten bleiben gespeichert, solange das Konto in XCMail verbunden ist. **Trennst du ein Konto** (Einstellungen → Konten → Trennen), entfernt XCMail die lokal gespeicherten Daten und Token dieses Kontos. Beim Deinstallieren kannst du den Ordner `%LOCALAPPDATA%\XCMail` zusätzlich löschen. Den Zugriff von XCMail auf dein Google-Konto kannst du jederzeit unter [myaccount.google.com/permissions](https://myaccount.google.com/permissions) widerrufen.

## 5. Weitergabe von Daten

XCMail gibt keine Daten an den Entwickler oder an Dritte weiter. Deine Google-Daten tauscht die App ausschließlich mit Google aus: Gmail API, Google Calendar API, Google People API, Google-Anmeldung und `imap.gmail.com`.

**Updates:** Um nach neuen Versionen zu suchen, ruft XCMail kurz nach dem Start und alle 6 Stunden eine Versionsdatei von GitHub (`github.com`, GitHub Inc.) ab; dabei sieht GitHub deine IP-Adresse. Es werden keine Daten aus deinem Google-Konto übertragen. Ein Update wird nur heruntergeladen, wenn du zustimmst, und vor der Installation auf seine Signatur geprüft. Die automatische Suche lässt sich unter Einstellungen → Allgemein abschalten.

Zwei Funktionen laden auf deinen Wunsch Inhalte aus dem Internet. Beide lassen sich unter Einstellungen → Datenschutz & Daten abschalten:

- **Absender-Logos** (standardmäßig an): Für das Logo eines Absenders fragt XCMail den Favicon-Dienst von Google (`www.google.com`) mit der Domain des Absenders an, zum Beispiel `example.com`. Dabei werden keine E-Mail-Inhalte und keine E-Mail-Adressen übertragen. Abgeschaltet zeigt XCMail Initialen.
- **Externe Bilder in E-Mails** (standardmäßig aus): Lädst du Bilder einer E-Mail nach, ruft XCMail sie von den Servern ab, die der Absender angegeben hat. Diese Server können dabei deine IP-Adresse und den Zeitpunkt sehen. Ohne dein Zutun werden externe Bilder nicht geladen.

Links in E-Mails öffnet XCMail in deinem Standard-Browser.

## 6. Einhaltung der Google-Richtlinien (Limited Use)

Die Nutzung und Übertragung von Informationen, die XCMail über Google-APIs erhält, an andere Apps entspricht der [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), einschließlich der Anforderungen zur eingeschränkten Nutzung (Limited Use). Insbesondere gilt:

- Google-Nutzerdaten werden nur für die oben genannten, für dich sichtbaren Funktionen der App verwendet.
- Sie werden nicht an Dritte übertragen, nicht verkauft und nicht für Werbung verwendet.
- Kein Mensch liest deine Daten. Der Entwickler hat keinen Zugriff darauf, weil sie deinen PC nur in Richtung Google verlassen.
- Sie werden nicht zum Entwickeln, Verbessern oder Trainieren von KI- oder Machine-Learning-Modellen verwendet.

## 7. Sicherheit

Alle Verbindungen zu Google sind mit TLS verschlüsselt. Die Anmeldung verwendet OAuth 2.0 mit PKCE. E-Mails werden vor der Anzeige bereinigt, um aktive Inhalte (Skripte) zu blockieren. Die Token sind per DPAPI verschlüsselt (siehe Abschnitt 4).

## 8. Deine Rechte

Weil der Entwickler keine personenbezogenen Daten von dir verarbeitet, liegen alle Daten bei dir und bei Google. Du kannst sie in XCMail jederzeit löschen (Konto trennen) und den Zugriff bei Google widerrufen. Für Daten in deinem Google-Konto gilt die [Datenschutzerklärung von Google](https://policies.google.com/privacy). Bei Fragen erreichst du den Entwickler unter der in Abschnitt 2 genannten Adresse. Du hast außerdem das Recht, dich bei einer Datenschutz-Aufsichtsbehörde zu beschweren, in Bayern beim [Bayerischen Landesamt für Datenschutzaufsicht](https://www.lda.bayern.de).

## 9. Diese Website

Diese Website wird über GitHub Pages (GitHub Inc., USA) ausgeliefert. Beim Aufruf verarbeitet GitHub technisch notwendige Daten wie deine IP-Adresse in Server-Logs, siehe die [Datenschutzerklärung von GitHub](https://docs.github.com/de/site-policy/privacy-policies/github-general-privacy-statement). Die Website setzt keine Cookies und verwendet keine Analyse- oder Tracking-Dienste.

## 10. Kinder

XCMail richtet sich nicht an Kinder unter 16 Jahren.

## 11. Änderungen

Ändert sich, wie XCMail Daten verwendet, wird diese Seite vorher aktualisiert und das Datum oben angepasst.

---

# Privacy Policy (English) {#english}

For the Windows app “XCMail” · Last updated: November 28, 2026

## Summary {#en-summary}

- XCMail is a desktop app for Windows that connects directly to your Google account or your mail provider's servers.
- There is **no XCMail server**. Your mail, events and contacts travel only between your computer and Google and are cached only on your computer.
- The developer does **not** receive, see or store any of your data. There is no advertising, no tracking and no analytics.
- Google user data is never sold, shared, used for advertising or used to train AI models.
- The source code is [public on GitHub](https://github.com/XCraftTM/XCMail), so everything stated here can be verified.

## Controller {#en-controller}

Erik Selesnev, Max-Peschel-Str. 27, 86633 Neuburg an der Donau, Bavaria, Germany · [erikselesnev31@gmail.com](mailto:erikselesnev31@gmail.com)

## Google data XCMail uses, and why {#en-scopes}

You sign in through Google's official OAuth 2.0 consent screen; XCMail never sees your password. The requested permissions are used only for these user-facing features:

| Scope | Data | Use |
| --- | --- | --- |
| `gmail.modify` | Messages, attachments, labels, drafts | Show and search your mailbox, send mail, save drafts, archive, move between categories, mark as read, trash. |
| `https://mail.google.com/` | Mailbox via IMAP | Instant delivery only: an IMAP IDLE connection to `imap.gmail.com` waits for Gmail to report new mail. No content is downloaded over it. |
| `calendar` | Calendars and events | View, create, edit and delete events. |
| `contacts` | Contacts | View and edit contacts, suggest recipients while writing. |
| `openid`, `email`, `profile` | Name, email address, profile picture | Show which account is connected. |

## Mail accounts of other providers (IMAP/SMTP) {#en-imap}

Besides Google accounts you can connect mail accounts of other providers (GMX, iCloud, your own server, …). XCMail connects with your username and (app) password directly to your provider's servers over TLS (IMAP to receive, SMTP to send); there is no XCMail server in between. The password is stored encrypted with DPAPI on your computer and sent only to your provider's servers. Mail is cached only on your computer; your provider's privacy policy applies to its servers. When you set up "other provider", XCMail looks up your domain's mail servers via DNS (SRV and MX records), so the DNS server configured in Windows sees your domain (e.g. `example.de`), not your address, and briefly connects to the servers it finds to check them.

## Storage on your computer {#en-storage}

XCMail keeps a local copy of your mail, events and contacts in `%LOCALAPPDATA%\XCMail` so the app is fast and readable offline. OAuth tokens are encrypted with the Windows Data Protection API (DPAPI). Data stays as long as the account is connected; disconnecting an account (Settings → Accounts → Disconnect) deletes its local data and tokens. You can revoke XCMail's access at any time at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

## Sharing {#en-sharing}

XCMail does not share data with the developer or any third party. Your Google data is exchanged only with Google (Gmail API, Google Calendar API, Google People API, Google Sign-In and `imap.gmail.com`).

**Updates:** To look for new versions, XCMail fetches a version file from GitHub (`github.com`, GitHub Inc.) shortly after start and every 6 hours; GitHub sees your IP address. No Google account data is sent. Updates are only downloaded with your consent and their signature is verified before installation. Automatic checks can be turned off in Settings → General.

Two optional features fetch content from the internet and can be turned off in Settings → Privacy & data:

- **Sender logos** (on by default) send the sender's domain name (e.g. `example.com`) to Google's favicon service. No message content or email addresses are sent.
- **Remote images in emails** (off by default) are loaded from the sender's servers only when you choose to; those servers can see your IP address.

## Limited Use disclosure {#en-limited-use}

XCMail's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. Google user data is used only to provide the user-facing features described above. It is not transferred to third parties, not used for advertising, not read by humans, and not used to develop, improve or train generalized AI or machine-learning models.

## Security {#en-security}

All connections to Google use TLS. Sign-in uses OAuth 2.0 with PKCE. Email HTML is sanitized before display to block active content. Tokens are encrypted with DPAPI.

## Your rights, this website, children, changes {#en-other}

All data stays with you and with Google: you can delete it in XCMail (disconnect the account) and revoke access at Google at any time. This website is served by GitHub Pages, sets no cookies and uses no analytics. XCMail is not directed at children under 16. If the way XCMail uses data changes, this page is updated first and the date above is changed.
