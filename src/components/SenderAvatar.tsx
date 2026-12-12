import { useEffect, useState, useSyncExternalStore } from "react";
import { Avatar } from "@fluentui/react-components";
import { Account } from "../api/tauri";

// Sender logos are looked up through Google's favicon service, which tells Google the
// domains of the people you correspond with. This switch (Einstellungen → Datenschutz)
// turns that off; avatars then fall back to initials.
const SENDER_LOGOS_KEY = "xcmail.senderLogos.v1";
let senderLogosEnabled = (() => {
  try {
    return localStorage.getItem(SENDER_LOGOS_KEY) !== "off";
  } catch {
    return true;
  }
})();
const senderLogoListeners = new Set<() => void>();

export function getSenderLogosEnabled(): boolean {
  return senderLogosEnabled;
}

export function setSenderLogosEnabled(enabled: boolean): void {
  senderLogosEnabled = enabled;
  try {
    localStorage.setItem(SENDER_LOGOS_KEY, enabled ? "on" : "off");
  } catch {}
  senderLogoListeners.forEach((notify) => notify());
}

function subscribeSenderLogos(notify: () => void) {
  senderLogoListeners.add(notify);
  return () => senderLogoListeners.delete(notify);
}

export function useSenderLogosEnabled(): boolean {
  return useSyncExternalStore(subscribeSenderLogos, getSenderLogosEnabled);
}

const PERSONAL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "outlook.de",
  "hotmail.com",
  "hotmail.de",
  "live.com",
  "live.de",
  "msn.com",
  "icloud.com",
  "me.com",
  "mac.com",
  "gmx.de",
  "gmx.net",
  "gmx.at",
  "gmx.ch",
  "web.de",
  "t-online.de",
  "freenet.de",
  "yahoo.com",
  "yahoo.de",
  "proton.me",
  "protonmail.com",
  "posteo.de",
  "mailbox.org",
  "aol.com",
]);

/** Country domains with two-part suffixes: news.bbc.co.uk → bbc.co.uk (not "co.uk"). */
const TWO_PART_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.nz", "org.nz", "co.jp", "ne.jp", "or.jp", "ac.jp", "co.kr", "or.kr",
  "com.br", "net.br", "org.br", "com.mx", "com.ar", "com.co", "com.pe", "com.cn", "com.hk", "com.tw",
  "com.sg", "com.my", "co.in", "net.in", "org.in", "co.id", "co.th", "com.tr", "com.ua",
  "co.za", "co.il", "co.at", "or.at", "com.pl", "com.es", "com.pt", "com.gr", "com.ru",
]);

/**
 * Sending infrastructure (newsletter/transactional mail services). Their own logo would be
 * misleading for the actual sender, so these get initials.
 */
const MAIL_SERVICE_DOMAINS = new Set([
  "amazonses.com", "sendgrid.net", "sendgrid.com", "mcsv.net", "mcdlv.net", "rsgsv.net", "mailchimp.com",
  "mailchimpapp.net", "list-manage.com", "mailgun.org", "mailgun.net", "sparkpostmail.com", "mandrillapp.com",
  "exacttarget.com", "messagegears.net", "postmarkapp.com", "mailjet.com", "sendinblue.com", "brevo.com",
  "klaviyomail.com", "hubspotemail.net", "createsend.com", "cmail19.com", "cmail20.com", "mktomail.com",
  "salesforce.com", "bounces.google.com", "constantcontact.com", "rsys2.com", "rsys5.net", "emarsys.net",
]);

// Mail-only labels around a brand: samsung-mail → samsung, news-xyz → xyz, xyzmailer → xyz.
const MAIL_LABEL_PREFIX = /^(e-?mails?|mailing|mailer|news(letters?)?|newsletter|info|notify|notifications?|marketing|promo|em|crm)[-_]/;
const MAIL_LABEL_SUFFIX = /[-_](e-?mails?|mails?|mailing|mailer|mailers|news(letters?)?|notifications?|notify|marketing|messages|alerts|info|promo|crm|communications?)$/;

