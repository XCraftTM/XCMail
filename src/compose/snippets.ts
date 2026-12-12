// Quick-insert templates for the Markdown and HTML editors. Every builder returns the text
// for the current format; HTML output is inline-styled like rendered Markdown, so both
// formats look the same in the recipient's mail client.
import { ELEMENT_STYLES, markdownToEmailHtml, type ComposeFormat } from "./composeFormat";
import { dateLocale } from "../i18n";
import { composeText } from "../i18n/messages/compose";

export type SourceFormat = Exclude<ComposeFormat, "rich">;
export type ColumnAlign = "left" | "center" | "right";

export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const style = (tag: string, extra = "") => ` style="${ELEMENT_STYLES[tag] ?? ""}${extra}"`;

// ---- Tables --------------------------------------------------------------------------------

export interface TableData {
  rows: string[][];
  /** First row is the header row. */
  header: boolean;
  align: ColumnAlign[];
}

function mdCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>").trim() || " ";
}

export function tableToMarkdown({ rows, header, align }: TableData): string {
  if (rows.length === 0) return "";
  const cols = Math.max(...rows.map((r) => r.length));
  const pad = (r: string[]) => [...r, ...Array(cols - r.length).fill("")];
  const line = (r: string[]) => `| ${pad(r).map(mdCell).join(" | ")} |`;
  const sep = `| ${Array.from({ length: cols }, (_, i) => {
    const a = align[i] ?? "left";
    return a === "center" ? ":---:" : a === "right" ? "---:" : ":---";
  }).join(" | ")} |`;
  // Markdown tables always have a header row; without one it stays empty.
  const head = header ? rows[0] : Array(cols).fill("");
  const body = header ? rows.slice(1) : rows;
  return [line(head), sep, ...body.map(line)].join("\n");
}

export function tableToHtml({ rows, header, align }: TableData): string {
  if (rows.length === 0) return "";
  const cols = Math.max(...rows.map((r) => r.length));
  const cell = (tag: "th" | "td", text: string, i: number) =>
    `<${tag}${style(tag, `text-align:${align[i] ?? "left"};`)}>${escapeHtml(text).replace(/\r?\n/g, "<br>")}</${tag}>`;
  const tr = (r: string[], tag: "th" | "td") =>
    `    <tr>${Array.from({ length: cols }, (_, i) => cell(tag, r[i] ?? "", i)).join("")}</tr>`;
  const head = header ? `  <thead>\n${tr(rows[0], "th")}\n  </thead>\n` : "";
  const body = (header ? rows.slice(1) : rows).map((r) => tr(r, "td")).join("\n");
  return `<table${style("table")}>\n${head}  <tbody>\n${body}\n  </tbody>\n</table>`;
}

// ---- Code ----------------------------------------------------------------------------------

/** Code block languages as [highlight.js id, label]; the first entry ("none") follows the UI language. */
export function codeLanguages(): [string, string][] {
  return [["", composeText.get().codeLangNone], ...CODE_LANGUAGE_LIST];
}

const CODE_LANGUAGE_LIST: [string, string][] = [
  ["bash", "Bash / Shell"],
  ["powershell", "PowerShell"],
  ["javascript", "JavaScript"],
  ["typescript", "TypeScript"],
  ["json", "JSON"],
  ["html", "HTML / XML"],
  ["css", "CSS"],
  ["python", "Python"],
  ["java", "Java"],
  ["csharp", "C#"],
  ["cpp", "C / C++"],
  ["go", "Go"],
  ["rust", "Rust"],
  ["php", "PHP"],
  ["ruby", "Ruby"],
  ["kotlin", "Kotlin"],
  ["swift", "Swift"],
  ["sql", "SQL"],
  ["yaml", "YAML"],
  ["ini", "INI / TOML"],
  ["diff", "Diff"],
  ["markdown", "Markdown"],
];

export function codeBlock(format: SourceFormat, code: string, language: string): string {
  // A fence longer than any backtick run inside the code, so the code can contain ```.
  const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  const md = `${fence}${language}\n${code.replace(/\s+$/, "")}\n${fence}`;
  return format === "markdown" ? md : markdownToEmailHtml(md, { wrap: false }).trim();
}

