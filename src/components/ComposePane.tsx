import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Input,
  Menu,
  MenuButton,
  MenuItemRadio,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Tab,
  TabList,
  Text,
  Tooltip,
} from "@fluentui/react-components";
import {
  ArrowRedo20Regular,
  ArrowUndo20Regular,
  ArrowUpload24Regular,
  Attach20Regular,
  Button20Regular,
  CalendarToday20Regular,
  ClipboardPaste20Regular,
  Code20Regular,
  CodeBlock20Regular,
  Copy20Regular,
  Cut20Regular,
  LineHorizontal120Regular,
  Link20Regular,
  SelectAllOn20Regular,
  Table20Regular,
  TaskListSquareLtr20Regular,
  TextFootnote20Regular,
  TextHeader2Regular,
  TextNumberListLtr20Regular,
  TextQuote20Regular,
  TextStrikethrough20Regular,
  Delete20Regular,
  Dismiss16Regular,
  Image20Regular,
  Save20Regular,
  Send20Regular,
  TextBold20Regular,
  TextBulletListLtr20Regular,
  TextItalic20Regular,
  TextUnderline20Regular,
  WeatherMoon20Regular,
  WeatherSunny20Regular,
} from "@fluentui/react-icons";
import { open } from "@tauri-apps/plugin-dialog";
import { Account, api } from "../api/tauri";
import { EmailChipInput } from "./EmailChipInput";
import { ToolbarButton, useElementWidth, useFitLevel } from "./ToolbarButton";
import { errorText, useNotify } from "./Notifications";
import {
  buildComposeBodies,
  COMPOSE_FORMAT_LABELS,
  extractDataImages,
  htmlToMarkdown,
  type ComposeFormat,
  type InlineImage,
  MAX_INLINE_IMAGE_BYTES,
  markdownToEmailHtml,
  newInlineImageId,
  previewDocument,
  pruneInlineImages,
  readFileAsDataUrl,
  resolveInlineImages,
  sanitizeForEditor,
  setDefaultComposeFormat,
} from "../compose/composeFormat";
import { stageAttachment } from "../compose/attachments";
import { looksTabular, parseDelimited } from "../compose/csv";
import {
  codeBlock,
  divider,
  heading,
  inlineWrap,
  link,
  nextFootnoteNumber,
  numberedList,
  quote,
  type SourceFormat,
  tableToHtml,
  tableToMarkdown,
  taskList,
  today,
} from "../compose/snippets";
import { ContextMenu, type ContextMenuEntry, type ContextMenuState } from "./ContextMenu";
import { TableBuilderDialog } from "./TableBuilderDialog";
import { CodeBlockDialog, LinkDialog } from "./InsertDialogs";

type TextRange = { start: number; end: number };

// Markdown/HTML editing starts side by side with the preview when the pane is this wide.
const SPLIT_VIEW_MIN_WIDTH = 860;

export interface ComposeDraftTab {
  id: string;
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  /** Rich editor content (format "rich"). */
  bodyText: string;
  bodyHtml: string;
  attachments: string[];
  inReplyTo?: string | null;
  references?: string | null;
  threadId?: string | null;
  /** Editing format; missing = "rich". */
  format?: ComposeFormat;
  /** Markdown or HTML source (formats "markdown" / "html"). */
  source?: string;
  /** Images embedded in the text (referenced as cid:<id> in Markdown/HTML source). */
  inlineImages?: InlineImage[];
  /** Body as the draft started (signature, quote): unchanged, it doesn't count as edited. */
  baseline?: { bodyText: string; source: string };
}

type SourceView = "edit" | "preview" | "split";

// Dark or white writing surface; remembered across drafts. Without a stored choice it
// follows the app theme.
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

function loadSurfaceDark(appTheme: "dark" | "light"): boolean {
  try {
    const v = localStorage.getItem(SURFACE_KEY);
    if (v === "dark" || v === "light") return v === "dark";
  } catch {}
  return appTheme === "dark";
}

interface Props {
  tab: ComposeDraftTab;
  accounts: Account[];
  /** App theme; the initial writing surface follows it until the user toggles it. */
  appTheme?: "dark" | "light";
  onChange: (updated: ComposeDraftTab) => void;
  onSent: (tabId: string) => void;
  onSavedDraft: (tabId: string) => void;
  onDiscard: (tabId: string) => void;
}

// ---- Text editing in the Markdown/HTML textarea ---------------------------------------------
// All changes go through document.execCommand("insertText"): that keeps the browser's own
// undo history (Strg+Z / "Rückgängig" in the context menu) and fires the normal input event,
// so React's onChange stays the single place that updates the draft.

