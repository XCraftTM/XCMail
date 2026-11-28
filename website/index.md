---
layout: home

hero:
  name: XCMail
  text: Mail, calendar and contacts for Windows
  tagline: A free desktop client for Gmail, Google Calendar and Google Contacts and for mail accounts of every other provider, in one fast, native app with multiple accounts side by side. Available in English and German.
  actions:
    - theme: brand
      text: Download
      link: https://github.com/XCraftTM/XCMail/releases/latest
    - theme: alt
      text: How XCMail uses your data
      link: "#google-data"
    - theme: alt
      text: Privacy Policy
      link: /datenschutz
    - theme: alt
      text: Source code on GitHub
      link: https://github.com/XCraftTM/XCMail

features:
  - title: Mail
    details: Read, write, reply, forward, archive and move between categories. Compose as rich text, Markdown or HTML, with attachments and inline images.
  - title: Instant delivery
    details: New mail shows up within seconds, with a Windows notification, even while XCMail runs in the system tray.
  - title: Calendar
    details: View, create, edit and delete events in all your Google calendars.
  - title: Contacts
    details: Search and edit your Google contacts and write to them directly.
  - title: All providers
    details: Besides Google, also GMX, WEB.DE, iCloud, Telekom, Yahoo, Posteo and any other provider with IMAP. XCMail finds your domain's servers by itself and explains where an app password is needed.
  - title: Multiple accounts
    details: As many accounts as you like with a unified inbox, Google and other providers mixed.
  - title: Local and private
    details: No XCMail server, no advertising, no analytics. Your data lives only with your provider and on your computer.
  - title: Open source
    details: The complete source code is available on GitHub under the GPL-3.0. Anyone can verify what the app does with your data.
    link: https://github.com/XCraftTM/XCMail
    linkText: View source code
---

<div class="vp-doc" style="max-width: 1152px; margin: 0 auto; padding: 48px 24px 0;">

## How XCMail uses your Google data {#google-data}

<span id="google-daten"></span>

XCMail signs in to your Google account through Google's official sign-in (OAuth). XCMail never sees your password. The app only accesses what it needs for its features:

| Permission | What XCMail needs it for |
| --- | --- |
| Gmail (read, send, modify, delete) | Show your mailbox, send mail, save drafts, archive and move messages, mark them as read and move them to trash. |
| Full Gmail access (IMAP) | Instant delivery only: XCMail keeps a connection to `imap.gmail.com` open so Gmail reports new mail immediately. |
| Google Calendar | View, create, edit and delete events. |
| Google Contacts | View and edit contacts and suggest them as recipients while writing. |
| Name, email address, profile picture | Show the connected account in the app. |

::: tip Your data stays with you
Data is transferred directly between your computer and Google and cached only locally on your computer. The developer of XCMail never receives any of your data. It is not sold, not used for advertising and not used to train AI models. See the [Privacy Policy](/datenschutz) for details.
:::

## Download

XCMail runs on Windows 10 and 11 (64-bit). The app is available in English and German; you can switch the language in Settings.

**[Download the latest version](https://github.com/XCraftTM/XCMail/releases/latest)** and pick the file `XCMail_…_x64_en-US.msi`. Installed versions then update themselves from within the app (Settings → General → Updates).

::: info Installation note
The installer is not yet signed with a code signing certificate. Windows SmartScreen therefore shows “Windows protected your PC” on first launch. Click “More info” → “Run anyway” to install XCMail. The updates themselves are cryptographically signed and verified before installation.
:::

</div>
