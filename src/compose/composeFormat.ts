// Compose formats: rich text (contentEditable), Markdown and raw HTML.
// Markdown is rendered to email-safe HTML: everything styled inline, because many mail
// clients (Gmail web, Outlook) ignore or strip <style> blocks and classes.
import { Marked } from "marked";
import { markedHighlight } from "marked-highlight";
import markedFootnote from "marked-footnote";
import hljs from "highlight.js/lib/common";
import powershell from "highlight.js/lib/languages/powershell";
import TurndownService from "turndown";
import { getPref } from "../prefs";
import { composeText } from "../i18n/messages/compose";

hljs.registerLanguage("powershell", powershell);

export type ComposeFormat = "rich" | "markdown" | "html";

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

// ---------------------------------------------------------------------------------------
// Markdown → HTML

// One renderer per footnote heading, so the generated heading follows the UI language.
const markedByFootnoteHeading = new Map<string, Marked>();

function getMarked(): Marked {
  const description = composeText.get().footnotesHeading;
  let marked = markedByFootnoteHeading.get(description);
  if (!marked) {
    marked = new Marked(
      { gfm: true, breaks: true },
      markedHighlight({
        emptyLangClass: "hljs",
        langPrefix: "hljs language-",
        highlight(code, lang) {
          const language = lang && hljs.getLanguage(lang) ? lang : "plaintext";
          return hljs.highlight(code, { language }).value;
        },
      }),
      markedFootnote({ description })
    );
    markedByFootnoteHeading.set(description, marked);
  }
  return marked;
}

const FONT_STACK = "'Segoe UI', -apple-system, Roboto, Helvetica, Arial, sans-serif";
const MONO_STACK = "Consolas, 'Cascadia Mono', 'SF Mono', Menlo, monospace";

/** Inline styles per element (GitHub-like look that survives in mail clients). */
export const ELEMENT_STYLES: Record<string, string> = {
  h1: "font-size:24px;font-weight:600;margin:20px 0 10px;padding-bottom:6px;border-bottom:1px solid #d1d9e0;",
  h2: "font-size:20px;font-weight:600;margin:18px 0 8px;padding-bottom:4px;border-bottom:1px solid #d1d9e0;",
  h3: "font-size:17px;font-weight:600;margin:16px 0 8px;",
  h4: "font-size:15px;font-weight:600;margin:14px 0 6px;",
  h5: "font-size:14px;font-weight:600;margin:12px 0 6px;",
  h6: "font-size:13px;font-weight:600;margin:12px 0 6px;color:#59636e;",
  p: "margin:0 0 12px;",
  a: "color:#0969da;text-decoration:underline;",
  blockquote: "margin:0 0 12px;padding:2px 14px;border-left:4px solid #d1d9e0;color:#59636e;",
  ul: "margin:0 0 12px;padding-left:24px;",
  ol: "margin:0 0 12px;padding-left:24px;",
  li: "margin:2px 0;",
  table: "border-collapse:collapse;margin:0 0 12px;",
  th: "border:1px solid #d1d9e0;padding:6px 12px;background:#f6f8fa;font-weight:600;text-align:left;",
  td: "border:1px solid #d1d9e0;padding:6px 12px;",
  hr: "border:none;border-top:1px solid #d1d9e0;margin:18px 0;",
  img: "max-width:100%;height:auto;",
  pre: `margin:0 0 12px;padding:12px 14px;background:#f6f8fa;border:1px solid #d1d9e0;border-radius:6px;font-family:${MONO_STACK};font-size:13px;line-height:1.45;white-space:pre-wrap;word-wrap:break-word;color:#1f2328;`,
  code: `font-family:${MONO_STACK};font-size:0.9em;background:#eff1f3;padding:1px 5px;border-radius:4px;`,
  del: "color:#59636e;",
  mark: "background:#fff8c5;",
  kbd: `font-family:${MONO_STACK};font-size:12px;padding:1px 5px;border:1px solid #d1d9e0;border-bottom-width:2px;border-radius:4px;background:#f6f8fa;`,
  sup: "font-size:0.75em;",
  section: "margin-top:18px;font-size:13px;color:#59636e;",
};