// ---- Links & buttons ---------------------------------------------------------------------

export function link(format: SourceFormat, text: string, url: string, asButton: boolean): string {
  const label = text.trim() || url;
  if (asButton) {
    // "Bulletproof" button: a styled link works in all clients (Markdown passes HTML through).
    return `<a href="${escapeHtml(url)}" target="_blank" style="display:inline-block;padding:10px 20px;background:#0969da;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">${escapeHtml(label)}</a>`;
  }
  return format === "markdown"
    ? `[${label.replace(/[[\]]/g, "\\$&")}](${url.replace(/\(/g, "%28").replace(/\)/g, "%29")})`
    : `<a href="${escapeHtml(url)}" target="_blank"${style("a")}>${escapeHtml(label)}</a>`;
}

// ---- Simple blocks -------------------------------------------------------------------------

/** Templates that use the selected text as content where it makes sense. */
export function heading(format: SourceFormat, text: string): string {
  const t = text.trim() || composeText.get().phHeading;
  return format === "markdown" ? `## ${t}` : `<h2${style("h2")}>${escapeHtml(t)}</h2>`;
}

const linesOf = (text: string, fallback: string[]) => {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return lines.length > 0 ? lines : fallback;
};

export function taskList(format: SourceFormat, text: string): string {
  const items = linesOf(text, [composeText.get().phTask1, composeText.get().phTask2]);
  return format === "markdown"
    ? items.map((i) => `- [ ] ${i}`).join("\n")
    : `<ul${style("ul")}>\n${items.map((i) => `  <li style="list-style:none;margin-left:-18px;">☐ ${escapeHtml(i)}</li>`).join("\n")}\n</ul>`;
}

export function numberedList(format: SourceFormat, text: string): string {
  const items = linesOf(text, [composeText.get().phItem1, composeText.get().phItem2]);
  return format === "markdown"
    ? items.map((i, n) => `${n + 1}. ${i}`).join("\n")
    : `<ol${style("ol")}>\n${items.map((i) => `  <li${style("li")}>${escapeHtml(i)}</li>`).join("\n")}\n</ol>`;
}

export function quote(format: SourceFormat, text: string): string {
  const lines = linesOf(text, [composeText.get().phQuote]);
  return format === "markdown"
    ? lines.map((l) => `> ${l}`).join("\n")
    : `<blockquote${style("blockquote")}>${lines.map(escapeHtml).join("<br>")}</blockquote>`;
}

export function divider(format: SourceFormat): string {
  return format === "markdown" ? "---" : `<hr${style("hr")}>`;
}

export function today(): string {
  return new Date().toLocaleDateString(dateLocale(), { day: "numeric", month: "long", year: "numeric" });
}

/** Inline formatting around the selection: [before, after, placeholder]. */
export function inlineWrap(
  format: SourceFormat,
  kind: "bold" | "italic" | "strike" | "code"
): [string, string, string] {
  const t = composeText.get();
  const md: Record<typeof kind, [string, string, string]> = {
    bold: ["**", "**", t.phBold],
    italic: ["*", "*", t.phItalic],
    strike: ["~~", "~~", t.phStrike],
    code: ["`", "`", t.phCode],
  };
  const html: Record<typeof kind, [string, string, string]> = {
    bold: ["<strong>", "</strong>", t.phBold],
    italic: ["<em>", "</em>", t.phItalic],
    strike: ["<del>", "</del>", t.phStrike],
    code: [`<code${style("code")}>`, "</code>", t.phCode],
  };
  return format === "markdown" ? md[kind] : html[kind];
}

/** Next free footnote number in a Markdown text ([^1], [^2], …). */
export function nextFootnoteNumber(text: string): number {
  const used = [...text.matchAll(/\[\^(\d+)\]/g)].map((m) => Number(m[1]));
  return used.length > 0 ? Math.max(...used) + 1 : 1;
}
