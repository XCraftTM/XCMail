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

function extractRootDomain(email: string): string | null {
  const at = email.lastIndexOf("@");
  if (at < 0) return null;
  const domain = email.slice(at + 1).trim().toLowerCase().replace(/[>\s]/g, "");
  if (!domain || !domain.includes(".")) return null;
  const parts = domain.split(".");
  if (parts.length < 2) return null;
  const root = parts.slice(-2).join(".");
  if (PERSONAL_DOMAINS.has(domain) || PERSONAL_DOMAINS.has(root)) return null;
  return root;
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
  const rootDomain = ownAcc || !logosEnabled ? null : extractRootDomain(email);
  const faviconUrl = rootDomain
    ? `https://www.google.com/s2/favicons?domain=${encodeURIComponent(rootDomain)}&sz=64`
    : null;

  const [useFavicon, setUseFavicon] = useState<boolean>(() => {
    if (!faviconUrl) return false;
    return faviconStatusCache.get(faviconUrl) !== "fallback";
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
    return <Avatar name={name} image={{ src: ownAcc.avatarUrl }} size={size} color="colorful" style={style} />;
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
          style={{ width: Math.round(size * 0.68), height: Math.round(size * 0.68), objectFit: "contain" }}
        />
      </div>
    );
  }

  return <Avatar name={name} size={size} color="colorful" style={style} />;
}