/** highlight.js token classes → inline colours (GitHub light theme). First match wins. */
const HLJS_COLORS: [string[], string][] = [
  [["hljs-comment", "hljs-code", "hljs-formula", "hljs-quote"], "color:#6a737d;font-style:italic;"],
  [["hljs-keyword", "hljs-doctag", "hljs-template-tag", "hljs-template-variable", "hljs-type"], "color:#d73a49;"],
  [["hljs-title", "hljs-section"], "color:#6f42c1;"],
  [["hljs-string", "hljs-regexp", "hljs-meta-string"], "color:#032f62;"],
  [["hljs-attr", "hljs-attribute", "hljs-literal", "hljs-meta", "hljs-number", "hljs-operator", "hljs-variable", "hljs-selector-attr", "hljs-selector-class", "hljs-selector-id"], "color:#005cc5;"],
  [["hljs-built_in", "hljs-symbol"], "color:#e36209;"],
  [["hljs-name", "hljs-selector-tag", "hljs-selector-pseudo", "hljs-tag"], "color:#22863a;"],
  [["hljs-bullet"], "color:#735c0f;"],
  [["hljs-addition"], "color:#22863a;background:#f0fff4;"],
  [["hljs-deletion"], "color:#b31d28;background:#ffeef0;"],
  [["hljs-emphasis"], "font-style:italic;"],
  [["hljs-strong"], "font-weight:bold;"],
];

function appendStyle(el: Element, style: string) {
  const existing = el.getAttribute("style");
  el.setAttribute("style", existing ? `${style}${existing}` : style);
}

/** Appends a style declaration at the end so it overrides defaults like `text-align:left;`. */
function overrideStyle(el: Element, style: string) {
  const existing = el.getAttribute("style")?.trim() ?? "";
  if (!existing) {
    el.setAttribute("style", style);
    return;
  }
  const sep = existing.endsWith(";") ? "" : ";";
  el.setAttribute("style", `${existing}${sep}${style}`);
}

/**
 * Renders Markdown (GitHub Flavored: tables, task lists, strikethrough, autolinks, fenced code
 * with syntax highlighting, footnotes; single line breaks become <br>) into a self-contained,
 * inline-styled HTML fragment suitable for sending.
 */
export function markdownToEmailHtml(markdown: string, options: { wrap?: boolean } = {}): string {
  const rawHtml = getMarked().parse(markdown, { async: false }) as string;
  const doc = new DOMParser().parseFromString(`<div id="xc-md">${rawHtml}</div>`, "text/html");
  const root = doc.getElementById("xc-md")!;

  // Task list checkboxes: <input> is stripped by most mail clients → use symbols.
  root.querySelectorAll("input[type=checkbox]").forEach((box) => {
    const symbol = doc.createTextNode((box as HTMLInputElement).hasAttribute("checked") ? "☑ " : "☐ ");
    const li = box.closest("li");
    if (li) li.setAttribute("style", "list-style:none;margin-left:-18px;");
    box.replaceWith(symbol);
  });

  root.querySelectorAll("*").forEach((el) => {
    const tag = el.tagName.toLowerCase();
    // Inline code inside <pre> keeps the block style only.
    if (tag === "code" && el.parentElement?.tagName.toLowerCase() === "pre") {
      el.setAttribute("style", "font-family:inherit;font-size:inherit;background:none;padding:0;");
    } else if (ELEMENT_STYLES[tag]) {
      appendStyle(el, ELEMENT_STYLES[tag]);
    }
    if (tag === "td" || tag === "th") {
      const align = el.getAttribute("align");
      if (align) overrideStyle(el, `text-align:${align};`);
    }
    const hl = [...el.classList].filter((c) => c.startsWith("hljs-"));
    if (hl.length > 0) {
      const match = HLJS_COLORS.find(([classes]) => classes.some((c) => hl.includes(c)));
      if (match) appendStyle(el, match[1]);
    }
    // Classes are useless in mail clients; drop them to keep the HTML clean.
    el.removeAttribute("class");
    if (tag === "a") el.setAttribute("target", "_blank");
  });

  if (options.wrap === false) return root.innerHTML;
  return `<div style="font-family:${FONT_STACK};font-size:14px;line-height:1.55;color:#1f2328;">${root.innerHTML}</div>`;
}

// ---------------------------------------------------------------------------------------
// HTML helpers

const BLOCK_TAGS = new Set([
  "p", "div", "section", "article", "header", "footer", "h1", "h2", "h3", "h4", "h5", "h6",
  "ul", "ol", "li", "table", "tr", "blockquote", "pre", "hr", "address", "center", "dl", "dt", "dd",
]);

