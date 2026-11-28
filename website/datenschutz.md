---
title: Privacy Policy
outline: [2, 2]
---

# Privacy Policy {#english}

For the Windows app “XCMail” · Last updated: November 28, 2026

## 1. Summary

- XCMail is a desktop app for Windows. It connects directly to your Google account or to your mail provider's servers.
- There is **no XCMail server**. Your mail, events and contacts travel only between your computer and Google and are cached only on your computer.
- The developer does **not** receive, see or store any of your data. There is no advertising, no tracking and no usage analytics.
- Data from Google services is never sold, never shared, never used for advertising and never used to train AI models.
- The source code is [public on GitHub](https://github.com/XCraftTM/XCMail), so everything stated here can be verified there.

## 2. Controller {#contact}

<span id="kontakt"></span>

Erik Selesnev<br>
Max-Peschel-Str. 27<br>
86633 Neuburg an der Donau<br>
Bavaria, Germany<br>
Email: [erikselesnev31@gmail.com](mailto:erikselesnev31@gmail.com)

## 3. Google data XCMail uses, and why

When you connect an account, you sign in through Google's official sign-in (OAuth 2.0). XCMail never sees your password. Before you agree, Google shows you which permissions the app requests. XCMail uses them exclusively for the following features, which you use directly in the app:

| Permission (scope) | Data | Use |
| --- | --- | --- |
| `gmail.modify` | Messages, attachments, labels, drafts | Show and search your mailbox, send mail and save drafts, archive, move between categories, mark as read, move to trash. |
| `https://mail.google.com/` | Mailbox via IMAP | Instant delivery only: an IMAP IDLE connection to `imap.gmail.com` waits for Gmail to report new mail. No content is downloaded over this connection. |
| `calendar` | Calendars and events | View, create, edit and delete events. |
| `contacts` | Contacts | View and edit contacts, suggest recipients while writing. |
| `openid`, `email`, `profile` | Name, email address, profile picture | Show and distinguish the connected accounts in the app. |

## 3a. Mail accounts of other providers (IMAP/SMTP)

Besides Google accounts, you can connect mail accounts of other providers, for example GMX, WEB.DE, iCloud or your own server. For these accounts:

- XCMail connects with your username and password (or app password) **directly to your provider's servers** (IMAP to receive, SMTP to send), always encrypted (TLS). There is no detour through an XCMail server.
- The password is stored on your computer, encrypted with the Windows Data Protection API (DPAPI), and is sent only to your provider's servers.
- As with Google accounts, mail is cached only locally on your computer. Your provider's privacy policy applies to the processing on its servers.
- When you set up an account via “Other provider”, XCMail looks up your domain's mail servers via DNS (SRV and MX records). In doing so, the DNS server configured in Windows learns the domain of your address (e.g. `example.de`), not the address itself. XCMail checks the servers it finds by briefly connecting to them.

## 4. Storage on your computer

So that the app is fast and readable offline, XCMail keeps a copy of your mail, events and contacts locally in the folder `%LOCALAPPDATA%\XCMail` of your Windows user account. The sign-in credentials (access and refresh tokens) are encrypted with the Windows Data Protection API (DPAPI) and can only be read by your Windows user account. Settings are stored in this folder as well.

The data stays stored as long as the account is connected in XCMail. **If you disconnect an account** (Settings → Accounts → Disconnect), XCMail deletes the locally stored data and tokens of that account. When uninstalling, you can additionally delete the folder `%LOCALAPPDATA%\XCMail`. You can revoke XCMail's access to your Google account at any time at [myaccount.google.com/permissions](https://myaccount.google.com/permissions).

## 5. Sharing of data

XCMail does not share any data with the developer or with third parties. The app exchanges your Google data exclusively with Google: Gmail API, Google Calendar API, Google People API, Google Sign-In and `imap.gmail.com`.

**Updates:** To look for new versions, XCMail fetches a version file from GitHub (`github.com`, GitHub Inc.) shortly after start and every 6 hours; GitHub sees your IP address in the process. No data from your Google account is transmitted. An update is only downloaded if you agree, and its signature is verified before installation. Automatic update checks can be turned off in Settings → General.

Two features load content from the internet at your request. Both can be turned off in Settings → Privacy & data:

- **Sender logos** (on by default): To show a sender's logo, XCMail queries Google's favicon service (`www.google.com`) with the sender's domain, for example `example.com`. No message content and no email addresses are transmitted. When turned off, XCMail shows initials instead.
- **Remote images in emails** (off by default): If you choose to load the images of an email, XCMail fetches them from the servers specified by the sender. Those servers can see your IP address and the time of access. Remote images are never loaded without your action.

XCMail opens links in emails in your default browser.

## 6. Compliance with Google's policies (Limited Use)

XCMail's use and transfer to any other app of information received from Google APIs will adhere to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. In particular:

- Google user data is used only to provide the user-facing features of the app described above.
- It is not transferred to third parties, not sold and not used for advertising.
- No human reads your data. The developer has no access to it, because it leaves your computer only in the direction of Google.
- It is not used to develop, improve or train generalized AI or machine-learning models.

## 7. Security

All connections to Google are encrypted with TLS. Sign-in uses OAuth 2.0 with PKCE. Emails are sanitized before display to block active content (scripts). Tokens are encrypted with DPAPI (see section 4).

## 8. Your rights

Because the developer does not process any of your personal data, all data stays with you and with Google. You can delete it in XCMail at any time (disconnect the account) and revoke access at Google. [Google's privacy policy](https://policies.google.com/privacy) applies to data in your Google account. If you have questions, you can reach the developer at the address given in section 2. You also have the right to lodge a complaint with a data protection supervisory authority; in Bavaria this is the [Bayerisches Landesamt für Datenschutzaufsicht](https://www.lda.bayern.de) (Bavarian Data Protection Authority).

## 9. This website

This website is served via GitHub Pages (GitHub Inc., USA). When you visit it, GitHub processes technically necessary data such as your IP address in server logs; see [GitHub's privacy statement](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement). The website sets no cookies and uses no analytics or tracking services.

## 10. Children

XCMail is not directed at children under 16.

## 11. Changes

If the way XCMail uses data changes, this page is updated beforehand and the date at the top is adjusted.
