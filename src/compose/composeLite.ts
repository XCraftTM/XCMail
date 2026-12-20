/**
 * Lightweight compose types and preference helpers with zero heavy dependencies.
 * Imported by App.tsx and SettingsView.tsx so `highlight.js`, `marked`, and `turndown`
 * stay out of the startup bundle until the user actually opens a compose tab.
 */
import { getPref } from "../prefs";
import { composeText } from "../i18n/messages/compose";

export type ComposeFormat = "rich" | "markdown" | "html";

export interface InlineImage {
  id: string;
  name: string;
  dataUrl: string;
}

export interface ComposeBodies {
  bodyHtml: string;
  bodyText: string;
}

/** Format names in the current UI language (the getter reads the language on each access). */
export const COMPOSE_FORMAT_LABELS: Record<ComposeFormat, string> = {
  get rich() {
    return composeText.get().formatRich;
  },
  markdown: "Markdown",
  html: "HTML",
};

const FORMAT_KEY = "xcmail.composeFormat.v1";

/** The format new messages start in: the one chosen in the settings, else the one used last. */
export function getDefaultComposeFormat(): ComposeFormat {
  const fixed = getPref("composeFormat");
  if (fixed !== "last") return fixed;
  try {
    const v = localStorage.getItem(FORMAT_KEY);
    if (v === "rich" || v === "markdown" || v === "html") return v;
  } catch {}
  return "rich";
}

export function setDefaultComposeFormat(format: ComposeFormat): void {
  try {
    localStorage.setItem(FORMAT_KEY, format);
  } catch {}
}

const SURFACE_KEY = "xcmail.composeSurface.v1";

export type ComposeSurfacePref = "auto" | "dark" | "light";

/** The writing surface new drafts start with (Einstellungen → Verfassen). */
export function getComposeSurfacePref(): ComposeSurfacePref {
  try {
    const v = localStorage.getItem(SURFACE_KEY);
    if (v === "dark" || v === "light") return v;
  } catch {}
  return "auto";
}

export function setComposeSurfacePref(pref: ComposeSurfacePref): void {
  try {
    if (pref === "auto") localStorage.removeItem(SURFACE_KEY);
    else localStorage.setItem(SURFACE_KEY, pref);
  } catch {}
}

/** Quotes text Markdown-style ("> " per line), used for replies in Markdown mode. */
export function quoteAsMarkdown(text: string): string {
  return text
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
}

/** Drops inline images that the content no longer references. */
export function pruneInlineImages(content: string, images: InlineImage[]): InlineImage[] {
  return images.filter((img) => content.includes(img.id) || content.includes(img.dataUrl));
}
