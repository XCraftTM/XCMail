---
layout: home

hero:
  name: XCMail
  text: E-Mail, Kalender und Kontakte für Windows
  tagline: Ein kostenloser Desktop-Client für Gmail, Google Kalender und Google Kontakte und für E-Mail-Konten aller anderen Anbieter, in einer schnellen, nativen App mit mehreren Konten nebeneinander.
  actions:
    - theme: brand
      text: Herunterladen
      link: https://github.com/XCraftTM/XCMail/releases/latest
    - theme: alt
      text: Wie XCMail deine Daten verwendet
      link: "#google-daten"
    - theme: alt
      text: Datenschutzerklärung
      link: /datenschutz
    - theme: alt
      text: Quellcode auf GitHub
      link: https://github.com/XCraftTM/XCMail

features:
  - title: E-Mail
    details: Lesen, schreiben, antworten, weiterleiten, archivieren und in Kategorien verschieben. Verfassen als formatierter Text, Markdown oder HTML, mit Anhängen und eingebetteten Bildern.
  - title: Sofort-Zustellung
    details: Neue E-Mails erscheinen innerhalb von Sekunden, mit Windows-Benachrichtigung, auch wenn XCMail im System-Tray läuft.
  - title: Kalender
    details: Termine aller Google Kalender ansehen, anlegen, ändern und löschen.
  - title: Kontakte
    details: Google Kontakte durchsuchen, bearbeiten und direkt anschreiben.
  - title: Alle Anbieter
    details: Neben Google auch GMX, WEB.DE, iCloud, Telekom, Yahoo, Posteo und jeder andere Anbieter mit IMAP. XCMail findet die Server deiner Domain selbst und erklärt, wo ein App-Passwort nötig ist.
  - title: Mehrere Konten
    details: Beliebig viele Konten mit gemeinsamem Posteingang, Google und andere Anbieter gemischt.
  - title: Lokal und privat
    details: Kein eigener Server, keine Werbung, keine Analyse. Deine Daten liegen nur bei Google und auf deinem PC.
  - title: Open Source
    details: Der komplette Quellcode ist unter der GPL-3.0 auf GitHub einsehbar. Jeder kann nachprüfen, was die App mit deinen Daten macht.
    link: https://github.com/XCraftTM/XCMail
    linkText: Zum Quellcode
---

<div class="vp-doc" style="max-width: 1152px; margin: 0 auto; padding: 48px 24px 0;">

## Wie XCMail deine Google-Daten verwendet {#google-daten}

XCMail meldet sich über die offizielle Google-Anmeldung (OAuth) an deinem Google-Konto an. Dein Passwort sieht XCMail nie. Die App greift nur auf das zu, was sie für ihre Funktionen braucht:

| Berechtigung | Wofür XCMail sie braucht |
| --- | --- |
| Gmail (lesen, senden, ändern, löschen) | Dein Postfach anzeigen, E-Mails senden, Entwürfe speichern, E-Mails archivieren, verschieben, als gelesen markieren und in den Papierkorb legen. |
| Vollzugriff auf Gmail (IMAP) | Nur für die Sofort-Zustellung: XCMail hält eine Verbindung zu `imap.gmail.com` offen, damit Gmail neue E-Mails sofort meldet. |
| Google Kalender | Termine anzeigen, anlegen, ändern und löschen. |
| Google Kontakte | Kontakte anzeigen, bearbeiten und beim Schreiben als Empfänger vorschlagen. |
| Name, E-Mail-Adresse, Profilbild | Das verbundene Konto in der App anzeigen. |

::: tip Deine Daten bleiben bei dir
Die Daten werden direkt zwischen deinem PC und Google übertragen und nur lokal auf deinem PC zwischengespeichert. Der Entwickler von XCMail erhält keine deiner Daten. Sie werden nicht verkauft, nicht für Werbung und nicht zum Trainieren von KI-Modellen verwendet. Einzelheiten stehen in der [Datenschutzerklärung](/datenschutz).
:::

## Download

XCMail läuft unter Windows 10 und 11 (64 Bit).

**[Neueste Version herunterladen](https://github.com/XCraftTM/XCMail/releases/latest)**: dort die Datei `XCMail_…_x64_en-US.msi` wählen. Installierte Versionen aktualisieren sich danach über die App selbst (Einstellungen → Allgemein → Updates).

::: info Hinweis zur Installation
Der Installer ist noch nicht mit einem Code-Signing-Zertifikat signiert. Windows SmartScreen zeigt deshalb beim ersten Start „Der Computer wurde durch Windows geschützt“. Über „Weitere Informationen“ → „Trotzdem ausführen“ lässt sich XCMail installieren. Die Updates selbst sind kryptografisch signiert und werden vor der Installation geprüft.
:::

## In English {#english}

XCMail is a free desktop client for Windows 10 and 11 for Gmail, Google Calendar and Google Contacts and for mail accounts of any other provider (IMAP/SMTP), with multiple accounts side by side. It signs in with Google OAuth and talks directly to Google's APIs. Mail, events and contacts are cached only on your own computer. There is no XCMail server: the developer never receives your data, and it is not sold, used for advertising or used to train AI models. See the [privacy policy](/datenschutz#english) for details.

</div>
