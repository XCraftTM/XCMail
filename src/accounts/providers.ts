import type { ServerConfig } from "../api/tauri";
import { getLang, type Lang } from "../i18n";

/**
 * Server settings of common mail providers, so users only type address and password.
 * Hints explain what each provider wants before a mail program may connect (app passwords,
 * enabling IMAP, separate mail passwords). Names, guides and the "unsupported" text depend on
 * the app language, so the presets are built per language (`getProviders(lang)`).
 */
export interface ProviderPreset {
  id: string;
  name: string;
  /** Address domains that pick this preset automatically. */
  domains: string[];
  imap: ServerConfig;
  smtp: ServerConfig;
  /** The server files sent mail itself (no extra copy in Sent). */
  serverSavesSent?: boolean;
  /** Login is the full address (default) or only the part before "@". */
  usernameIsLocalPart?: boolean;
  /** Short instructions shown above the password field. */
  guide?: {
    title: string;
    steps: string[];
    link?: { label: string; url: string };
    /** The provider requires this (e.g. app password); otherwise it's a tip. */
    required: boolean;
  };
  /** Pasted app passwords often contain spaces ("abcd efgh …"); the server wants them without. */
  stripSpacesFromPassword?: boolean;
  /** Not possible with a password (shown instead of the form). */
  unsupported?: string;
}

const tls = (host: string, port = 993): ServerConfig => ({ host, port, security: "tls" });
const smtpTls = (host: string, port = 465): ServerConfig => ({ host, port, security: "tls" });
const smtpStartTls = (host: string, port = 587): ServerConfig => ({ host, port, security: "startTls" });