/** Replaces [start, end) with `text`; optionally selects part of the inserted text. */
function replaceRange(
  el: HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
  select?: { from: number; to: number }
) {
  el.focus();
  el.setSelectionRange(start, end);
  if (!document.execCommand("insertText", false, text)) {
    // Fallback (should not happen in WebView2): set the value and notify React.
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(el, el.value.slice(0, start) + text + el.value.slice(end));
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
  if (select) el.setSelectionRange(start + select.from, start + select.to);
  else el.setSelectionRange(start + text.length, start + text.length);
}

/** Wraps the selection in `before`/`after` (placeholder when nothing is selected). */
function wrapSelection(el: HTMLTextAreaElement, before: string, after: string, placeholder: string) {
  const { selectionStart: start, selectionEnd: end, value } = el;
  const selected = value.slice(start, end) || placeholder;
  replaceRange(el, start, end, before + selected + after, { from: before.length, to: before.length + selected.length });
}

/** Prefixes every selected line (Markdown list). */
function prefixLines(el: HTMLTextAreaElement, prefix: string) {
  const { selectionStart: start, selectionEnd: end, value } = el;
  const lineStart = value.lastIndexOf("\n", start - 1) + 1;
  const block = value.slice(lineStart, end);
  const replaced = block
    .split("\n")
    .map((l) => (l.startsWith(prefix) ? l : prefix + l))
    .join("\n");
  replaceRange(el, lineStart, end, replaced);
}

/**
 * Inserts a block (table, code, image, …) on its own lines: glued to text it would become
 * part of that paragraph, list item or footnote.
 */
function insertBlock(el: HTMLTextAreaElement, start: number, end: number, block: string) {
  const value = el.value;
  const before = start > 0 && value[start - 1] !== "\n" ? "\n\n" : start > 1 && value[start - 2] !== "\n" ? "\n" : "";
  // Text right after: separate with a blank line; an existing line break already does it;
  // at the very end add one so typing continues on a new line.
  const after = end >= value.length ? "\n" : value[end] !== "\n" ? "\n\n" : "";
  replaceRange(el, start, end, `${before}${block}${after}`);
}

export function ComposePane({ tab, accounts, appTheme = "dark", onChange, onSent, onSavedDraft, onDiscard }: Props) {
  const [surfaceDark, setSurfaceDark] = useState(() => loadSurfaceDark(appTheme));
  const toggleSurface = () => {
    setSurfaceDark((dark) => {
      try {
        localStorage.setItem(SURFACE_KEY, dark ? "light" : "dark");
      } catch {}
      return !dark;
    });
  };
  const format: ComposeFormat = tab.format ?? "rich";
  const source = tab.source ?? "";
  const images = tab.inlineImages ?? [];

  const [showCcBcc, setShowCcBcc] = useState(tab.cc.length > 0 || tab.bcc.length > 0);
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [error, setError] = useState("");
  const [fmt, setFmt] = useState({ bold: false, italic: false, underline: false, list: false });
  const [fileDragActive, setFileDragActive] = useState(false);
  const [stagingCount, setStagingCount] = useState(0);
  const editorRef = useRef<HTMLDivElement>(null);
  const sourceRef = useRef<HTMLTextAreaElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const bodyAreaRef = useRef<HTMLDivElement>(null);
  const lastTabIdRef = useRef<string | null>(null);
  // Entwurf / Anhängen / Verwerfen collapse to icons only when the row would wrap.
  const [toolbarRef, toolbarFitLevel] = useFitLevel<HTMLDivElement>(1);
  const [paneRef, paneWidth] = useElementWidth<HTMLDivElement>();
  const [sourceView, setSourceView] = useState<SourceView | null>(null);
  const notify = useNotify();
  const compact = toolbarFitLevel >= 1;
  const effectiveView: SourceView = sourceView ?? (paneWidth >= SPLIT_VIEW_MIN_WIDTH ? "split" : "edit");

  // Latest tab for async handlers (image reading, staging) that finish after other edits.
  const tabRef = useRef(tab);
  tabRef.current = tab;

  // Fill the rich editor when a tab opens, or when switching into "rich".
  const richLoadedFor = useRef<string | null>(null);
  useEffect(() => {
    if (format !== "rich" || !editorRef.current) return;
    const key = `${tab.id}:rich`;
    if (lastTabIdRef.current === tab.id && richLoadedFor.current === key) return;
    lastTabIdRef.current = tab.id;
    richLoadedFor.current = key;
    if (tab.bodyHtml) editorRef.current.innerHTML = sanitizeForEditor(resolveInlineImages(tab.bodyHtml, images));
    else editorRef.current.innerText = tab.bodyText;
  }, [tab.id, format]);

  const refreshFormatState = () => {
    const sel = document.getSelection();
    if (!sel || !editorRef.current || !editorRef.current.contains(sel.anchorNode)) return;
    try {
      setFmt({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        underline: document.queryCommandState("underline"),
        list: document.queryCommandState("insertUnorderedList"),
      });
    } catch {}
  };

  useEffect(() => {
    document.addEventListener("selectionchange", refreshFormatState);
    return () => document.removeEventListener("selectionchange", refreshFormatState);
  }, []);

  const syncBody = () => {
    if (!editorRef.current) return;
    onChange({
      ...tabRef.current,
      bodyText: editorRef.current.innerText,
      bodyHtml: editorRef.current.innerHTML,
    });
    refreshFormatState();
  };

  const setSource = (next: string) => onChange({ ...tabRef.current, source: next });

  // ---- Format switching ------------------------------------------------------------------

  const switchFormat = (next: ComposeFormat) => {
    if (next === format) return;
    let nextSource = source;
    let nextImages = images;
    let richHtml: string | null = null;

    if (format === "rich") {
      const extracted = extractDataImages(editorRef.current?.innerHTML ?? tab.bodyHtml, images);
      nextImages = extracted.images;
      nextSource = next === "markdown" ? htmlToMarkdown(extracted.html) : extracted.html;
    } else if (format === "markdown") {
      const html = source.trim() ? markdownToEmailHtml(source) : "";
      if (next === "html") nextSource = html;
      else richHtml = html;
    } else {
      if (next === "markdown") nextSource = htmlToMarkdown(source);
      else richHtml = source;
    }

    const updated: ComposeDraftTab = { ...tab, format: next, source: nextSource, inlineImages: nextImages };
    if (richHtml !== null) {
      updated.bodyHtml = richHtml;
      updated.bodyText = "";
      richLoadedFor.current = null; // reload the editor with the converted content
    }
    onChange(updated);
    setDefaultComposeFormat(next);
  };

  // ---- Formatting buttons (all formats) ----------------------------------------------------

  const execFmt = (cmd: "bold" | "italic" | "underline" | "insertUnorderedList") => {
    if (format === "rich") {
      editorRef.current?.focus();
      document.execCommand(cmd, false);
      syncBody();
      refreshFormatState();
      return;
    }
    const el = sourceRef.current;
    if (!el) return;
    if (format === "markdown") {
      if (cmd === "bold") wrapSelection(el, "**", "**", "fett");
      else if (cmd === "italic") wrapSelection(el, "*", "*", "kursiv");
      else if (cmd === "underline") wrapSelection(el, "<u>", "</u>", "unterstrichen");
      else prefixLines(el, "- ");
    } else {
      if (cmd === "bold") wrapSelection(el, "<strong>", "</strong>", "fett");
      else if (cmd === "italic") wrapSelection(el, "<em>", "</em>", "kursiv");
      else if (cmd === "underline") wrapSelection(el, "<u>", "</u>", "unterstrichen");
      else wrapSelection(el, "<ul>\n  <li>", "</li>\n</ul>", "Eintrag");
    }
  };

  // ---- Inline images ------------------------------------------------------------------------

  /** Embeds images into the text at the cursor (rich: at the drop point when given). */
  const insertImages = async (files: File[], dropPoint?: { x: number; y: number }) => {
    const accepted = files.filter((f) => f.type.startsWith("image/"));
    const tooBig = accepted.filter((f) => f.size > MAX_INLINE_IMAGE_BYTES);
    if (tooBig.length > 0) {
      notify({ intent: "warning", title: "Bild zu groß", body: `${tooBig.map((f) => f.name).join(", ")}: max. 10 MB pro eingebettetem Bild. Als Anhang senden?` });
    }
    const usable = accepted.filter((f) => f.size <= MAX_INLINE_IMAGE_BYTES);
    if (usable.length === 0) return;
    let added: InlineImage[];
    try {
      added = await Promise.all(
        usable.map(async (f) => ({ id: newInlineImageId(), name: f.name || "bild.png", dataUrl: await readFileAsDataUrl(f) }))
      );
    } catch (e) {
      notify({ intent: "error", title: "Bild konnte nicht gelesen werden", body: errorText(e) });
      return;
    }
    const current = tabRef.current;

    if ((current.format ?? "rich") === "rich") {
      const editor = editorRef.current;
      if (!editor) return;
      editor.focus();
      if (dropPoint) {
        const range = document.caretRangeFromPoint?.(dropPoint.x, dropPoint.y);
        if (range && editor.contains(range.startContainer)) {
          const sel = window.getSelection();
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      }
      const html = added
        .map((img) => `<img src="${img.dataUrl}" alt="${img.name.replace(/"/g, "")}" style="max-width:100%;height:auto;">`)
        .join("<br>");
      document.execCommand("insertHTML", false, html);
      syncBody();
      return;
    }

    const refs = added
      .map((img) =>
        (current.format ?? "rich") === "markdown"
          ? `![${img.name.replace(/[[\]]/g, "")}](cid:${img.id})`
          : `<img src="cid:${img.id}" alt="${img.name.replace(/"/g, "")}" style="max-width:100%;height:auto;">`
      )
      .join("\n");
    // Register the images first, then insert the references (own lines) via the textarea so
    // the insertion is undoable; its input event updates the source.
    const el = sourceRef.current;
    const withImages = { ...current, inlineImages: [...(current.inlineImages ?? []), ...added] };
    tabRef.current = withImages;
    onChange(withImages);
    if (el) insertBlock(el, el.selectionStart, el.selectionEnd, refs);
  };

  // ---- Attachments ----------------------------------------------------------------------------

  const pickAttachments = async () => {
    const selected = await open({ multiple: true, title: "Dateien anhängen" });
    if (!selected) return;
    const files = Array.isArray(selected) ? selected : [selected];
    onChange({
      ...tabRef.current,
      attachments: Array.from(new Set([...tabRef.current.attachments, ...files])),
    });
  };

  /** Files dropped from Explorer: copied into XCMail's outgoing folder, then attached. */
  const attachDroppedFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setStagingCount((n) => n + files.length);
    const results = await Promise.allSettled(files.map((f) => stageAttachment(f)));
    setStagingCount((n) => n - files.length);
    const paths = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    const failed = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    if (failed.length > 0) {
      notify({ intent: "error", title: "Anhang konnte nicht hinzugefügt werden", body: errorText(failed[0].reason) });
    }
    if (paths.length > 0) {
      onChange({
        ...tabRef.current,
        attachments: Array.from(new Set([...tabRef.current.attachments, ...paths])),
      });
    }
  };

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

  const handleDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setFileDragActive(false);
    const files = Array.from(e.dataTransfer.files);
    // Images dropped into the text are embedded; everything else becomes an attachment.
    const inBody = bodyAreaRef.current?.contains(e.target as Node) ?? false;
    const images = inBody ? files.filter((f) => f.type.startsWith("image/") && f.size <= MAX_INLINE_IMAGE_BYTES) : [];
    const others = files.filter((f) => !images.includes(f));
    if (images.length > 0) insertImages(images, { x: e.clientX, y: e.clientY });
    attachDroppedFiles(others);
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (files.length === 0) return;
    // Screenshots etc.: embed as image instead of the browser's default.
    e.preventDefault();
    insertImages(files);
  };

  // ---- Sending ----------------------------------------------------------------------------------

  const buildRequest = () => {
    const current = tabRef.current;
    const currentFormat = current.format ?? "rich";
    const richHtml = editorRef.current?.innerHTML ?? current.bodyHtml;
    const richText = editorRef.current?.innerText ?? current.bodyText;
    const content = currentFormat === "rich" ? richHtml : current.source ?? "";
    const usedImages = pruneInlineImages(content, current.inlineImages ?? []);
    const bodies = buildComposeBodies(currentFormat, current.source ?? "", richHtml, richText, usedImages);
    return {
      accountId: current.accountId,
      to: current.to.join(", "),
      cc: current.cc.length > 0 ? current.cc.join(", ") : null,
      bcc: current.bcc.length > 0 ? current.bcc.join(", ") : null,
      subject: current.subject.trim(),
      bodyText: bodies.bodyText,
      bodyHtml: bodies.bodyHtml,
      attachmentPaths: current.attachments,
      inReplyTo: current.inReplyTo ?? null,
      references: current.references ?? null,
      threadId: current.threadId ?? null,
    };
  };

  const handleSend = async () => {
    const current = tabRef.current;
    if (current.to.length === 0 && current.cc.length === 0 && current.bcc.length === 0) {
      setError("Bitte mindestens einen Empfänger angeben.");
      return;
    }
    if (stagingCount > 0) {
      setError("Anhänge werden noch hinzugefügt – bitte kurz warten.");
      return;
    }
    setSending(true);
    setError("");
    try {
      await api.sendMail(buildRequest());
      onSent(current.id);
      notify({ intent: "success", title: "Nachricht gesendet", body: current.subject.trim() || undefined });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };

  const handleSaveDraft = async () => {
    setSavingDraft(true);
    setError("");
    try {
      await api.saveGmailDraft(buildRequest());
      onSavedDraft(tabRef.current.id);
      notify({ intent: "success", title: "Entwurf in Gmail gespeichert" });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSavingDraft(false);
    }
  };

  const activeAcc = accounts.find((a) => a.id === tab.accountId) ?? accounts[0];

  // Always points at the latest handleSend, so a deferred send sees recipients that were
  // committed by the same keystroke (Strg+Enter inside the recipient field).
  const sendRef = useRef(handleSend);
  sendRef.current = handleSend;

  // Preview of Markdown/HTML, rendered in a sandboxed iframe (no scripts, no app access).
  const previewHtml = useMemo(() => {
    if (format === "rich") return "";
    const html = format === "markdown" ? (source.trim() ? markdownToEmailHtml(source) : "") : source;
    return previewDocument(resolveInlineImages(html, images), surfaceDark);
  }, [format, source, images, surfaceDark]);

  // ---- Context menu of the Markdown/HTML editor -------------------------------------------
  // Replaces the native menu, so it also carries the usual text actions (undo, cut, copy,
  // paste, select all) besides formatting and quick inserts.

  const [sourceMenu, setSourceMenu] = useState<ContextMenuState | null>(null);
  const [tableDialog, setTableDialog] = useState<{ initial?: string[][]; range: TextRange } | null>(null);
  const [codeDialog, setCodeDialog] = useState<{ initialCode: string; range: TextRange } | null>(null);
  const [linkDialog, setLinkDialog] = useState<{ initialText: string; asButton: boolean; range: TextRange } | null>(null);

  /**
   * Runs `fn` once the closing dialog is really gone. While a Fluent dialog animates out it
   * still traps focus, so focusing the textarea (needed for an undoable insert) would fail
   * and the text would land in the vanishing dialog.
   */
  const afterDialogClosed = (fn: () => void) => {
    const startedAt = Date.now();
    const tick = () => {
      if (!document.querySelector("[role=dialog]") || Date.now() - startedAt > 1500) fn();
      else setTimeout(tick, 30);
    };
    setTimeout(tick, 0);
  };

  /** Runs an edit on the textarea with the selection the menu was opened on. */
  const withRange = (range: TextRange, fn: (el: HTMLTextAreaElement) => void) => {
    const el = sourceRef.current;
    if (!el) return;
    el.focus();
    el.setSelectionRange(range.start, range.end);
    fn(el);
  };

  const pasteFromClipboard = async (range: TextRange) => {
    // 1) Native clipboard via the Tauri plugin (works without a browser permission).
    try {
      const clip = await import("@tauri-apps/plugin-clipboard-manager");
      try {
        const image = await clip.readImage();
        const [rgba, size] = await Promise.all([image.rgba(), image.size()]);
        if (size.width > 0 && size.height > 0) {
          // Raw RGBA → PNG via a canvas, then embedded like a pasted screenshot.
          const canvas = document.createElement("canvas");
          canvas.width = size.width;
          canvas.height = size.height;
          canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(rgba), size.width, size.height), 0, 0);
          const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
          if (blob) {
            withRange(range, () => insertImages([new File([blob], "bild.png", { type: "image/png" })]));
            return;
          }
        }
      } catch {
        // no image on the clipboard
      }
      const text = await clip.readText();
      withRange(range, (el) => replaceRange(el, range.start, range.end, text));
      return;
    } catch {
      // plugin not available (e.g. browser preview) → browser API below
    }
    // 2) Browser clipboard API.
    try {
      // Images on the clipboard are embedded like a Strg+V paste; otherwise plain text.
      if (navigator.clipboard.read) {
        const items = await navigator.clipboard.read();
        const images: File[] = [];
        for (const item of items) {
          const type = item.types.find((t) => t.startsWith("image/"));
          if (type) images.push(new File([await item.getType(type)], `bild.${type.split("/")[1]}`, { type }));
        }
        if (images.length > 0) {
          withRange(range, () => insertImages(images));
          return;
        }
      }
      const text = await navigator.clipboard.readText();
      withRange(range, (el) => replaceRange(el, range.start, range.end, text));
    } catch {
      notify({
        intent: "info",
        title: "Bitte mit Strg+V einfügen",
        body: "Der Zugriff auf die Zwischenablage über das Menü wurde vom System verweigert.",
      });
    }
  };

  const openSourceContextMenu = (e: React.MouseEvent<HTMLTextAreaElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const fmt = format as SourceFormat;
    const range: TextRange = { start: el.selectionStart, end: el.selectionEnd };
    const atEnd: TextRange = { start: range.end, end: range.end };
    const selected = el.value.slice(range.start, range.end);
    const hasSelection = selected.length > 0;
    const tabular = hasSelection && looksTabular(selected);
    const block = (text: string) => () => withRange(range, (t) => insertBlock(t, range.start, range.end, text));
    const wrap = (kind: "bold" | "italic" | "strike" | "code") => () =>
      withRange(range, (t) => {
        const [before, after, placeholder] = inlineWrap(fmt, kind);
        wrapSelection(t, before, after, placeholder);
      });

    const items: ContextMenuEntry[] = [
      { label: "Rückgängig (Strg+Z)", icon: <ArrowUndo20Regular />, onClick: () => withRange(range, () => document.execCommand("undo")) },
      { label: "Wiederholen (Strg+Y)", icon: <ArrowRedo20Regular />, onClick: () => withRange(range, () => document.execCommand("redo")) },
      { type: "separator" },
      { label: "Ausschneiden (Strg+X)", icon: <Cut20Regular />, disabled: !hasSelection, onClick: () => withRange(range, () => document.execCommand("cut")) },
      { label: "Kopieren (Strg+C)", icon: <Copy20Regular />, disabled: !hasSelection, onClick: () => withRange(range, () => document.execCommand("copy")) },
      { label: "Einfügen (Strg+V)", icon: <ClipboardPaste20Regular />, onClick: () => pasteFromClipboard(range) },
      { label: "Alles auswählen (Strg+A)", icon: <SelectAllOn20Regular />, onClick: () => withRange({ start: 0, end: el.value.length }, () => {}) },
      { type: "separator" },
      { label: "Fett", icon: <TextBold20Regular />, onClick: wrap("bold") },
      { label: "Kursiv", icon: <TextItalic20Regular />, onClick: wrap("italic") },
      { label: "Durchgestrichen", icon: <TextStrikethrough20Regular />, onClick: wrap("strike") },
      { label: "Inline-Code", icon: <Code20Regular />, onClick: wrap("code") },
      { label: "Link…", icon: <Link20Regular />, onClick: () => setLinkDialog({ initialText: selected, asButton: false, range }) },
      { type: "separator" },
      tabular
        ? {
            label: "Auswahl in Tabelle umwandeln…",
            icon: <Table20Regular />,
            onClick: () => setTableDialog({ initial: parseDelimited(selected), range }),
          }
        : { label: "Tabelle…", icon: <Table20Regular />, onClick: () => setTableDialog({ range }) },
      { label: "Code-Block…", icon: <CodeBlock20Regular />, onClick: () => setCodeDialog({ initialCode: selected, range }) },
      { label: "Überschrift", icon: <TextHeader2Regular />, onClick: block(heading(fmt, selected)) },
      { label: "Nummerierte Liste", icon: <TextNumberListLtr20Regular />, onClick: block(numberedList(fmt, selected)) },
      { label: "Aufgabenliste", icon: <TaskListSquareLtr20Regular />, onClick: block(taskList(fmt, selected)) },
      { label: "Zitat", icon: <TextQuote20Regular />, onClick: block(quote(fmt, selected)) },
      { label: "Trennlinie", icon: <LineHorizontal120Regular />, onClick: () => withRange(atEnd, (t) => insertBlock(t, atEnd.start, atEnd.end, divider(fmt))) },
      { label: "Button…", icon: <Button20Regular />, onClick: () => setLinkDialog({ initialText: selected, asButton: true, range }) },
      { label: "Bild…", icon: <Image20Regular />, onClick: () => withRange(atEnd, () => imageInputRef.current?.click()) },
      ...(fmt === "markdown"
        ? [
            {
              label: "Fußnote",
              icon: <TextFootnote20Regular />,
              onClick: () =>
                withRange(atEnd, (t) => {
                  // Definition at the end first (keeps the cursor position valid), then the marker.
                  const n = nextFootnoteNumber(t.value);
                  const definition = `${t.value.endsWith("\n") ? "\n" : "\n\n"}[^${n}]: Fußnotentext`;
                  replaceRange(t, t.value.length, t.value.length, definition);
                  replaceRange(t, atEnd.start, atEnd.end, `[^${n}]`);
                }),
            } as ContextMenuEntry,
          ]
        : []),
      { label: `Datum (${today()})`, icon: <CalendarToday20Regular />, onClick: () => withRange(atEnd, (t) => replaceRange(t, atEnd.start, atEnd.end, today())) },
    ];
    setSourceMenu({ x: e.clientX, y: e.clientY, items });
  };

  const sourceEditor = (
    <textarea
      ref={sourceRef}
      className="compose-source"
      value={source}
      spellCheck={format === "markdown"}
      aria-label={format === "markdown" ? "Markdown-Text" : "HTML-Quelltext"}
      placeholder={
        format === "markdown"
          ? "# Überschrift\n\n**Fett**, *kursiv*, ~~durchgestrichen~~, `Code`\n\n- Liste\n- [x] Aufgabe erledigt\n- [ ] Aufgabe offen\n\n| Spalte | Wert |\n| --- | --- |\n| A | 1 |\n\n```js\nconsole.log(\"Hallo\");\n```\n\n> Zitat\n\nFußnote[^1]\n\n[^1]: Text der Fußnote"
          : "<p>Hallo,</p>\n<p>hier kannst du <strong>HTML</strong> direkt schreiben.</p>"
      }
      onChange={(e) => setSource(e.target.value)}
      onPaste={handlePaste}
      onContextMenu={openSourceContextMenu}
      onKeyDown={(e) => {
        // Tab indents instead of leaving the field (code blocks, nested lists).
        if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          const el = e.currentTarget;
          replaceRange(el, el.selectionStart, el.selectionEnd, "  ");
        }
      }}
    />
  );

  const preview = (
    <iframe
      title="Vorschau der E-Mail"
      className="compose-preview"
      sandbox=""
      srcDoc={previewHtml}
    />
  );

  return (
    <div
      ref={paneRef}
      style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, background: "var(--colorNeutralBackground1)", position: "relative" }}
      onKeyDown={(e) => {
        // Strg+Enter sends from anywhere in the compose pane (fields or body) — but not from
        // its dialogs (table/code/link), whose events also bubble here through the portal.
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !sending && !(e.target as HTMLElement).closest?.("[role=dialog]")) {
          e.preventDefault();
          requestAnimationFrame(() => sendRef.current());
        }
      }}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "copy";
        if (!fileDragActive) setFileDragActive(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
        setFileDragActive(false);
      }}
      onDrop={handleDrop}
    >
      {fileDragActive && (
        <div className="compose-drop-overlay" aria-hidden="true">
          <ArrowUpload24Regular />
          <span>Loslassen zum Anhängen</span>
          <span className="compose-drop-hint">Bilder in den Text ziehen, um sie einzufügen</span>
        </div>
      )}

      {/* Top Compose Action Bar */}
      <div className="reading-toolbar" ref={toolbarRef} style={{ gap: 6 }}>
        <Tooltip content="Senden (Strg+Enter)" relationship="description">
          <Button appearance="primary" icon={<Send20Regular />} disabled={sending} onClick={handleSend}>
            {sending ? "Sende..." : "Senden"}
          </Button>
        </Tooltip>

        <ToolbarButton
          compact={compact}
          label={savingDraft ? "Speichere..." : compact ? "Als Entwurf speichern" : "Entwurf"}
          appearance="subtle"
          icon={<Save20Regular />}
          disabled={savingDraft}
          onClick={handleSaveDraft}
        />

        <div className="toolbar-divider" />

        <Tooltip content={format === "rich" ? "Fett (Strg+B)" : "Fett"} relationship="label">
          <Button
            appearance="subtle"
            size="small"
            className={format === "rich" && fmt.bold ? "fmt-btn-active" : undefined}
            icon={<TextBold20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFmt("bold")}
          />
        </Tooltip>
        <Tooltip content={format === "rich" ? "Kursiv (Strg+I)" : "Kursiv"} relationship="label">
          <Button
            appearance="subtle"
            size="small"
            className={format === "rich" && fmt.italic ? "fmt-btn-active" : undefined}
            icon={<TextItalic20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFmt("italic")}
          />
        </Tooltip>
        <Tooltip content={format === "rich" ? "Unterstrichen (Strg+U)" : "Unterstrichen"} relationship="label">
          <Button
            appearance="subtle"
            size="small"
            className={format === "rich" && fmt.underline ? "fmt-btn-active" : undefined}
            icon={<TextUnderline20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFmt("underline")}
          />
        </Tooltip>
        <Tooltip content="Aufzählungsliste" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            className={format === "rich" && fmt.list ? "fmt-btn-active" : undefined}
            icon={<TextBulletListLtr20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFmt("insertUnorderedList")}
          />
        </Tooltip>
        <Tooltip content="Bild in den Text einfügen (auch per Einfügen oder Hineinziehen)" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            icon={<Image20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => imageInputRef.current?.click()}
          />
        </Tooltip>
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            insertImages(files);
          }}
        />
        <ToolbarButton
          compact={compact}
          label={compact ? "Dateien anhängen" : "Anhängen"}
          appearance="subtle"
          size="small"
          icon={<Attach20Regular />}
          onClick={pickAttachments}
        />

        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 4 }}>
          <Tooltip content={surfaceDark ? "Helle Schreibfläche" : "Dunkle Schreibfläche"} relationship="label">
            <Button
              appearance="subtle"
              icon={surfaceDark ? <WeatherSunny20Regular /> : <WeatherMoon20Regular />}
              aria-pressed={!surfaceDark}
              onMouseDown={(e) => e.preventDefault()}
              onClick={toggleSurface}
            />
          </Tooltip>
          <ToolbarButton
            compact={compact}
            label={compact ? "Entwurf verwerfen" : "Verwerfen"}
            appearance="subtle"
            icon={<Delete20Regular />}
            onClick={() => onDiscard(tab.id)}
          />
        </div>
      </div>

      {/* Compose Fields */}
      <div style={{ padding: "14px 20px", display: "flex", flexDirection: "column", gap: 10, flex: 1, minHeight: 0, overflowY: "auto" }}>
        {accounts.length > 1 && activeAcc && (
          // Sender as its own row (like Outlook) instead of a cramped toolbar dropdown.
          // A Menu sizes to its content, so full addresses are always readable.
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <Text size={300} style={{ width: 42, opacity: 0.72, flexShrink: 0 }}>
              Von
            </Text>
            <Menu positioning="below-start">
              <MenuTrigger disableButtonEnhancement>
                <MenuButton
                  appearance="subtle"
                  size="small"
                  title={activeAcc.email}
                  style={{ minWidth: 0, maxWidth: "100%", justifyContent: "flex-start", fontWeight: 400 }}
                >
                  <span className="text-ellipsis">
                    {activeAcc.displayName && activeAcc.displayName !== activeAcc.email
                      ? `${activeAcc.displayName} <${activeAcc.email}>`
                      : activeAcc.email}
                  </span>
                </MenuButton>
              </MenuTrigger>
              <MenuPopover>
                <MenuList
                  checkedValues={{ sender: [tab.accountId] }}
                  onCheckedValueChange={(_, d) => {
                    const id = d.checkedItems[0];
                    if (id) onChange({ ...tab, accountId: id });
                  }}
                >
                  {accounts.map((a) => (
                    <MenuItemRadio key={a.id} name="sender" value={a.id}>
                      {a.email}
                    </MenuItemRadio>
                  ))}
                </MenuList>
              </MenuPopover>
            </Menu>
          </div>
        )}

        <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
          <Text size={300} style={{ width: 42, paddingTop: 7, opacity: 0.72, flexShrink: 0 }}>
            An
          </Text>
          <EmailChipInput
            accountId={tab.accountId}
            values={tab.to}
            onChange={(to) => onChange({ ...tabRef.current, to })}
            placeholder="Empfänger eingeben (Space / Enter / Komma)..."
          />
          <Button appearance="subtle" size="small" onClick={() => setShowCcBcc((v) => !v)} style={{ marginTop: 3 }}>
            Cc/Bcc
          </Button>
        </div>

        {showCcBcc && (
          <>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <Text size={300} style={{ width: 42, paddingTop: 7, opacity: 0.72, flexShrink: 0 }}>
                Cc
              </Text>
              <EmailChipInput
                accountId={tab.accountId}
                values={tab.cc}
                onChange={(cc) => onChange({ ...tabRef.current, cc })}
                placeholder="Cc hinzufügen..."
              />
            </div>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <Text size={300} style={{ width: 42, paddingTop: 7, opacity: 0.72, flexShrink: 0 }}>
                Bcc
              </Text>
              <EmailChipInput
                accountId={tab.accountId}
                values={tab.bcc}
                onChange={(bcc) => onChange({ ...tabRef.current, bcc })}
                placeholder="Bcc hinzufügen..."
              />
            </div>
          </>
        )}

        <Input
          placeholder="Betreff hinzufügen"
          value={tab.subject}
          onChange={(_, d) => onChange({ ...tabRef.current, subject: d.value })}
          appearance="underline"
          style={{ fontSize: 16, fontWeight: 600 }}
        />

        {(tab.attachments.length > 0 || stagingCount > 0) && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
            {tab.attachments.map((p) => (
              <div
                key={p}
                title={p}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--colorNeutralStroke2)",
                  fontSize: 12,
                }}
              >
                <Attach20Regular style={{ fontSize: 14, opacity: 0.7 }} />
                <span>{p.split(/[\\/]/).pop()}</span>
                <button
                  type="button"
                  aria-label={`Anhang ${p.split(/[\\/]/).pop()} entfernen`}
                  title="Anhang entfernen"
                  onClick={() => onChange({ ...tabRef.current, attachments: tabRef.current.attachments.filter((x) => x !== p) })}
                  style={{ background: "transparent", border: "none", cursor: "pointer", color: "inherit", display: "flex" }}
                >
                  <Dismiss16Regular />
                </button>
              </div>
            ))}
            {stagingCount > 0 && (
              <Text size={200} style={{ opacity: 0.7 }}>
                {stagingCount === 1 ? "1 Anhang wird hinzugefügt..." : `${stagingCount} Anhänge werden hinzugefügt...`}
              </Text>
            )}
          </div>
        )}

        {error && (
          <Text size={200} style={{ color: "var(--colorPaletteRedForeground1)" }}>
            {error}
          </Text>
        )}

        {/* Format: rich text, Markdown or HTML */}
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <TabList
            size="small"
            selectedValue={format}
            onTabSelect={(_, d) => switchFormat(d.value as ComposeFormat)}
            aria-label="Format der Nachricht"
          >
            {(Object.keys(COMPOSE_FORMAT_LABELS) as ComposeFormat[]).map((f) => (
              <Tab key={f} value={f}>
                {COMPOSE_FORMAT_LABELS[f]}
              </Tab>
            ))}
          </TabList>
          {format !== "rich" && (
            <TabList
              size="small"
              appearance="subtle"
              selectedValue={effectiveView}
              onTabSelect={(_, d) => setSourceView(d.value as SourceView)}
              aria-label="Ansicht"
            >
              <Tab value="edit">Bearbeiten</Tab>
              <Tab value="preview">Vorschau</Tab>
              <Tab value="split">Geteilt</Tab>
            </TabList>
          )}
        </div>

        {/* One writing surface for all formats (no extra box for Markdown/HTML); the
            dark/light toggle switches its colours. */}
        <div ref={bodyAreaRef} className={`compose-surface ${surfaceDark ? "dark" : "light"}`}>
          {format === "rich" ? (
            <div
              ref={editorRef}
              className="compose-editor"
              contentEditable
              role="textbox"
              aria-multiline="true"
              aria-label="Nachricht"
              onInput={syncBody}
              onKeyUp={refreshFormatState}
              onMouseUp={refreshFormatState}
              onPaste={handlePaste}
            />
          ) : effectiveView === "edit" ? (
            sourceEditor
          ) : effectiveView === "preview" ? (
            preview
          ) : (
            <div style={{ flex: 1, display: "flex", gap: 10, minWidth: 0 }}>
              <div style={{ flex: 1, display: "flex", minWidth: 0 }}>{sourceEditor}</div>
              <div className="compose-split-divider" aria-hidden="true" />
              <div style={{ flex: 1, display: "flex", minWidth: 0 }}>{preview}</div>
            </div>
          )}
        </div>
      </div>

      <ContextMenu menu={sourceMenu} onClose={() => setSourceMenu(null)} />

      {tableDialog && (
        <TableBuilderDialog
          initial={tableDialog.initial}
          onClose={() => setTableDialog(null)}
          onInsert={(table) => {
            const { range } = tableDialog;
            setTableDialog(null);
            const text = format === "markdown" ? tableToMarkdown(table) : tableToHtml(table);
            afterDialogClosed(() => withRange(range, (t) => insertBlock(t, range.start, range.end, text)));
          }}
        />
      )}

      {codeDialog && (
        <CodeBlockDialog
          initialCode={codeDialog.initialCode}
          onClose={() => setCodeDialog(null)}
          onInsert={(code, language) => {
            const { range } = codeDialog;
            setCodeDialog(null);
            const text = codeBlock(format as SourceFormat, code, language);
            afterDialogClosed(() => withRange(range, (t) => insertBlock(t, range.start, range.end, text)));
          }}
        />
      )}

      {linkDialog && (
        <LinkDialog
          initialText={linkDialog.initialText}
          asButtonDefault={linkDialog.asButton}
          onClose={() => setLinkDialog(null)}
          onInsert={(text, url, asButton) => {
            const { range } = linkDialog;
            setLinkDialog(null);
            const snippet = link(format as SourceFormat, text, url, asButton);
            afterDialogClosed(() =>
              withRange(range, (t) =>
                asButton ? insertBlock(t, range.start, range.end, snippet) : replaceRange(t, range.start, range.end, snippet)
              )
            );
          }}
        />
      )}
    </div>
  );
}
