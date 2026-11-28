import type { ServerConfig } from "../api/tauri";

/**
 * Server settings of common mail providers, so users only type address and password.
 * Hints explain what each provider wants before a mail program may connect (app passwords,
 * enabling IMAP, separate mail passwords).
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

export const PROVIDERS: ProviderPreset[] = [
  {
    id: "gmail",
    name: "Google (App-Passwort)",
    domains: ["gmail.com", "googlemail.com"],
    imap: tls("imap.gmail.com"),
    smtp: smtpTls("smtp.gmail.com"),
    serverSavesSent: true,
    stripSpacesFromPassword: true,
    guide: {
      title: "Google verlangt ein App-Passwort",
      required: true,
      steps: [
        "Im Google-Konto muss die Bestätigung in zwei Schritten aktiv sein.",
        "Unter „App-Passwörter“ einen Namen eingeben (z. B. XCMail) und auf „Erstellen“ klicken.",
        "Das angezeigte 16-stellige Passwort unten eintragen (Leerzeichen sind egal).",
      ],
      link: { label: "App-Passwort erstellen", url: "https://myaccount.google.com/apppasswords" },
    },
  },
  {
    id: "gmx",
    name: "GMX",
    domains: ["gmx.de", "gmx.net", "gmx.at", "gmx.ch"],
    imap: tls("imap.gmx.net"),
    smtp: smtpTls("mail.gmx.net"),
    guide: {
      title: "IMAP einmalig bei GMX erlauben",
      required: true,
      steps: [
        "Im GMX-Postfach: Einstellungen → POP3/IMAP Abruf.",
        "„E-Mails über externe Programme senden und empfangen“ aktivieren und speichern.",
        "Unten das normale GMX-Passwort eintragen (bei aktivierter Zwei-Faktor-Authentifizierung ein anwendungsspezifisches Passwort).",
      ],
      link: { label: "GMX öffnen", url: "https://www.gmx.net/" },
    },
  },
  {
    id: "webde",
    name: "WEB.DE",
    domains: ["web.de"],
    imap: tls("imap.web.de"),
    smtp: smtpStartTls("smtp.web.de"),
    guide: {
      title: "IMAP einmalig bei WEB.DE erlauben",
      required: true,
      steps: [
        "Im WEB.DE-Postfach: Einstellungen → POP3/IMAP Abruf.",
        "„E-Mails über externe Programme senden und empfangen“ aktivieren und speichern.",
        "Unten das normale WEB.DE-Passwort eintragen (bei aktivierter Zwei-Faktor-Authentifizierung ein anwendungsspezifisches Passwort).",
      ],
      link: { label: "WEB.DE öffnen", url: "https://web.de/" },
    },
  },
  {
    id: "tonline",
    name: "Telekom (t-online.de)",
    domains: ["t-online.de", "magenta.de"],
    imap: tls("secureimap.t-online.de"),
    smtp: smtpTls("securesmtp.t-online.de"),
    guide: {
      title: "Telekom verlangt ein eigenes E-Mail-Passwort",
      required: true,
      steps: [
        "Im E-Mail Center der Telekom: Einstellungen → Passwörter → E-Mail-Passwort.",
        "Ein E-Mail-Passwort festlegen (nicht das Passwort des Telekom-Logins).",
        "Dieses E-Mail-Passwort unten eintragen.",
      ],
      link: { label: "E-Mail Center öffnen", url: "https://email.t-online.de/" },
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
      title: "Apple verlangt ein app-spezifisches Passwort",
      required: true,
      steps: [
        "Beim Apple Account anmelden: Anmelden und Sicherheit → App-spezifische Passwörter.",
        "Ein neues Passwort für „XCMail“ erstellen.",
        "Unten die iCloud-Adresse und dieses Passwort eintragen.",
      ],
      link: { label: "Apple Account öffnen", url: "https://account.apple.com/" },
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
      title: "Yahoo verlangt ein App-Passwort",
      required: true,
      steps: [
        "In den Yahoo-Kontoeinstellungen: Kontosicherheit → App-Passwort erstellen.",
        "Einen Namen eingeben (z. B. XCMail) und das Passwort erzeugen lassen.",
        "Dieses Passwort unten eintragen.",
      ],
      link: { label: "Kontosicherheit öffnen", url: "https://login.yahoo.com/account/security" },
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
    unsupported:
      "Microsoft lässt bei Outlook.com und Hotmail seit Herbst 2024 keine Anmeldung mit Passwort über IMAP mehr zu, nur noch die Microsoft-Anmeldung. Die wird XCMail in einer späteren Version unterstützen.",
  },
];

export const OTHER_PROVIDER: ProviderPreset = {
  id: "other",
  name: "Anderer Anbieter",
  domains: [],
  imap: tls(""),
  smtp: smtpTls(""),
};

/** The preset for an address's domain, if any. */
export function providerForEmail(email: string): ProviderPreset | undefined {
  const domain = email.trim().toLowerCase().split("@")[1];
  if (!domain) return undefined;
  return PROVIDERS.find((p) => p.domains.includes(domain));
}

/** Guess for unknown domains: the common "imap.<domain>" / "smtp.<domain>" naming. */
export function guessServers(email: string): { imap: ServerConfig; smtp: ServerConfig } | undefined {
  const domain = email.trim().toLowerCase().split("@")[1];
  if (!domain || !domain.includes(".")) return undefined;
  return { imap: tls(`imap.${domain}`), smtp: smtpTls(`smtp.${domain}`) };
}