function buildProviders(lang: Lang): ProviderPreset[] {
  const L = <T>(de: T, en: T): T => (lang === "de" ? de : en);
  return [
    {
      id: "gmail",
      name: L("Google (App-Passwort)", "Google (app password)"),
      domains: ["gmail.com", "googlemail.com"],
      imap: tls("imap.gmail.com"),
      smtp: smtpTls("smtp.gmail.com"),
      serverSavesSent: true,
      stripSpacesFromPassword: true,
      guide: {
        title: L("Google verlangt ein App-Passwort", "Google requires an app password"),
        required: true,
        steps: L(
          [
            "Im Google-Konto muss die Bestätigung in zwei Schritten aktiv sein.",
            "Unter „App-Passwörter“ einen Namen eingeben (z. B. XCMail) und auf „Erstellen“ klicken.",
            "Das angezeigte 16-stellige Passwort unten eintragen (Leerzeichen sind egal).",
          ],
          [
            "2-Step Verification must be turned on in your Google Account.",
            "Under “App passwords”, enter a name (e.g. XCMail) and click “Create”.",
            "Enter the 16-character password it shows below (spaces don't matter).",
          ]
        ),
        link: { label: L("App-Passwort erstellen", "Create app password"), url: "https://myaccount.google.com/apppasswords" },
      },
    },
    {
      id: "gmx",
      name: "GMX",
      domains: ["gmx.de", "gmx.net", "gmx.at", "gmx.ch"],
      imap: tls("imap.gmx.net"),
      smtp: smtpTls("mail.gmx.net"),
      guide: {
        title: L("IMAP einmalig bei GMX erlauben", "Allow IMAP at GMX (once)"),
        required: true,
        steps: L(
          [
            "Im GMX-Postfach: Einstellungen → POP3/IMAP Abruf.",
            "„E-Mails über externe Programme senden und empfangen“ aktivieren und speichern.",
            "Unten das normale GMX-Passwort eintragen (bei aktivierter Zwei-Faktor-Authentifizierung ein anwendungsspezifisches Passwort).",
          ],
          [
            "In your GMX mailbox: Einstellungen (Settings) → POP3/IMAP Abruf.",
            "Turn on “E-Mails über externe Programme senden und empfangen” (send and receive emails via external programs) and save.",
            "Enter your normal GMX password below (with two-factor authentication turned on, an app-specific password).",
          ]
        ),
        link: { label: L("GMX öffnen", "Open GMX"), url: "https://www.gmx.net/" },
      },
    },
    {
      id: "webde",
      name: "WEB.DE",
      domains: ["web.de"],
      imap: tls("imap.web.de"),
      smtp: smtpStartTls("smtp.web.de"),
      guide: {
        title: L("IMAP einmalig bei WEB.DE erlauben", "Allow IMAP at WEB.DE (once)"),
        required: true,
        steps: L(
          [
            "Im WEB.DE-Postfach: Einstellungen → POP3/IMAP Abruf.",
            "„E-Mails über externe Programme senden und empfangen“ aktivieren und speichern.",
            "Unten das normale WEB.DE-Passwort eintragen (bei aktivierter Zwei-Faktor-Authentifizierung ein anwendungsspezifisches Passwort).",
          ],
          [
            "In your WEB.DE mailbox: Einstellungen (Settings) → POP3/IMAP Abruf.",
            "Turn on “E-Mails über externe Programme senden und empfangen” (send and receive emails via external programs) and save.",
            "Enter your normal WEB.DE password below (with two-factor authentication turned on, an app-specific password).",
          ]
        ),
        link: { label: L("WEB.DE öffnen", "Open WEB.DE"), url: "https://web.de/" },
      },
    },
    {
      id: "tonline",
      name: "Telekom (t-online.de)",
      domains: ["t-online.de", "magenta.de"],
      imap: tls("secureimap.t-online.de"),
      smtp: smtpTls("securesmtp.t-online.de"),
      guide: {
        title: L("Telekom verlangt ein eigenes E-Mail-Passwort", "Telekom requires a separate email password"),
        required: true,
        steps: L(
          [
            "Im E-Mail Center der Telekom: Einstellungen → Passwörter → E-Mail-Passwort.",
            "Ein E-Mail-Passwort festlegen (nicht das Passwort des Telekom-Logins).",
            "Dieses E-Mail-Passwort unten eintragen.",
          ],
          [
            "In the Telekom E-Mail Center: Einstellungen → Passwörter → E-Mail-Passwort (Settings → Passwords → Email password).",
            "Set an email password (not the password of your Telekom login).",
            "Enter this email password below.",
          ]
        ),
        link: { label: L("E-Mail Center öffnen", "Open E-Mail Center"), url: "https://email.t-online.de/" },
      },
    },
    {
      id: "icloud",
      name: "iCloud",
      domains: ["icloud.com", "me.com", "mac.com"],
      imap: tls("imap.mail.me.com"),
      smtp: smtpStartTls("smtp.mail.me.com"),
      stripSpacesFromPassword: true,
      guide: {
        title: L("Apple verlangt ein app-spezifisches Passwort", "Apple requires an app-specific password"),
        required: true,
        steps: L(
          [
            "Beim Apple Account anmelden: Anmelden und Sicherheit → App-spezifische Passwörter.",
            "Ein neues Passwort für „XCMail“ erstellen.",
            "Unten die iCloud-Adresse und dieses Passwort eintragen.",
          ],
          [
            "Sign in to your Apple Account: Sign-In and Security → App-Specific Passwords.",
            "Create a new password for “XCMail”.",
            "Enter your iCloud address and this password below.",
          ]
        ),
        link: { label: L("Apple Account öffnen", "Open Apple Account"), url: "https://account.apple.com/" },
      },
    },
    {
      id: "yahoo",
      name: "Yahoo",
      domains: ["yahoo.com", "yahoo.de", "ymail.com", "rocketmail.com"],
      imap: tls("imap.mail.yahoo.com"),
      smtp: smtpTls("smtp.mail.yahoo.com"),
      stripSpacesFromPassword: true,
      guide: {
        title: L("Yahoo verlangt ein App-Passwort", "Yahoo requires an app password"),
        required: true,
        steps: L(
          [
            "In den Yahoo-Kontoeinstellungen: Kontosicherheit → App-Passwort erstellen.",
            "Einen Namen eingeben (z. B. XCMail) und das Passwort erzeugen lassen.",
            "Dieses Passwort unten eintragen.",
          ],
          [
            "In your Yahoo account settings: Account security → Generate app password.",
            "Enter a name (e.g. XCMail) and let Yahoo generate the password.",
            "Enter this password below.",
          ]
        ),
        link: {
          label: L("Kontosicherheit öffnen", "Open account security"),
          url: "https://login.yahoo.com/account/security",
        },
      },
    },
    {
      id: "posteo",
      name: "Posteo",
      domains: ["posteo.de", "posteo.net", "posteo.org", "posteo.eu", "posteo.at", "posteo.ch"],
      imap: tls("posteo.de"),
      smtp: smtpTls("posteo.de"),
    },
    {
      id: "mailboxorg",
      name: "mailbox.org",
      domains: ["mailbox.org"],
      imap: tls("imap.mailbox.org"),
      smtp: smtpTls("smtp.mailbox.org"),
    },
    {
      id: "ionos",
      name: "IONOS",
      domains: ["ionos.de", "online.de"],
      imap: tls("imap.ionos.de"),
      smtp: smtpTls("smtp.ionos.de"),
    },
    {
      id: "outlook",
      name: "Outlook.com / Hotmail",
      domains: ["outlook.com", "outlook.de", "hotmail.com", "hotmail.de", "live.com", "live.de", "msn.com"],
      imap: tls("outlook.office365.com"),
      smtp: smtpStartTls("smtp-mail.outlook.com"),
      unsupported: L(
        "Microsoft lässt bei Outlook.com und Hotmail seit Herbst 2024 keine Anmeldung mit Passwort über IMAP mehr zu, nur noch die Microsoft-Anmeldung. Die wird XCMail in einer späteren Version unterstützen.",
        "Since fall 2024, Microsoft no longer allows password sign-in over IMAP for Outlook.com and Hotmail, only Microsoft sign-in. XCMail will support that in a later version."
      ),
    },
  ];
}

export const OTHER_PROVIDER_ID = "other";

function buildOtherProvider(lang: Lang): ProviderPreset {
  return {
    id: OTHER_PROVIDER_ID,
    name: lang === "de" ? "Anderer Anbieter" : "Other provider",
    domains: [],
    imap: tls(""),
    smtp: smtpTls(""),
  };
}

const cache: Partial<Record<Lang, { providers: ProviderPreset[]; other: ProviderPreset }>> = {};

function presets(lang: Lang) {
  return (cache[lang] ??= { providers: buildProviders(lang), other: buildOtherProvider(lang) });
}

/** The known providers, with texts in the given language (default: the current app language). */
export function getProviders(lang: Lang = getLang()): ProviderPreset[] {
  return presets(lang).providers;
}

/** "Anderer Anbieter": servers entered by hand (or found via DNS). */
export function getOtherProvider(lang: Lang = getLang()): ProviderPreset {
  return presets(lang).other;
}

/** The preset with this id, or "Anderer Anbieter" when there is none. */
export function presetById(id: string | null | undefined, lang: Lang = getLang()): ProviderPreset {
  return getProviders(lang).find((p) => p.id === id) ?? getOtherProvider(lang);
}

/** The preset for an address's domain, if any. */
export function providerForEmail(email: string, lang: Lang = getLang()): ProviderPreset | undefined {
  const domain = email.trim().toLowerCase().split("@")[1];
  if (!domain) return undefined;
  return getProviders(lang).find((p) => p.domains.includes(domain));
}