/**
 * The domain whose logo stands for the sender. Senders often use separate mail domains
 * (sa.noreply@samsung-mail.com, news@xyz-newsletter.de) whose favicon is missing or —
 * as with samsung-mail.com in Google's favicon cache — plainly wrong. So the registrable
 * domain is reduced to the brand (samsung-mail.com → samsung.com). Personal mailboxes and
 * mail service providers get no logo (null → initials).
 */
export function logoDomainFor(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/[>\s]/g, "");
  if (!domain || !domain.includes(".")) return null;
  const parts = domain.split(".");
  const lastTwo = parts.slice(-2).join(".");
  const take = TWO_PART_SUFFIXES.has(lastTwo) ? 3 : 2;
  if (parts.length < take) return null;
  const registrable = parts.slice(-take).join(".");
  if (PERSONAL_DOMAINS.has(domain) || PERSONAL_DOMAINS.has(registrable)) return null;
  if (MAIL_SERVICE_DOMAINS.has(registrable) || MAIL_SERVICE_DOMAINS.has(domain)) return null;

  const [label, ...suffix] = registrable.split(".");
  const brand = label.replace(MAIL_LABEL_SUFFIX, "").replace(MAIL_LABEL_PREFIX, "");
  // Too little left (em-news.de → "em") means the label wasn't brand + mail word: keep it.
  if (brand.length < 3) return registrable;
  const brandDomain = [brand, ...suffix].join(".");
  return PERSONAL_DOMAINS.has(brandDomain) ? null : brandDomain;
}

// Cache favicon lookup outcomes in memory so scrolling stays instant
const faviconStatusCache = new Map<string, "ok" | "fallback">();

interface Props {
  name: string;
  email: string;
  accounts: Account[];
  size?: 32 | 36 | 40;
  style?: React.CSSProperties;
}

export function SenderAvatar({ name, email, accounts, size = 36, style }: Props) {
  const logosEnabled = useSenderLogosEnabled();
  const ownAcc = accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
  const rootDomain = ownAcc || !logosEnabled ? null : logoDomainFor(email);
  const faviconUrl = rootDomain
    ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(rootDomain)}&sz=64`
    : null;

  const [useFavicon, setUseFavicon] = useState<boolean>(() => {
    if (!faviconUrl) return false;
    return faviconStatusCache.get(faviconUrl) === "ok";
  });

  useEffect(() => {
    if (!faviconUrl) {
      setUseFavicon(false);
      return;
    }
    const cached = faviconStatusCache.get(faviconUrl);
    if (cached === "fallback") {
      setUseFavicon(false);
      return;
    }
    if (cached === "ok") {
      setUseFavicon(true);
      return;
    }

    let cancelled = false;
    const probe = new Image();
    probe.referrerPolicy = "no-referrer";
    probe.onload = () => {
      // Google returns a generic 16x16 globe when a domain has no favicon; reject <= 16px
      const valid = probe.naturalWidth > 16 || probe.naturalHeight > 16;
      faviconStatusCache.set(faviconUrl, valid ? "ok" : "fallback");
      if (!cancelled) setUseFavicon(valid);
    };
    probe.onerror = () => {
      faviconStatusCache.set(faviconUrl, "fallback");
      if (!cancelled) setUseFavicon(false);
    };
    probe.src = faviconUrl;
    return () => {
      cancelled = true;
    };
  }, [faviconUrl]);

  if (ownAcc?.avatarUrl) {
    return (
      <Avatar
        name={name}
        image={{ src: ownAcc.avatarUrl, referrerPolicy: "no-referrer" }}
        size={size}
        color="colorful"
        style={style}
      />
    );
  }

  if (faviconUrl && useFavicon) {
    return (
      <div
        style={{
          width: size,
          height: size,
          borderRadius: "50%",
          background: "#ffffff",
          border: "1px solid var(--colorNeutralStroke2)",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          overflow: "hidden",
          flexShrink: 0,
          ...style,
        }}
        title={name}
      >
        <img
          src={faviconUrl}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => {
            faviconStatusCache.set(faviconUrl, "fallback");
            setUseFavicon(false);
          }}
          style={{ width: Math.round(size * 0.68), height: Math.round(size * 0.68), objectFit: "contain" }}
        />
      </div>
    );
  }

  return <Avatar name={name} size={size} color="colorful" style={style} />;
}