/** Plain-text alternative for an HTML body (the text/plain part of the email). */
export function htmlToPlainText(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, head, title").forEach((n) => n.remove());
  const out: string[] = [];
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push((node.textContent ?? "").replace(/\s+/g, " "));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (tag === "br") {
      out.push("\n");
      return;
    }
    if (tag === "pre") {
      // Mark preformatted lines so leading indentation survives the line trim below.
      const preLines = (el.textContent ?? "").split("\n").map((l) => `\u0000${l}`);
      out.push("\n" + preLines.join("\n") + "\n");
      return;
    }
    if (tag === "li") out.push("\n• ");
    else if (BLOCK_TAGS.has(tag)) out.push("\n");
    if (tag === "td" || tag === "th") out.push("\t");
    el.childNodes.forEach(walk);
    if (tag === "a") {
      const href = el.getAttribute("href");
      if (href && /^https?:/i.test(href) && href !== el.textContent?.trim()) out.push(` (${href})`);
    }
    if (BLOCK_TAGS.has(tag)) out.push("\n");
  };
  walk(doc.body);
  return out
    .join("")
    .split("\n")
    .map((l) => (l.startsWith("\u0000") ? l.slice(1) : l.trim()))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const turndown = new TurndownService({
  headingStyle: "atx",
  codeBlockStyle: "fenced",
  bulletListMarker: "-",
  emDelimiter: "*",
});

turndown.addRule("strikethrough", {
  filter: ["del", "s"],
  replacement: (content) => (content ? `~~${content}~~` : ""),
});

turndown.addRule("gfmTable", {
  filter: "table",
  replacement: (_content, node) => {
    const el = node as HTMLTableElement;
    const rows = Array.from(el.querySelectorAll("tr")).map((tr) =>
      Array.from(tr.children)
        .filter((c) => c.tagName === "TH" || c.tagName === "TD")
        .map((cell) => ({
          text: (cell.textContent ?? "").replace(/\s+/g, " ").trim().replace(/\|/g, "\\|"),
          align:
            cell.getAttribute("align") ||
            /text-align:\s*(left|center|right)/i.exec(cell.getAttribute("style") ?? "")?.[1]?.toLowerCase() ||
            "",
        }))
    ).filter((r) => r.length > 0);
    if (rows.length === 0) return "";
    const cols = Math.max(...rows.map((r) => r.length));
    const padRow = (r: { text: string; align: string }[]) =>
      Array.from({ length: cols }, (_, i) => r[i]?.text ?? "");
    const header = padRow(rows[0]);
    const sep = Array.from({ length: cols }, (_, i) => {
      const a = rows[0][i]?.align ?? "";
      return a === "center" ? ":---:" : a === "right" ? "---:" : "---";
    });
    const lines = [
      `| ${header.join(" | ")} |`,
      `| ${sep.join(" | ")} |`,
      ...rows.slice(1).map((r) => `| ${padRow(r).join(" | ")} |`),
    ];
    return `\n\n${lines.join("\n")}\n\n`;
  },
});

