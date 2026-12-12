import { useSyncExternalStore } from "react";

/**
 * Client-side preferences that only affect the UI (the backend never needs them). Stored in
 * localStorage; components read them with `usePref` and re-render when they change.
 */
export type MarkReadMode = "immediate" | "delay" | "manual";
export type MailCanvasMode = "auto" | "original";
export type ComposeFormatPref = "last" | "rich" | "markdown" | "html";

interface Prefs {
  /** When an opened conversation is marked as read. */
  markRead: MarkReadMode;
  /** "auto": emails follow the app theme (dark canvas in dark mode); "original": always light. */
  mailCanvas: MailCanvasMode;
  /** Format of new messages: a fixed one, or the one used last. */
  composeFormat: ComposeFormatPref;
  /** Plain-text signature per account id. */
  signatures: Record<string, string>;
  /** Look for new versions on GitHub Releases (after start and every few hours). */
  autoUpdateCheck: boolean;
}

const KEY = "xcmail.prefs.v1";
const DEFAULTS: Prefs = {
  markRead: "immediate",
  mailCanvas: "auto",
  composeFormat: "last",
  signatures: {},
  autoUpdateCheck: true,
};

/** How long a conversation has to stay open before it counts as read ("delay" mode). */
export const MARK_READ_DELAY_MS = 2500;

let prefs: Prefs = (() => {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Prefs>;
      const signatures =
        parsed.signatures && typeof parsed.signatures === "object" && !Array.isArray(parsed.signatures)
          ? parsed.signatures
          : {};
      return { ...DEFAULTS, ...parsed, signatures };
    }
  } catch {}
  return DEFAULTS;
})();

const listeners = new Set<() => void>();

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => listeners.delete(notify);
}

export function getPref<K extends keyof Prefs>(key: K): Prefs[K] {
  return prefs[key];
}

export function setPref<K extends keyof Prefs>(key: K, value: Prefs[K]): void {
  prefs = { ...prefs, [key]: value };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {}
  listeners.forEach((notify) => notify());
}

export function usePref<K extends keyof Prefs>(key: K): Prefs[K] {
  return useSyncExternalStore(subscribe, () => prefs[key]);
}

export function getSignature(accountId: string): string {
  return prefs.signatures?.[accountId] ?? "";
}

export function setSignature(accountId: string, text: string): void {
  setPref("signatures", { ...(prefs.signatures ?? {}), [accountId]: text });
}

export function deleteSignature(accountId: string): void {
  if (!prefs.signatures || !(accountId in prefs.signatures)) return;
  const next = { ...prefs.signatures };
  delete next[accountId];
  setPref("signatures", next);
}
