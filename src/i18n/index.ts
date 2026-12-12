import { useSyncExternalStore } from "react";

/**
 * App languages. Every UI area keeps its texts in one `defineMessages` module (see
 * `src/i18n/messages/`) with a German and an English table; the English one must have exactly
 * the same keys and value types (TypeScript enforces it), so no text can be forgotten.
 *
 *   const text = defineMessages({ de: { title: "Einstellungen", count: (n: number) => `${n} neu` },
 *                                 en: { title: "Settings", count: (n: number) => `${n} new` } });
 *   const t = text.use();        // in components (re-renders when the language changes)
 *   text.get().title             // outside components (helpers, toasts built later)
 */
export type Lang = "de" | "en";
/** What the user picked in the settings; "system" follows the Windows display language. */
export type LangPref = "system" | Lang;

function systemLang(): Lang {
  const langs = typeof navigator !== "undefined" ? navigator.languages ?? [navigator.language] : [];
  return langs.some((l) => l?.toLowerCase().startsWith("de")) && !langs[0]?.toLowerCase().startsWith("en") ? "de" : "en";
}

export function resolveLang(pref: LangPref | string | undefined): Lang {
  if (pref === "de" || pref === "en") return pref;
  return systemLang();
}

let current: Lang = systemLang();
if (typeof document !== "undefined") {
  document.documentElement.lang = current;
}
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

/** Applies the language preference (from AppSettings.language). */
export function setLanguagePref(pref: LangPref | string | undefined): void {
  const next = resolveLang(pref);
  if (typeof document !== "undefined") {
    document.documentElement.lang = next;
  }
  if (next === current) return;
  current = next;
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang);
}

/** Locale for dates and numbers (Intl / toLocale*String). */
export function dateLocale(lang: Lang = current): string {
  return lang === "de" ? "de-DE" : "en-US";
}

type MessageValue = string | ((...args: never[]) => string);

export function defineMessages<T extends Record<string, MessageValue>>(tables: {
  de: T;
  en: { [K in keyof T]: T[K] };
}) {
  return {
    /** The current language's texts; re-renders the component when the language changes. */
    use(): T {
      const lang = useLang();
      return tables[lang] as T;
    },
    /** The current language's texts, for code outside components. */
    get(): T {
      return tables[current] as T;
    },
    tables,
  };
}