/** HTML (rich editor content or HTML source) → Markdown, when switching formats. */
export function htmlToMarkdown(html: string): string {
  // The rich editor wraps lines in <div>/<br>, which turndown turns into runs of blank
  // lines; more than one empty line has no meaning in Markdown anyway.
  return turndown.turndown(html).replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Makes HTML safe to put into the in-app rich editor (contentEditable in the app's own
 * document): no scripts, frames, SVG/MathML, event handlers or unsafe URLs.
 */
export function sanitizeForEditor(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, iframe, frame, object, embed, link, meta, style, base, form, svg, math").forEach((n) => n.remove());
  doc.querySelectorAll("*").forEach((el) => {
    for (const attr of [...el.attributes]) {
      const name = attr.name.toLowerCase();
      // Strip ASCII whitespace/control characters so "java\tscript:" cannot slip past checks.
      const normalized = attr.value.replace(/[\u0000-\u0020]+/g, "").toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
      } else if (name === "href" || name === "xlink:href") {
        const safeHref =
          normalized.startsWith("http://") ||
          normalized.startsWith("https://") ||
          normalized.startsWith("mailto:") ||
          normalized.startsWith("tel:") ||
          normalized.startsWith("#");
        if (!safeHref) el.removeAttribute(attr.name);
      } else if (name === "src") {
        const safeSrc =
          normalized.startsWith("data:image/png;") ||
          normalized.startsWith("data:image/jpeg;") ||
          normalized.startsWith("data:image/jpg;") ||
          normalized.startsWith("data:image/gif;") ||
          normalized.startsWith("data:image/webp;") ||
          normalized.startsWith("data:image/bmp;") ||
          normalized.startsWith("cid:") ||
          normalized.startsWith("http://") ||
          normalized.startsWith("https://");
        if (!safeSrc) el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

/** Quotes text Markdown-style ("> " per line), used for replies in Markdown mode. */
export function quoteAsMarkdown(text: string): string {
  return text
    .split("\n")
    .map((l) => (l ? `> ${l}` : ">"))
    .join("\n");
}

// ---------------------------------------------------------------------------------------
// Inline images
//
// In Markdown/HTML source an inline image is referenced as `cid:<id>` (short and readable);
// the image data lives in the draft's `inlineImages`. The rich editor shows data: URLs.
// For sending, every reference becomes a data: URL and the backend turns those into real
// inline MIME parts (multipart/related + Content-ID), which all mail clients display —
// Gmail, for one, blocks data: images in received mail.

export interface InlineImage {
  id: string;
  name: string;
  dataUrl: string;
}

export const MAX_INLINE_IMAGE_BYTES = 10 * 1024 * 1024;

export function newInlineImageId(): string {
  return `xcimg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error(composeText.get().fileReadFailed));
    reader.readAsDataURL(file);
  });
}

/** Replaces `cid:<id>` references of the draft's inline images with their data: URLs. */
export function resolveInlineImages(html: string, images: InlineImage[]): string {
  let out = html;
  for (const img of images) out = out.split(`cid:${img.id}`).join(img.dataUrl);
  return out;
}

/**
 * The opposite, used when leaving the rich editor: data: images in its HTML become
 * `cid:<id>` references plus entries in `images`, so Markdown/HTML source stays readable.
 */
export function extractDataImages(html: string, images: InlineImage[]): { html: string; images: InlineImage[] } {
  const next = [...images];
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("img[src^='data:image/']").forEach((img) => {
    const src = img.getAttribute("src")!;
    let entry = next.find((x) => x.dataUrl === src);
    if (!entry) {
      entry = { id: newInlineImageId(), name: img.getAttribute("alt") || composeText.get().imageFileBase, dataUrl: src };
      next.push(entry);
    }
    img.setAttribute("src", `cid:${entry.id}`);
  });
  return { html: doc.body.innerHTML, images: next };
}

/** Drops inline images that the content no longer references. */
export function pruneInlineImages(content: string, images: InlineImage[]): InlineImage[] {
  return images.filter((img) => content.includes(img.id) || content.includes(img.dataUrl));
}

// ---------------------------------------------------------------------------------------
// Bodies for sending

export interface ComposeBodies {
  bodyHtml: string;
  bodyText: string;
}

/**
 * The HTML and plain-text bodies to send for a draft. `richHtml`/`richText` are the rich
 * editor's current content (only used in "rich" mode). Inline image references are resolved
 * to data: URLs (the backend converts them into inline MIME parts).
 */
export function buildComposeBodies(
  format: ComposeFormat,
  source: string,
  richHtml: string,
  richText: string,
  images: InlineImage[] = []
): ComposeBodies {
  switch (format) {
    case "markdown":
      // The Markdown source itself is the best plain-text version: it is meant to be readable.
      return {
        bodyHtml: source.trim() ? resolveInlineImages(markdownToEmailHtml(source), images) : "",
        bodyText: source.replace(/!\[([^\]]*)\]\(cid:[^)]+\)/g, `[${composeText.get().imagePlainText}: $1]`),
      };
    case "html":
      return { bodyHtml: resolveInlineImages(source, images), bodyText: htmlToPlainText(source) };
    default:
      return { bodyHtml: resolveInlineImages(richHtml, images), bodyText: richText };
  }
}

/**
 * Preview document for the sandboxed preview iframe. Light: white paper, like received
 * mail. Dark: the same light HTML shown inverted (the technique the reading pane uses for
 * dark mail), tuned so white lands exactly on the app's dark surface (#292929) and the
 * preview has no visible edge; images are inverted back so they keep their colours.
 * Only the preview changes — the sent HTML stays light.
 */
export function previewDocument(bodyHtml: string, dark = false): string {
  const darkCss = dark
    ? "html{filter:invert(0.84) hue-rotate(180deg);} img,picture,video,svg{filter:invert(1) hue-rotate(180deg);}"
    : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="referrer" content="no-referrer"><style>
    html,body{margin:0;background:#ffffff;color:#1f2328;}
    body{padding:${dark ? "12px 4px" : "12px 14px"};font-family:${FONT_STACK};font-size:14px;}
    ${darkCss}
  </style></head><body>${bodyHtml}</body></html>`;
}
