import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
  Avatar,
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Skeleton,
  SkeletonItem,
  Spinner,
  Text,
  Tooltip,
} from "@fluentui/react-components";
import {
  Archive20Regular,
  Folder20Regular,
  ShieldError20Regular,
  ArrowDown16Regular,
  ArrowResetRegular,
  ArrowForward20Regular,
  ArrowReply20Regular,
  ArrowReplyAll20Regular,
  ArrowUp16Regular,
  Attach16Regular,
  CalendarAdd20Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Code20Regular,
  Copy20Regular,
  Delete20Regular,
  Dismiss12Regular,
  Document20Regular,
  Edit20Regular,
  FolderArrowRight20Regular,
  Image20Regular,
  Important20Regular,
  Info20Regular,
  Keyboard20Regular,
  Link20Regular,
  Mail20Regular,
  MoreHorizontal20Regular,
  MailInbox20Regular,
  MailInboxAll20Regular,
  MailRead20Regular,
  MailUnread20Regular,
  Open20Regular,
  PanelLeft20Regular,
  People20Regular,
  Pin16Filled,
  Pin16Regular,
  Save20Regular,
  Search20Regular,
  SelectAllOn20Regular,
  Send20Regular,
  Star20Filled,
  Star20Regular,
  Tag20Regular,
  WeatherMoon20Regular,
  WeatherSunny20Regular,
} from "@fluentui/react-icons";
import { save } from "@tauri-apps/plugin-dialog";
import { ComposePane, type ComposeDraftTab } from "../components/ComposePane";
import { ContextMenu, type ContextMenuEntry, type ContextMenuState } from "../components/ContextMenu";
import { RawSourceDialog } from "../components/RawSourceDialog";
import { loadPaneWidth, ResizeHandle, savePaneWidth } from "../components/ResizeHandle";
import { SenderAvatar } from "../components/SenderAvatar";
import { ThreadRow } from "../components/ThreadRow";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  Account,
  api,
  ComposeRequest,
  FolderCounts,
  formatFileSize,
  formatRelativeDate,
  getDateGroup,
  MailMessage,
  MailThreadSummary,
  openAttachmentSafely,
  type ImapFolderInfo,
} from "../api/tauri";
import { ToolbarButton, useFitLevel } from "../components/ToolbarButton";
import { errorText, useNotify } from "../components/Notifications";
import { getPref, MARK_READ_DELAY_MS, usePref } from "../prefs";

/** Email addresses in a raw header value like `"Doe, J." <j@x.de>, k@y.de`. */
function extractAddresses(raw: string): string[] {
  return raw.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? [];
}

/** Display names of IMAP folder labels ("FOLDER:<name>"), filled when their folders load. */
const imapFolderNames = new Map<string, string>([
  ["INBOX", "Posteingang"],
  ["SPAM", "Spam"],
]);

function folderLabelOf(folderId: string): string {
  if (folderId === "ALL_INBOXES") return "Alle Posteingänge";
  const imapName = imapFolderNames.get(folderId);
  if (imapName) return imapName;
  if (folderId.startsWith("FOLDER:")) return folderId.slice("FOLDER:".length);
  return DEFAULT_FOLDER_DEFS.find((f) => f.id === folderId)?.label ?? folderId;
}

/** True when keyboard shortcuts must not fire because the user is typing or in a menu/dialog. */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el.closest("input, textarea, select, [role='menu'], [role='dialog']")) return true;
  return false;
}

const THREAD_PAGE_SIZE = 100;

/** Folders that only show mail with the INBOX label (archiving removes a thread from them). */
const INBOX_FOLDERS = new Set(["ALL_INBOXES", "PRIMARY", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES"]);
/** Inbox tabs a conversation can be moved between (drag onto a folder, "Verschieben nach"). */
const CATEGORY_FOLDERS = new Set(["PRIMARY", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES"]);

const SHORTCUTS: [string, string][] = [
  ["J / ↓", "Nächste E-Mail"],
  ["K / ↑", "Vorherige E-Mail"],
  ["E", "Archivieren"],
  ["Entf / #", "Löschen"],
  ["R", "Antworten"],
  ["A", "Allen antworten"],
  ["F", "Weiterleiten"],
  ["S", "Stern setzen / entfernen"],
  ["U", "Gelesen / ungelesen"],
  ["Strg+N", "Neue E-Mail"],
  ["Strg+Enter", "Senden (beim Verfassen)"],
  ["Strg+F", "Suchen"],
  ["F5", "Synchronisieren"],
  ["?", "Diese Übersicht"],
];

interface Props {
  /** False while another section (calendar, contacts, …) is shown; the view stays mounted. */
  active: boolean;
  /** Searches Gmail on the server for the current search text. */
  onSearchGmail: () => void;
  accounts: Account[];
  activeAccount: Account | null;
  onSelectAccount: (account: Account) => void;
  appTheme: "dark" | "light";
  autoLoadRemoteImages: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  composeTabs: ComposeDraftTab[];
  activeRightTabId: string;
  onSelectRightTab: (tabId: string) => void;
  onUpdateComposeTab: (tab: ComposeDraftTab) => void;
  onCloseComposeTab: (tabId: string) => void;
  onComposeSent: (tabId: string) => void;
  searchQuery: string;
  refreshTick: number;
  onOpenCompose: (template?: Partial<ComposeRequest>) => void;
  onCreateEventFromMail: (msg: MailMessage) => void;
  onAccountsUpdated: () => void;
}

interface FolderDef {
  /** Unread count from FolderCounts.folders (IMAP folders). */
  countLabel?: string;
  id: string;
  label: string;
  icon: ReactNode;
  countKey: Exclude<keyof FolderCounts, "folders"> | null;
}

interface FavoriteFolderRef {
  accountId: string;
  folderId: string;
}

interface SidebarPrefs {
  favorites: FavoriteFolderRef[];
  favoritesCollapsed: boolean;
  collapsedAccounts: Record<string, boolean>;
  folderOrder: string[];
}

const DEFAULT_FOLDER_DEFS: FolderDef[] = [
  { id: "PRIMARY", label: "Allgemein", icon: <MailInbox20Regular />, countKey: "primary" },
  { id: "CATEGORY_PROMOTIONS", label: "Werbung", icon: <Tag20Regular />, countKey: "promotions" },
  { id: "CATEGORY_SOCIAL", label: "Soziale Netzwerke", icon: <People20Regular />, countKey: "social" },
  { id: "CATEGORY_UPDATES", label: "Benachrichtigungen", icon: <Info20Regular />, countKey: "updates" },
  { id: "STARRED", label: "Markiert", icon: <Star20Regular />, countKey: "starred" },
  { id: "IMPORTANT", label: "Wichtig", icon: <Important20Regular />, countKey: "important" },
  { id: "SENT", label: "Gesendet", icon: <Send20Regular />, countKey: null },
  { id: "DRAFT", label: "Entwürfe", icon: <Document20Regular />, countKey: "drafts" },
  { id: "ALL", label: "Alle E-Mails", icon: <Mail20Regular />, countKey: null },
  { id: "TRASH", label: "Papierkorb", icon: <Delete20Regular />, countKey: null },
];

/** Standard folders of an IMAP account; the archive, spam and the user's own folders are
 * added from the server's folder list (`folderDefsFor`). */
const IMAP_INBOX_DEF: FolderDef = { id: "INBOX", label: "Posteingang", icon: <MailInbox20Regular />, countKey: "inbox" };
const IMAP_SPAM_DEF: FolderDef = { id: "SPAM", label: "Spam", icon: <ShieldError20Regular />, countKey: null };

/** Labels that are folders on an IMAP server (a message is in exactly one of them). */
function isImapFolderLabel(label: string): boolean {
  return label === "INBOX" || label === "TRASH" || label === "SPAM" || label.startsWith("FOLDER:");
}

const SIDEBAR_PREFS_KEY = "xcmail.sidebarPrefs.v1";

// Drag & drop payload types (HTML5 DnD; needs `dragDropEnabled: false` in tauri.conf.json,
// otherwise Tauri swallows drag events on Windows).
const DND_FAVORITE = "application/x-xcmail-fav"; // "accountId:folderId" of a favorite row
const DND_FOLDER = "application/x-xcmail-folder"; // JSON { accountId, folderId } of an account folder
const DND_THREAD = "application/x-xcmail-thread"; // JSON { accountId, threadId }

type DropPosition = "before" | "after";

/** Upper half of the hovered row = insert before it, lower half = after it. */
function dropPositionOf(e: React.DragEvent<HTMLElement>): DropPosition {
  const rect = e.currentTarget.getBoundingClientRect();
  return e.clientY < rect.top + rect.height / 2 ? "before" : "after";
}

/** Moves list[from] next to list[to] so it ends up exactly where the drop marker was shown. */
function moveInList<T>(list: T[], from: number, to: number, position: DropPosition): T[] {
  if (from < 0 || to < 0 || from === to) return list;
  const copy = [...list];
  const [moved] = copy.splice(from, 1);
  let insertAt = to + (position === "after" ? 1 : 0);
  if (from < insertAt) insertAt -= 1;
  copy.splice(insertAt, 0, moved);
  return copy;
}

function loadSidebarPrefs(): SidebarPrefs {
  try {
    const raw = localStorage.getItem(SIDEBAR_PREFS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SidebarPrefs>;
      const validIds = DEFAULT_FOLDER_DEFS.map((f) => f.id);
      const order = Array.isArray(parsed.folderOrder)
        ? [
            ...parsed.folderOrder.filter((id) => validIds.includes(id)),
            ...validIds.filter((id) => !parsed.folderOrder!.includes(id)),
          ]
        : validIds;
      return {
        favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
        favoritesCollapsed: Boolean(parsed.favoritesCollapsed),
        collapsedAccounts: parsed.collapsedAccounts ?? {},
        folderOrder: order,
      };
    }
  } catch {}
  return {
    favorites: [],
    favoritesCollapsed: false,
    collapsedAccounts: {},
    folderOrder: DEFAULT_FOLDER_DEFS.map((f) => f.id),
  };
}

interface MessageCardProps {
  message: MailMessage;
  expanded: boolean;
  darkCanvas: boolean;
  autoLoadRemoteImages: boolean;
  accounts: Account[];
  onToggleExpand: () => void;
  onToggleDarkCanvas: () => void;
  onReply: (m: MailMessage) => void;
  onReplyAll: (m: MailMessage) => void;
  onForward: (m: MailMessage) => void;
  /** A mailto: link in the mail was clicked. */
  onMailto: (address: string) => void;
  onOpenContextMenu: (menu: ContextMenuState) => void;
}

function ThreadMessageCard({
  message,
  expanded,
  darkCanvas,
  autoLoadRemoteImages,
  accounts,
  onToggleExpand,
  onToggleDarkCanvas,
  onReply,
  onReplyAll,
  onForward,
  onMailto,
  onOpenContextMenu,
}: MessageCardProps) {
  const [allowRemoteImages, setAllowRemoteImages] = useState(autoLoadRemoteImages);
  const [renderedHtml, setRenderedHtml] = useState("");
  const [renderError, setRenderError] = useState("");
  const [hasBlockedImages, setHasBlockedImages] = useState(false);
  // 0 until the mail's real height is known (a placeholder shows meanwhile), so the card
  // doesn't first appear small and then visibly grow.
  const [frameHeight, setFrameHeight] = useState(0);
  const [rawSourceOpen, setRawSourceOpen] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    setAllowRemoteImages(autoLoadRemoteImages);
  }, [autoLoadRemoteImages]);

  const visibleAttachments = message.attachments.filter((a) => {
    if (a.isInline) return false;
    if (a.contentId && message.bodyHtml.includes(`cid:${a.contentId}`)) return false;
    if (a.mimeType.startsWith("image/") && a.fileName && message.bodyHtml.includes(`cid:${a.fileName}`)) return false;
    return true;
  });

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    api
      .renderMailHtml(message.accountId, message.id, allowRemoteImages, darkCanvas)
      .then((res) => {
        if (!cancelled) {
          setRenderedHtml(res.html);
          setHasBlockedImages(res.hasBlockedRemoteImages);
          setRenderError("");
        }
      })
      .catch((e) => {
        if (!cancelled) setRenderError(errorText(e));
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, message.id, message.accountId, allowRemoteImages, darkCanvas]);

  const observerRef = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    return () => observerRef.current?.disconnect();
  }, []);

  // Documents already set up (listeners, observer); srcDoc changes create a new document.
  const preparedDocs = useRef(new WeakSet<Document>());

  const measureFrame = (doc: Document) => {
    const root = doc.getElementById("xc-root") ?? doc.body;
    if (!root) return;
    // Content height only — not max() with the frame's own box, and no extra margin: both
    // fed the iframe's size back into the measurement.
    const h = Math.ceil(root.scrollHeight);
    if (h > 0) setFrameHeight((prev) => (Math.abs(prev - h) > 1 ? h : prev));
  };

  /**
   * Prepares a freshly parsed mail document (runs as soon as it is parsed, not only after
   * all images loaded): neutralises viewport-relative heights, measures, observes size
   * changes and routes links/keys/right-clicks through the app.
   */
  const prepareFrame = () => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc || !doc.body || !doc.getElementById("xc-root")) return false;
    if (preparedDocs.current.has(doc)) {
      measureFrame(doc);
      return true;
    }
    preparedDocs.current.add(doc);

    // Heights in vh / 100% refer to the iframe's own height, which we set from the content:
    // e.g. `min-height:100vh` made a mail grow by itself forever. Mail clients like Gmail
    // don't apply viewport units either, so drop them (inline styles and <style> rules).
    const style = doc.createElement("style");
    style.textContent = "html,body{height:auto!important;min-height:0!important;}";
    doc.head?.appendChild(style);
    const viewportUnit = /\d\s*(vh|vmin|vmax|dvh|svh|lvh)\b/i;
    const stripViewportHeights = (decl: CSSStyleDeclaration) => {
      for (const prop of ["height", "min-height", "max-height"]) {
        if (viewportUnit.test(decl.getPropertyValue(prop))) decl.removeProperty(prop);
      }
    };
    doc.querySelectorAll<HTMLElement>("[style*='vh'], [style*='vmin'], [style*='vmax']").forEach((el) =>
      stripViewportHeights(el.style)
    );
    const walkRules = (rules: CSSRuleList) => {
      for (const rule of Array.from(rules)) {
        if (rule instanceof CSSStyleRule) stripViewportHeights(rule.style);
        else if ("cssRules" in rule) walkRules((rule as CSSGroupingRule).cssRules);
      }
    };
    for (const sheet of Array.from(doc.styleSheets)) {
      try {
        walkRules(sheet.cssRules);
      } catch {
        // cross-origin sheet (blocked by the mail CSP anyway)
      }
    }

    const root = doc.getElementById("xc-root") ?? doc.body;
    measureFrame(doc);
    observerRef.current?.disconnect();
    const ro = new ResizeObserver(() => measureFrame(doc));
    ro.observe(root);
    observerRef.current = ro;

    // Link clicks go through the app: http(s) via open_external_url (which checks the
    // scheme), mailto: opens a compose tab. Without this the WebView handled them as popups
    // outside the sandbox and without any check.
    doc.addEventListener("click", (ev) => {
      const link = (ev.target as HTMLElement | null)?.closest("a") as HTMLAnchorElement | null;
      if (!link) return;
      ev.preventDefault();
      const href = link.getAttribute("href")?.trim() ?? "";
      if (/^mailto:/i.test(href)) {
        onMailto(decodeURIComponent(href.slice(7).split("?")[0]));
      } else if (/^https?:\/\//i.test(href)) {
        api.openExternalUrl(href).catch(() => {});
      }
      // Anything else (anchors, cid:, javascript:, …) is ignored.
    });

    // Keys pressed while the mail has focus are handed to the app, so shortcuts work there
    // too and F5 / Strg+R / Strg+P can't reload or print the WebView (losing unsent drafts).
    doc.addEventListener("keydown", (ev) => {
      const forwarded = new KeyboardEvent("keydown", {
        key: ev.key,
        code: ev.code,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        altKey: ev.altKey,
        shiftKey: ev.shiftKey,
        bubbles: true,
        cancelable: true,
      });
      const ctrl = ev.ctrlKey || ev.metaKey;
      const blocked = ev.key === "F5" || (ctrl && ["r", "p", "f", "n", "w"].includes(ev.key.toLowerCase()));
      if (!window.dispatchEvent(forwarded) || blocked) ev.preventDefault();
    });

    // Intercept right-click inside the email iframe for rich native context menu
    doc.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      const rect = iframe.getBoundingClientRect();
      const x = rect.left + ev.clientX;
      const y = rect.top + ev.clientY;
      const target = ev.target as HTMLElement | null;
      const img = target?.closest("img") as HTMLImageElement | null;
      const link = target?.closest("a") as HTMLAnchorElement | null;
      const selection = doc.getSelection()?.toString().trim() ?? "";

      const items: ContextMenuEntry[] = [];

      if (img?.src) {
        const imgSrc = img.src;
        if (imgSrc.startsWith("http://") || imgSrc.startsWith("https://")) {
          items.push({
            label: "Bild im Browser öffnen",
            icon: <Open20Regular />,
            onClick: () => api.openExternalUrl(imgSrc),
          });
          items.push({
            label: "Bildadresse kopieren",
            icon: <Link20Regular />,
            onClick: () => navigator.clipboard.writeText(imgSrc),
          });
        }
        items.push({
          label: "Bild speichern unter…",
          icon: <Save20Regular />,
          onClick: async () => {
            const path = await save({
              title: "Bild speichern",
              defaultPath: "bild.png",
              filters: [{ name: "Bilder", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }],
            });
            if (path) await api.saveImageFromSrc(imgSrc, path);
          },
        });
        items.push({ type: "separator" });
      }

      if (link?.href && (link.href.startsWith("http://") || link.href.startsWith("https://") || link.href.startsWith("mailto:"))) {
        const href = link.href;
        items.push({
          label: "Link im Browser öffnen",
          icon: <Open20Regular />,
          onClick: () => api.openExternalUrl(href),
        });
        items.push({
          label: "Link-Adresse kopieren",
          icon: <Link20Regular />,
          onClick: () => navigator.clipboard.writeText(href),
        });
        items.push({ type: "separator" });
      }

      if (selection) {
        items.push({
          label: "Kopieren",
          icon: <Copy20Regular />,
          onClick: () => navigator.clipboard.writeText(selection),
        });
      }

      items.push({
        label: "Alles auswählen",
        icon: <SelectAllOn20Regular />,
        onClick: () => {
          const sel = doc.getSelection();
          if (sel) {
            const range = doc.createRange();
            range.selectNodeContents(root);
            sel.removeAllRanges();
            sel.addRange(range);
          }
        },
      });
      items.push({
        label: darkCanvas ? "Helle E-Mail-Ansicht" : "Dunkle E-Mail-Ansicht",
        icon: darkCanvas ? <WeatherSunny20Regular /> : <WeatherMoon20Regular />,
        onClick: onToggleDarkCanvas,
      });
      items.push({ type: "separator" });
      items.push({
        label: "Antworten",
        icon: <ArrowReply20Regular />,
        onClick: () => onReply(message),
      });
      items.push({
        label: "Allen antworten",
        icon: <ArrowReplyAll20Regular />,
        onClick: () => onReplyAll(message),
      });
      items.push({
        label: "Weiterleiten",
        icon: <ArrowForward20Regular />,
        onClick: () => onForward(message),
      });
      items.push({ type: "separator" });
      items.push({
        label: "Original anzeigen",
        icon: <Code20Regular />,
        onClick: () => setRawSourceOpen(true),
      });

      onOpenContextMenu({ x, y, items });
    });
    return true;
  };

  // `load` fires only after all images; by then the frame is already set up — just measure
  // again for the final size.
  const handleFrameLoad = () => {
    prepareFrame();
  };

  // Set up as soon as the new document is parsed instead of waiting for `load`, so the mail
  // shows at its real height right away. Polls a few frames until the srcdoc is in place.
  useEffect(() => {
    if (!renderedHtml) return;
    setFrameHeight(0);
    let frames = 0;
    let handle = 0;
    const poll = () => {
      const doc = iframeRef.current?.contentDocument;
      const ready = doc && doc.readyState !== "loading" && doc.getElementById("xc-root");
      if (ready && prepareFrame()) return;
      if (++frames < 120) handle = requestAnimationFrame(poll);
    };
    handle = requestAnimationFrame(poll);
    return () => cancelAnimationFrame(handle);
  }, [renderedHtml]);

  // Rendered outside the clickable card/header: React events bubble out of the dialog's
  // portal to its React parents, so a click inside it would toggle the card.
  const rawSourceDialog = rawSourceOpen ? (
    <RawSourceDialog message={message} onClose={() => setRawSourceOpen(false)} />
  ) : null;

  if (!expanded) {
    return (
      <>
        <div className="thread-card collapsed" onClick={onToggleExpand}>
          <div style={{ display: "flex", alignItems: "flex-start", gap: 12 }}>
            <SenderAvatar
              name={message.fromName}
              email={message.fromEmail}
              accounts={accounts}
              size={36}
              style={{ marginTop: 2 }}
            />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Text weight="semibold" size={300} title={message.fromEmail}>
                  {message.fromName}
                </Text>
                {visibleAttachments.length > 0 && <Attach16Regular style={{ opacity: 0.65 }} />}
                <Text size={200} style={{ opacity: 0.65 }}>
                  {formatRelativeDate(message.dateUnixMs)}
                </Text>
              </div>
              <div className="thread-snippet" style={{ marginTop: 3 }}>
                {message.snippet || message.bodyText}
              </div>
            </div>
          </div>
        </div>
        {rawSourceDialog}
      </>
    );
  }

  return (
    <>
      <div className="thread-card">
        <div className="thread-card-header" onClick={onToggleExpand}>
          <SenderAvatar
            name={message.fromName}
            email={message.fromEmail}
            accounts={accounts}
            size={36}
          />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
              <Text weight="semibold" size={300}>
                {message.fromName}
              </Text>
              {/* The address matters (phishing look-alikes), so it is always shown and can be
                  selected/copied without toggling the card. */}
              {message.fromEmail && message.fromEmail.toLowerCase() !== message.fromName.toLowerCase() && (
                <Text
                  size={200}
                  className="sender-address"
                  title={message.fromEmail}
                  onClick={(e) => e.stopPropagation()}
                >
                  &lt;{message.fromEmail}&gt;
                </Text>
              )}
              <Text
                size={200}
                style={{ opacity: 0.65 }}
                title={new Date(message.dateUnixMs).toLocaleString("de-DE", { dateStyle: "full", timeStyle: "short" })}
              >
                {formatRelativeDate(message.dateUnixMs)}
              </Text>
            </div>
            <Text size={200} style={{ opacity: 0.65 }} block truncate>
              An: {message.toRaw}
            </Text>
          </div>

          <div style={{ display: "flex", gap: 2 }} onClick={(e) => e.stopPropagation()}>
            <Tooltip content="Antworten" relationship="label">
              <Button appearance="subtle" size="small" icon={<ArrowReply20Regular />} onClick={() => onReply(message)} />
            </Tooltip>
            <Tooltip content="Allen antworten" relationship="label">
              <Button appearance="subtle" size="small" icon={<ArrowReplyAll20Regular />} onClick={() => onReplyAll(message)} />
            </Tooltip>
            <Tooltip content="Weiterleiten" relationship="label">
              <Button appearance="subtle" size="small" icon={<ArrowForward20Regular />} onClick={() => onForward(message)} />
            </Tooltip>
            <Tooltip content="Original anzeigen" relationship="label">
              <Button appearance="subtle" size="small" icon={<Code20Regular />} onClick={() => setRawSourceOpen(true)} />
            </Tooltip>
          </div>
        </div>

        <div style={{ padding: "0 16px 14px", display: "flex", flexDirection: "column", gap: 10 }}>
          {hasBlockedImages && (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                padding: "8px 12px",
                borderRadius: 8,
                background: "var(--colorNeutralBackground2)",
                border: "1px solid var(--colorNeutralStroke2)",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                <Image20Regular />
                <Text size={200}>Externe Bilder wurden aus Datenschutzgründen blockiert.</Text>
              </div>
              <Button size="small" appearance="secondary" onClick={() => setAllowRemoteImages(true)}>
                Bilder laden
              </Button>
            </div>
          )}

          {visibleAttachments.length > 0 && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {visibleAttachments.map((att) => (
                <Button
                  key={att.id}
                  size="small"
                  appearance="secondary"
                  icon={<Attach16Regular />}
                  onClick={() => openAttachmentSafely(att)}
                >
                  {att.fileName} ({formatFileSize(att.sizeBytes)})
                </Button>
              ))}
            </div>
          )}

          {renderError && (
            <MessageBar intent="error">
              <MessageBarBody>Die E-Mail konnte nicht angezeigt werden: {renderError}</MessageBarBody>
            </MessageBar>
          )}

          <div className="email-frame-wrapper">
            {frameHeight === 0 && !renderError && (
              <Skeleton aria-label="E-Mail wird geladen" style={{ padding: "6px 2px" }}>
                <SkeletonItem size={16} style={{ width: "70%", marginBottom: 10 }} />
                <SkeletonItem size={12} style={{ width: "95%", marginBottom: 8 }} />
                <SkeletonItem size={12} style={{ width: "88%", marginBottom: 8 }} />
                <SkeletonItem size={12} style={{ width: "60%" }} />
              </Skeleton>
            )}
            {/* No allow-scripts (and never add it: together with allow-same-origin the mail
                would run with the app's privileges). No popup flags: links are routed through
                the app in prepareFrame. */}
            <iframe
              ref={iframeRef}
              title={`E-Mail von ${message.fromName}: ${message.subject}`}
              className="email-iframe"
              scrolling="no"
              style={{ height: frameHeight, overflow: "hidden", display: "block" }}
              sandbox="allow-same-origin"
              srcDoc={renderedHtml}
              onLoad={handleFrameLoad}
            />
          </div>
        </div>
      </div>
      {rawSourceDialog}
    </>
  );
}

export function MailView({
  active,
  onSearchGmail,
  accounts,
  activeAccount,
  onSelectAccount,
  appTheme,
  autoLoadRemoteImages,
  sidebarOpen,
  onToggleSidebar,
  composeTabs,
  activeRightTabId,
  onSelectRightTab,
  onUpdateComposeTab,
  onCloseComposeTab,
  onComposeSent,
  searchQuery,
  refreshTick,
  onOpenCompose,
  onCreateEventFromMail,
  onAccountsUpdated,
}: Props) {
  const [folder, setFolder] = useState("PRIMARY");
  const [countsByAccount, setCountsByAccount] = useState<Record<string, FolderCounts>>({});
  const [imapFolders, setImapFolders] = useState<Record<string, ImapFolderInfo[]>>({});
  const [allInboxesCount, setAllInboxesCount] = useState(0);
  const [threads, setThreads] = useState<MailThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  // How many threads the list loads; "Ältere E-Mails laden" raises it in steps.
  const [threadLimit, setThreadLimit] = useState(THREAD_PAGE_SIZE);
  const [selectedThread, setSelectedThread] = useState<MailThreadSummary | null>(null);
  const [messages, setMessages] = useState<MailMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [messagesReload, setMessagesReload] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const notify = useNotify();
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [showMiddleMessages, setShowMiddleMessages] = useState(false);
  const mailCanvas = usePref("mailCanvas");
  const [darkCanvas, setDarkCanvas] = useState(appTheme === "dark" && mailCanvas === "auto");
  const [dragOverFolderKey, setDragOverFolderKey] = useState<string | null>(null);
  // Row currently hovered while reordering, and on which side the dragged folder would land.
  const [reorderOver, setReorderOver] = useState<{ key: string; position: DropPosition } | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  // The reading toolbar collapses labels in two steps instead of pushing buttons out of view:
  // first the secondary actions, then everything (labels stay available as tooltips).
  // Collapses only as far as needed to stay on one line (see useFitLevel):
  // 1 = Termin + Verschieben as icons, 2 = also Archivieren/Löschen/Allen antworten,
  // 3 = everything (labels stay available as tooltips), 4 = the small view actions on the
  // right (read, star, shortcuts, light/dark) move into a "…" menu.
  const [readingToolbarRef, readingFitLevel] = useFitLevel<HTMLDivElement>(4);
  const readingToolbarMinorCompact = readingFitLevel >= 1;
  const readingToolbarCompact = readingFitLevel >= 2;
  const readingToolbarAllCompact = readingFitLevel >= 3;
  const readingToolbarOverflow = readingFitLevel >= 4;
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [sidebarPrefs, setSidebarPrefs] = useState<SidebarPrefs>(() => loadSidebarPrefs());
  const [folderWidth, setFolderWidth] = useState(() => loadPaneWidth("mail.folder", 232, 170, 360));
  const [threadWidth, setThreadWidth] = useState(() => loadPaneWidth("mail.thread", 368, 270, 560));

  const updateSidebarPrefs = (updater: (prev: SidebarPrefs) => SidebarPrefs) => {
    setSidebarPrefs((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(SIDEBAR_PREFS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  // Seed default favorite (Primary inbox of first account) once if empty and accounts exist
  useEffect(() => {
    if (accounts.length > 0 && sidebarPrefs.favorites.length === 0 && !localStorage.getItem(SIDEBAR_PREFS_KEY)) {
      // (IMAP accounts: "PRIMARY" shows as their Posteingang, see findFolderDef.)
      updateSidebarPrefs((prev) => ({
        ...prev,
        favorites: [{ accountId: accounts[0].id, folderId: "PRIMARY" }],
      }));
    }
  }, [accounts.length]);

  const orderedFolders = useMemo(() => {
    const map = new Map(DEFAULT_FOLDER_DEFS.map((f) => [f.id, f]));
    return sidebarPrefs.folderOrder.map((id) => map.get(id)).filter((f): f is FolderDef => Boolean(f));
  }, [sidebarPrefs.folderOrder]);

  const isFavorite = (accountId: string, folderId: string) =>
    sidebarPrefs.favorites.some((f) => f.accountId === accountId && f.folderId === folderId);

  const toggleFavorite = (accountId: string, folderId: string) => {
    updateSidebarPrefs((prev) => {
      const exists = prev.favorites.some((f) => f.accountId === accountId && f.folderId === folderId);
      return {
        ...prev,
        favorites: exists
          ? prev.favorites.filter((f) => !(f.accountId === accountId && f.folderId === folderId))
          : [...prev.favorites, { accountId, folderId }],
      };
    });
  };

  const favKey = (f: FavoriteFolderRef) => `${f.accountId}:${f.folderId}`;

  const reorderFavorite = (fromKey: string, toKey: string, position: DropPosition) => {
    if (fromKey === toKey) return;
    updateSidebarPrefs((prev) => {
      const idxFrom = prev.favorites.findIndex((f) => favKey(f) === fromKey);
      const idxTo = prev.favorites.findIndex((f) => favKey(f) === toKey);
      return { ...prev, favorites: moveInList(prev.favorites, idxFrom, idxTo, position) };
    });
  };

  /** Dropping an account folder onto the favorites pins it at that spot (or moves it there if already pinned). */
  const addFavoriteAt = (fav: FavoriteFolderRef, toKey: string | null, position: DropPosition) => {
    updateSidebarPrefs((prev) => {
      const without = prev.favorites.filter((f) => favKey(f) !== favKey(fav));
      const idxTo = toKey ? without.findIndex((f) => favKey(f) === toKey) : -1;
      const insertAt = idxTo < 0 ? without.length : idxTo + (position === "after" ? 1 : 0);
      const next = [...without];
      next.splice(insertAt, 0, fav);
      return { ...prev, favorites: next, favoritesCollapsed: false };
    });
  };

  const moveFavoriteStep = (accountId: string, folderId: string, delta: -1 | 1) => {
    updateSidebarPrefs((prev) => {
      const idx = prev.favorites.findIndex((f) => f.accountId === accountId && f.folderId === folderId);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= prev.favorites.length) return prev;
      const copy = [...prev.favorites];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return { ...prev, favorites: copy };
    });
  };

  const reorderFolderOrder = (fromId: string, toId: string, position: DropPosition) => {
    if (fromId === toId) return;
    // Only Gmail's standard folders have an order; IMAP folders follow the server.
    if (!sidebarPrefs.folderOrder.includes(fromId) || !sidebarPrefs.folderOrder.includes(toId)) return;
    updateSidebarPrefs((prev) => ({
      ...prev,
      folderOrder: moveInList(prev.folderOrder, prev.folderOrder.indexOf(fromId), prev.folderOrder.indexOf(toId), position),
    }));
  };

  const resetFolderOrder = () => {
    updateSidebarPrefs((prev) => ({ ...prev, folderOrder: DEFAULT_FOLDER_DEFS.map((f) => f.id) }));
  };

  const clearDragState = () => {
    setReorderOver(null);
    setDragOverFolderKey(null);
    setDraggingKey(null);
  };

  const moveFolderStep = (folderId: string, delta: -1 | 1) => {
    updateSidebarPrefs((prev) => {
      const idx = prev.folderOrder.indexOf(folderId);
      const target = idx + delta;
      if (idx < 0 || target < 0 || target >= prev.folderOrder.length) return prev;
      const copy = [...prev.folderOrder];
      const [moved] = copy.splice(idx, 1);
      copy.splice(target, 0, moved);
      return { ...prev, folderOrder: copy };
    });
  };

  const ALL_CATEGORIES = [
    "CATEGORY_PERSONAL",
    "CATEGORY_PROMOTIONS",
    "CATEGORY_SOCIAL",
    "CATEGORY_UPDATES",
  ];

  // All thread actions below act on the whole conversation (Gmail threads API), not just its
  // newest message, so e.g. deleting a 5-message thread no longer leaves 4 behind.
  const moveToCategory = async (accountId: string, threadId: string, targetFolderId: string) => {
    const targetCategory = targetFolderId === "PRIMARY" ? "CATEGORY_PERSONAL" : targetFolderId;
    if (!ALL_CATEGORIES.includes(targetCategory)) return;
    const target = folderLabelOf(targetFolderId);

    // The labels before the move: the undo puts back exactly these.
    let before: string[];
    try {
      before = await api.getThreadLabels(accountId, threadId);
    } catch {
      before = [];
    }
    const otherTabs = ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES"].filter((c) => c !== targetCategory);
    const alreadyThere =
      before.includes("INBOX") &&
      !otherTabs.some((c) => before.includes(c)) &&
      (targetCategory === "CATEGORY_PERSONAL" || before.includes(targetCategory));
    if (alreadyThere) {
      notify({ intent: "info", title: `Schon in „${target}“`, body: subjectOf(accountId, threadId) });
      return;
    }

    // Out of the trash or spam too, so the conversation really ends up in that tab.
    const removeLabels = [
      ...ALL_CATEGORIES.filter((c) => c !== targetCategory),
      ...["TRASH", "SPAM"].filter((l) => before.includes(l)),
    ];
    const addLabels = ["INBOX", targetCategory];
    // Undo: re-add what the move removed, remove what it added that wasn't there before.
    const undoAdd = removeLabels.filter((l) => before.includes(l));
    const undoRemove = addLabels.filter((l) => !before.includes(l));
    const from = sourceFolderLabel(before);

    await removeThreadWithUndo(accountId, threadId, {
      // It leaves the list when an inbox tab other than the target is shown.
      removesFromList: (CATEGORY_FOLDERS.has(folder) || folder === "TRASH" || folder === "SPAM") && folder !== targetFolderId,
      run: () => api.modifyThreadLabels(accountId, threadId, addLabels, removeLabels),
      undo: () => api.modifyThreadLabels(accountId, threadId, undoAdd, undoRemove),
      doneTitle: from ? `Von „${from}“ nach „${target}“ verschoben` : `Nach „${target}“ verschoben`,
      errorTitle: "Verschieben fehlgeschlagen",
    });
  };

  /** Moves a conversation of an IMAP account to another server folder (with undo). */
  const moveToImapFolder = async (accountId: string, threadId: string, target: string) => {
    let before: string[];
    try {
      before = await api.getThreadLabels(accountId, threadId);
    } catch {
      before = [];
    }
    // The folder the conversation is in (own sent copies don't move, see the backend).
    const current = before.find((l) => isImapFolderLabel(l));
    const to = folderLabelOf(target);
    if (current === target) {
      notify({ intent: "info", title: `Schon in „${to}“`, body: subjectOf(accountId, threadId) });
      return;
    }
    const from = current ? folderLabelOf(current) : "";
    await removeThreadWithUndo(accountId, threadId, {
      removesFromList: folder !== target && folder !== "ALL" && folder !== "STARRED",
      run: () => api.modifyThreadLabels(accountId, threadId, [target], current ? [current] : []),
      undo: () => (current ? api.modifyThreadLabels(accountId, threadId, [current], [target]) : Promise.resolve()),
      doneTitle: from ? `Von „${from}“ nach „${to}“ verschoben` : `Nach „${to}“ verschoben`,
      errorTitle: "Verschieben fehlgeschlagen",
    });
  };

  /** Short description of a conversation for toasts: its subject. */
  const subjectOf = (accountId: string, threadId: string): string | undefined => {
    const t = threads.find((x) => x.accountId === accountId && x.threadId === threadId);
    if (!t) return undefined;
    const subject = t.subject.trim() || "(Kein Betreff)";
    return subject.length > 80 ? `${subject.slice(0, 79)}…` : subject;
  };

  /** Which inbox tab a conversation with these labels is in (empty when not in the inbox). */
  const sourceFolderLabel = (labels: string[]): string => {
    if (!labels.includes("INBOX")) return labels.includes("TRASH") ? folderLabelOf("TRASH") : "";
    for (const c of ["CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES"]) {
      if (labels.includes(c)) return folderLabelOf(c);
    }
    return folderLabelOf("PRIMARY");
  };

  useEffect(() => {
    setDarkCanvas(appTheme === "dark" && mailCanvas === "auto");
  }, [appTheme, mailCanvas]);

  // Typing in the search box shouldn't run a query per keystroke; clearing it applies at once.
  const [debouncedSearch, setDebouncedSearch] = useState(searchQuery);
  useEffect(() => {
    if (!searchQuery.trim()) {
      setDebouncedSearch(searchQuery);
      return;
    }
    const timer = window.setTimeout(() => setDebouncedSearch(searchQuery), 250);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  // loadThreads/loadCounts read their inputs from this ref, so callers holding an old closure
  // (effects, handlers resumed after an await) still load what is selected *now*.
  const loadInputs = useRef({ folder, accountId: activeAccount?.id ?? null, search: debouncedSearch, accounts, limit: threadLimit });
  loadInputs.current = { folder, accountId: activeAccount?.id ?? null, search: debouncedSearch, accounts, limit: threadLimit };
  // Only the newest request may update the state; older responses that arrive late
  // (fast folder clicks, typing) are dropped.
  const threadsRequestSeq = useRef(0);
  // Folder|account|search the currently shown `threads` belong to.
  const loadedViewKey = useRef<string | null>(null);
  const countsRequestSeq = useRef(0);

  const loadThreads = async () => {
    const seq = ++threadsRequestSeq.current;
    const { folder: f, accountId, search, limit } = loadInputs.current;
    const viewKey = `${f}|${f === "ALL_INBOXES" ? "" : accountId}|${search}`;
    setLoadingThreads(true);
    try {
      const list = await api.listThreads(f === "ALL_INBOXES" ? null : accountId, f, search, limit);
      if (seq === threadsRequestSeq.current) {
        setThreads(list);
        setListError(null);
        loadedViewKey.current = viewKey;
      }
    } catch (e) {
      if (seq === threadsRequestSeq.current) {
        setListError(errorText(e));
        // A failed refresh keeps the visible mails; a failed switch to another folder/search
        // must not leave the previous folder's mails under the new heading.
        if (loadedViewKey.current !== viewKey) setThreads([]);
      }
    } finally {
      if (seq === threadsRequestSeq.current) setLoadingThreads(false);
    }
  };

  const loadCounts = async () => {
    const seq = ++countsRequestSeq.current;
    const accs = loadInputs.current.accounts;
    let allCounts: FolderCounts;
    let perAccCounts: (readonly [string, FolderCounts])[];
    try {
      [allCounts, perAccCounts] = await Promise.all([
        api.getFolderCounts(null),
        Promise.all(accs.map(async (a) => [a.id, await api.getFolderCounts(a.id)] as const)),
      ]);
    } catch {
      return; // counts are secondary; the list shows load errors
    }
    if (seq !== countsRequestSeq.current) return;
    setAllInboxesCount(allCounts.allInboxes);
    const map: Record<string, FolderCounts> = {};
    for (const [id, c] of perAccCounts) map[id] = c;
    setCountsByAccount(map);

    // Folder lists of IMAP accounts (they change when folders are added on the server).
    const imapAccs = accs.filter((a) => a.kind === "imap");
    if (imapAccs.length > 0) {
      const lists = await Promise.all(
        imapAccs.map(async (a) => [a.id, await api.listImapFolders(a.id).catch(() => [])] as const)
      );
      if (seq !== countsRequestSeq.current) return;
      const next: Record<string, ImapFolderInfo[]> = {};
      for (const [id, list] of lists) {
        next[id] = list;
        for (const f of list) if (f.label.startsWith("FOLDER:")) imapFolderNames.set(f.label, f.name);
      }
      setImapFolders(next);
    }
  };

  const loadData = async () => {
    await Promise.all([loadThreads(), loadCounts()]);
  };

  // A different folder, account or search starts again with the first page.
  useEffect(() => {
    setThreadLimit(THREAD_PAGE_SIZE);
  }, [activeAccount?.id, folder, debouncedSearch]);

  useEffect(() => {
    loadThreads();
  }, [activeAccount?.id, accounts.length, folder, debouncedSearch, refreshTick, threadLimit]);

  // Folder counts don't depend on the folder or the search text.
  useEffect(() => {
    loadCounts();
  }, [accounts.length, refreshTick]);

  useEffect(() => {
    // Clear the previous conversation right away: otherwise toolbar actions would still hit
    // thread A while thread B is already highlighted and loading.
    setMessages([]);
    setExpandedIds({});
    setShowMiddleMessages(false);
    setMessagesError(null);
    if (!selectedThread) {
      setMessagesLoading(false);
      return;
    }
    setMessagesLoading(true);
    let cancelled = false;
    let markReadTimer: number | undefined;
    (async () => {
      let msgs: MailMessage[];
      try {
        msgs = await api.getThreadMessages(selectedThread.accountId, selectedThread.threadId);
      } catch (e) {
        if (!cancelled) {
          setMessagesError(errorText(e));
          setMessagesLoading(false);
        }
        return;
      }
      if (cancelled) return;
      setMessagesLoading(false);
      setMessages(msgs);
      const latest = msgs[msgs.length - 1];
      setExpandedIds(latest ? { [latest.id]: true } : {});
      setShowMiddleMessages(false);

      // Einstellungen → Lesen: right away, after the conversation stayed open a moment, or
      // only by hand (U / toolbar).
      const markRead = getPref("markRead");
      if (msgs.some((m) => m.isUnread) && markRead !== "manual") {
        const { accountId, threadId } = selectedThread;
        const apply = async () => {
          if (cancelled) return;
          await api.modifyThreadLabels(accountId, threadId, [], ["UNREAD"]).catch(() => {});
          loadData();
          onAccountsUpdated();
        };
        if (markRead === "delay") markReadTimer = window.setTimeout(apply, MARK_READ_DELAY_MS);
        else await apply();
      }
    })();
    return () => {
      cancelled = true;
      if (markReadTimer !== undefined) window.clearTimeout(markReadTimer);
    };
  }, [selectedThread?.threadId, selectedThread?.accountId, messagesReload]);

  const groupedThreads = useMemo(() => {
    const groups: { label: string; items: MailThreadSummary[] }[] = [];
    for (const t of threads) {
      const g = getDateGroup(t.latestDateUnixMs);
      const last = groups[groups.length - 1];
      if (last && last.label === g) last.items.push(t);
      else groups.push({ label: g, items: [t] });
    }
    return groups;
  }, [threads]);

  const latestMessage = messages[messages.length - 1] ?? null;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const patchThread = (t: MailThreadSummary, patch: Partial<MailThreadSummary>) => {
    setThreads((prev) =>
      prev.map((x) => (x.accountId === t.accountId && x.threadId === t.threadId ? { ...x, ...patch } : x))
    );
  };

  // Star/read toggles update the row at once and only roll back if Gmail rejects the change;
  // afterwards just the counts are refreshed instead of reloading the whole list.
  const toggleStar = async (e: React.MouseEvent | null, t: MailThreadSummary) => {
    e?.stopPropagation();
    patchThread(t, { isStarred: !t.isStarred });
    try {
      if (t.isStarred) {
        // Unstar the whole conversation; otherwise an older starred message keeps it starred.
        await api.modifyThreadLabels(t.accountId, t.threadId, [], ["STARRED"]);
      } else {
        // Like Gmail: starring marks the newest message.
        await api.modifyMessageLabels(t.accountId, t.latestMessageId, ["STARRED"], []);
      }
    } catch (err) {
      patchThread(t, { isStarred: t.isStarred });
      notify({ intent: "error", title: "Stern konnte nicht geändert werden", body: errorText(err) });
      return;
    }
    loadCounts();
  };

  const toggleUnread = async (e: React.MouseEvent | null, t: MailThreadSummary) => {
    e?.stopPropagation();
    patchThread(t, { isUnread: !t.isUnread });
    try {
      if (t.isUnread) {
        await api.modifyThreadLabels(t.accountId, t.threadId, [], ["UNREAD"]);
      } else {
        // Like Gmail: marking unread flags the newest message.
        await api.modifyMessageLabels(t.accountId, t.latestMessageId, ["UNREAD"], []);
      }
    } catch (err) {
      patchThread(t, { isUnread: t.isUnread });
      notify({ intent: "error", title: "Lesestatus konnte nicht geändert werden", body: errorText(err) });
      return;
    }
    loadCounts();
    onAccountsUpdated();
  };

  /** The thread to show after `threadId` leaves the list: the next one, else the previous. */
  const neighbourOf = (accountId: string, threadId: string): MailThreadSummary | null => {
    const idx = threads.findIndex((x) => x.accountId === accountId && x.threadId === threadId);
    if (idx < 0) return null;
    return threads[idx + 1] ?? threads[idx - 1] ?? null;
  };

  /**
   * Shared flow for archive / delete: remove the row at once, move the reading pane on to the
   * next conversation, run the Gmail call (restoring the list on failure) and offer undo.
   */
  const removeThreadWithUndo = async (
    accountId: string,
    threadId: string,
    options: { removesFromList: boolean; run: () => Promise<void>; undo: () => Promise<void>; doneTitle: string; errorTitle: string }
  ) => {
    // If the thread stays visible in this folder (e.g. archiving in "Alle E-Mails") it stays
    // selected; otherwise the next conversation opens, like in Gmail/Outlook.
    if (options.removesFromList) {
      if (selectedThread?.accountId === accountId && selectedThread.threadId === threadId) {
        setSelectedThread(neighbourOf(accountId, threadId));
      }
      setThreads((prev) => prev.filter((x) => !(x.accountId === accountId && x.threadId === threadId)));
    }
    // Read before the row leaves the list.
    const subject = subjectOf(accountId, threadId);
    try {
      await options.run();
    } catch (e) {
      notify({ intent: "error", title: options.errorTitle, body: errorText(e) });
      await loadData();
      return;
    }
    notify({
      intent: "success",
      title: options.doneTitle,
      body: subject,
      action: {
        label: "Rückgängig",
        onClick: async () => {
          try {
            await options.undo();
            notify({ intent: "info", title: "Rückgängig gemacht", body: subject });
          } catch (e) {
            notify({ intent: "error", title: "Rückgängig fehlgeschlagen", body: errorText(e) });
          }
          await loadData();
          onAccountsUpdated();
        },
      },
    });
    await loadData();
    onAccountsUpdated();
  };

  const archiveThread = (accountId: string, threadId: string) =>
    removeThreadWithUndo(accountId, threadId, {
      removesFromList: INBOX_FOLDERS.has(folder),
      run: () => api.modifyThreadLabels(accountId, threadId, [], ["INBOX"]),
      undo: () => api.modifyThreadLabels(accountId, threadId, ["INBOX"], []),
      doneTitle: "Archiviert",
      errorTitle: "Archivieren fehlgeschlagen",
    });

  const trashThread = (accountId: string, threadId: string) => {
    let wasInInbox = false;
    return removeThreadWithUndo(accountId, threadId, {
      removesFromList: folder !== "TRASH",
      run: async () => {
        wasInInbox = await api.trashThread(accountId, threadId);
      },
      undo: () => api.untrashThread(accountId, threadId, wasInInbox),
      doneTitle: "In den Papierkorb verschoben",
      errorTitle: "Löschen fehlgeschlagen",
    });
  };

  // Stable handlers for the memoized ThreadRow (they always see the current state).
  const selectThreadRow = useStableCallback((t: MailThreadSummary) => {
    setSelectedThread(t);
    onSelectRightTab("reader");
  });
  const archiveThreadRow = useStableCallback((t: MailThreadSummary) => archiveThread(t.accountId, t.threadId));
  const trashThreadRow = useStableCallback((t: MailThreadSummary) => trashThread(t.accountId, t.threadId));
  const toggleUnreadRow = useStableCallback(toggleUnread);
  const toggleStarRow = useStableCallback(toggleStar);
  const openThreadContextMenu = useStableCallback((at: { x: number; y: number }, t: MailThreadSummary) => {
    setContextMenu({
      x: at.x,
      y: at.y,
      items: [
        {
          label: t.isUnread ? "Als gelesen markieren" : "Als ungelesen markieren",
          icon: t.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />,
          onClick: () => toggleUnread(null, t),
        },
        {
          label: t.isStarred ? "Stern entfernen" : "Mit Stern markieren",
          icon: t.isStarred ? <Star20Filled /> : <Star20Regular />,
          onClick: () => toggleStar(null, t),
        },
        { type: "separator" },
        ...moveTargetsFor(t.accountId).map((target) => ({
          label: `Nach ${target.label.replace(" (Posteingang)", "")} verschieben`,
          icon: target.icon,
          onClick: () => moveTo(t.accountId, t.threadId, target.id),
        })),
        { type: "separator" },
        {
          label: "Absender-E-Mail kopieren",
          icon: <Copy20Regular />,
          onClick: () => navigator.clipboard.writeText(t.fromEmail),
        },
        {
          label: "Archivieren (E)",
          icon: <Archive20Regular />,
          onClick: () => archiveThread(t.accountId, t.threadId),
        },
        {
          label: "Löschen (Entf)",
          icon: <Delete20Regular />,
          danger: true,
          onClick: () => trashThread(t.accountId, t.threadId),
        },
      ],
    });
  });

  const ownAddresses = useMemo(() => new Set(accounts.map((a) => a.email.toLowerCase())), [accounts]);

  const openReply = (m: MailMessage, to: string[], cc: string[]) => {
    const subj = m.subject.toLowerCase().startsWith("re:") ? m.subject : `Re: ${m.subject}`;
    onOpenCompose({
      accountId: m.accountId,
      to: to.join(", "),
      cc: cc.length > 0 ? cc.join(", ") : null,
      subject: subj,
      bodyText: `\n\n--- Ursprüngliche Nachricht von ${m.fromRaw} ---\n${m.bodyText}`,
      inReplyTo: m.messageIdHeader,
      references: m.messageIdHeader,
      threadId: m.threadId,
    });
  };

  const handleReply = (m: MailMessage | null) => {
    if (!m) return;
    // Replying to your own sent mail goes to its recipients (like Gmail), not to yourself.
    const fromMe = ownAddresses.has(m.fromEmail.toLowerCase());
    const to = fromMe ? extractAddresses(m.toRaw) : [m.fromEmail];
    openReply(m, to.length > 0 ? to : [m.fromEmail], []);
  };

  const handleReplyAll = (m: MailMessage | null) => {
    if (!m) return;
    const seen = new Set<string>();
    const pick = (list: string[]) =>
      list.filter((addr) => {
        const key = addr.toLowerCase();
        if (ownAddresses.has(key) || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    const fromMe = ownAddresses.has(m.fromEmail.toLowerCase());
    const to = pick(fromMe ? extractAddresses(m.toRaw) : [m.fromEmail, ...extractAddresses(m.toRaw)]);
    const cc = pick(extractAddresses(m.ccRaw));
    openReply(m, to.length > 0 ? to : [m.fromEmail], cc);
  };

  const handleMailto = (address: string) => {
    onOpenCompose({ accountId: selectedThread?.accountId ?? activeAccount?.id, to: address });
  };

  // The selected thread as currently shown in the list (star/unread may have changed since).
  const selectedSummary = selectedThread
    ? threads.find((x) => x.accountId === selectedThread.accountId && x.threadId === selectedThread.threadId) ??
      selectedThread
    : null;

  /** Keyboard navigation in the thread list (J/K, arrows). Keeps the row in view and focused. */
  const moveSelection = (delta: 1 | -1) => {
    if (threads.length === 0) return;
    const idx = selectedThread
      ? threads.findIndex((x) => x.accountId === selectedThread.accountId && x.threadId === selectedThread.threadId)
      : -1;
    const nextIdx = idx < 0 ? (delta > 0 ? 0 : threads.length - 1) : Math.min(threads.length - 1, Math.max(0, idx + delta));
    const next = threads[nextIdx];
    setSelectedThread(next);
    onSelectRightTab("reader");
    requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(
        `[data-thread-key="${CSS.escape(`${next.accountId}:${next.threadId}`)}"]`
      );
      row?.scrollIntoView({ block: "nearest" });
      if (document.activeElement?.closest(".thread-list")) row?.focus();
    });
  };

  const handleShortcut = useStableCallback((e: KeyboardEvent) => {
    if (!active || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTypingTarget(e.target) || isTypingTarget(document.activeElement)) return;
    const inList = Boolean(document.activeElement?.closest(".thread-list"));
    const t = selectedSummary;
    const m = latestMessage;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    switch (key) {
      case "j":
        moveSelection(1);
        break;
      case "k":
        moveSelection(-1);
        break;
      case "ArrowDown":
      case "ArrowUp":
        // Arrows only navigate while the list has focus; elsewhere they scroll as usual.
        if (!inList) return;
        moveSelection(key === "ArrowDown" ? 1 : -1);
        break;
      case "e":
        if (!t) return;
        archiveThread(t.accountId, t.threadId);
        break;
      case "Delete":
      case "#":
        if (!t) return;
        trashThread(t.accountId, t.threadId);
        break;
      case "r":
        if (!m) return;
        handleReply(m);
        break;
      case "a":
        if (!m) return;
        handleReplyAll(m);
        break;
      case "f":
        if (!m) return;
        handleForward(m);
        break;
      case "s":
        if (!t) return;
        toggleStar(null, t);
        break;
      case "u":
        if (!t) return;
        toggleUnread(null, t);
        break;
      case "?":
        setShortcutsOpen(true);
        break;
      default:
        return;
    }
    e.preventDefault();
  });

  useEffect(() => {
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [handleShortcut]);

  const handleForward = (m: MailMessage | null) => {
    if (!m) return;
    const subj = m.subject.toLowerCase().startsWith("fwd:") ? m.subject : `Fwd: ${m.subject}`;
    onOpenCompose({
      accountId: m.accountId,
      to: "",
      subject: subj,
      bodyText: `\n\n--- Weitergeleitete Nachricht ---\nVon: ${m.fromRaw}\nBetreff: ${m.subject}\n\n${m.bodyText}`,
    });
  };

  const selectAccountFolder = (acc: Account, folderId: string) => {
    if (activeAccount?.id !== acc.id) {
      onSelectAccount(acc);
    }
    setFolder(folderId);
  };

  /** The sidebar folders of an account: Gmail's tabs for Google, server folders for IMAP. */
  const folderDefsFor = (acc: Account): FolderDef[] => {
    if (acc.kind !== "imap") return orderedFolders;
    const list = imapFolders[acc.id] ?? [];
    const byId = (id: string) => DEFAULT_FOLDER_DEFS.find((d) => d.id === id)!;
    const archive = list.find((f) => f.role === "archive");
    const own = list.filter((f) => f.label.startsWith("FOLDER:") && f.role !== "archive");
    return [
      IMAP_INBOX_DEF,
      byId("STARRED"),
      byId("SENT"),
      byId("DRAFT"),
      ...(archive ? [{ id: archive.label, label: archive.name, icon: <Archive20Regular />, countKey: null, countLabel: archive.label }] : []),
      ...(list.some((f) => f.label === "SPAM") ? [IMAP_SPAM_DEF] : []),
      byId("TRASH"),
      byId("ALL"),
      ...own.map((f) => ({ id: f.label, label: f.name, icon: <Folder20Regular />, countKey: null, countLabel: f.label })),
    ];
  };

  /** A folder of the account by id; "Allgemein" favorites of IMAP accounts show their inbox. */
  const findFolderDef = (acc: Account, id: string): FolderDef | undefined => {
    const defs = folderDefsFor(acc);
    return defs.find((d) => d.id === id) ?? (acc.kind === "imap" && id === "PRIMARY" ? IMAP_INBOX_DEF : undefined);
  };

  /** Where "Verschieben nach" can move a conversation of this account. */
  const moveTargetsFor = (accountId: string): { id: string; label: string; icon: ReactNode }[] => {
    const acc = accounts.find((a) => a.id === accountId);
    if (acc?.kind === "imap") {
      return folderDefsFor(acc)
        .filter((d) => d.id === "INBOX" || d.id === "SPAM" || d.id.startsWith("FOLDER:"))
        .map((d) => ({ id: d.id, label: d.label, icon: d.icon }));
    }
    return [
      { id: "PRIMARY", label: "Allgemein (Posteingang)", icon: <MailInbox20Regular /> },
      { id: "CATEGORY_PROMOTIONS", label: "Werbung", icon: <Tag20Regular /> },
      { id: "CATEGORY_SOCIAL", label: "Soziale Netzwerke", icon: <People20Regular /> },
      { id: "CATEGORY_UPDATES", label: "Benachrichtigungen", icon: <Info20Regular /> },
    ];
  };

  const moveTo = (accountId: string, threadId: string, target: string) => {
    const acc = accounts.find((a) => a.id === accountId);
    if (acc?.kind === "imap") return moveToImapFolder(accountId, threadId, target);
    return moveToCategory(accountId, threadId, target);
  };

  const renderFolderRow = (acc: Account, f: FolderDef, inFavorites: boolean) => {
    const key = `${inFavorites ? "fav" : "acc"}:${acc.id}:${f.id}`;
    const isActive = folder === f.id && activeAccount?.id === acc.id;
    const accCounts = countsByAccount[acc.id];
    const count = f.countLabel
      ? accCounts?.folders?.[f.countLabel] ?? 0
      : f.countKey && accCounts
        ? accCounts[f.countKey] ?? 0
        : 0;
    const pinned = isFavorite(acc.id, f.id);
    const isDropTarget =
      acc.kind === "imap"
        ? isImapFolderLabel(f.id)
        : f.id === "PRIMARY" ||
          f.id === "CATEGORY_PROMOTIONS" ||
          f.id === "CATEGORY_SOCIAL" ||
          f.id === "CATEGORY_UPDATES" ||
          f.id === "TRASH";

    return (
      <button
        key={key}
        className={[
          "folder-item",
          isActive ? "active" : "",
          dragOverFolderKey === key ? "drag-over" : "",
          reorderOver?.key === key ? `reorder-${reorderOver.position}` : "",
          draggingKey === key ? "dragging" : "",
        ].join(" ")}
        draggable
        title={inFavorites ? undefined : "Ziehen zum Sortieren · Alt+↑/↓"}
        onDragStart={(e) => {
          if (inFavorites) {
            e.dataTransfer.setData(DND_FAVORITE, `${acc.id}:${f.id}`);
          } else {
            e.dataTransfer.setData(DND_FOLDER, JSON.stringify({ accountId: acc.id, folderId: f.id }));
          }
          e.dataTransfer.effectAllowed = "move";
          // Deferred: changing the DOM synchronously in dragstart can cancel the drag in WebView2.
          setTimeout(() => setDraggingKey(key), 0);
        }}
        onDragEnd={clearDragState}
        onKeyDown={(e) => {
          // Keyboard alternative to dragging: Alt+↑ / Alt+↓ moves the focused folder.
          if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
          e.preventDefault();
          const delta = e.key === "ArrowUp" ? -1 : 1;
          if (inFavorites) moveFavoriteStep(acc.id, f.id, delta);
          else moveFolderStep(f.id, delta);
        }}
        onClick={() => selectAccountFolder(acc, f.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setContextMenu({
            x: e.clientX,
            y: e.clientY,
            items: [
              {
                label: pinned ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen",
                icon: pinned ? <Pin16Filled /> : <Pin16Regular />,
                onClick: () => toggleFavorite(acc.id, f.id),
              },
              { type: "separator" },
              {
                label: "Nach oben verschieben (Alt+↑)",
                icon: <ArrowUp16Regular />,
                onClick: () =>
                  inFavorites ? moveFavoriteStep(acc.id, f.id, -1) : moveFolderStep(f.id, -1),
              },
              {
                label: "Nach unten verschieben (Alt+↓)",
                icon: <ArrowDown16Regular />,
                onClick: () =>
                  inFavorites ? moveFavoriteStep(acc.id, f.id, 1) : moveFolderStep(f.id, 1),
              },
              ...(inFavorites
                ? []
                : [
                    { type: "separator" as const },
                    {
                      label: "Ordner-Reihenfolge zurücksetzen",
                      icon: <ArrowResetRegular />,
                      onClick: resetFolderOrder,
                    },
                  ]),
            ],
          });
        }}
        onDragOver={(e) => {
          const types = Array.from(e.dataTransfer.types);
          // Favorites accept favorites (reorder) and account folders (pin at this spot);
          // account folders accept account folders (reorder).
          const isReorder =
            (inFavorites && (types.includes(DND_FAVORITE) || types.includes(DND_FOLDER))) ||
            (!inFavorites && types.includes(DND_FOLDER));
          if (isReorder) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            const position = dropPositionOf(e);
            if (reorderOver?.key !== key || reorderOver.position !== position) {
              setReorderOver({ key, position });
            }
            return;
          }
          if (isDropTarget && types.includes(DND_THREAD)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "move";
            if (dragOverFolderKey !== key) setDragOverFolderKey(key);
          }
        }}
        onDragLeave={(e) => {
          // dragleave also fires when moving onto the row's own icon/label; ignore that.
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          if (dragOverFolderKey === key) setDragOverFolderKey(null);
          if (reorderOver?.key === key) setReorderOver(null);
        }}
        onDrop={async (e) => {
          e.preventDefault();
          const position = dropPositionOf(e);
          clearDragState();

          const favDrag = e.dataTransfer.getData(DND_FAVORITE);
          if (inFavorites && favDrag) {
            reorderFavorite(favDrag, `${acc.id}:${f.id}`, position);
            return;
          }

          const folderRaw = e.dataTransfer.getData(DND_FOLDER);
          if (folderRaw) {
            try {
              const dragged = JSON.parse(folderRaw) as FavoriteFolderRef;
              if (inFavorites) addFavoriteAt(dragged, `${acc.id}:${f.id}`, position);
              else reorderFolderOrder(dragged.folderId, f.id, position);
            } catch {}
            return;
          }

          const threadRaw = e.dataTransfer.getData(DND_THREAD);
          if (isDropTarget && threadRaw) {
            try {
              const payload = JSON.parse(threadRaw) as { accountId: string; threadId: string };
              if (acc.kind === "imap" && payload.accountId !== acc.id) {
                notify({ intent: "info", title: "Nur innerhalb eines Kontos verschiebbar" });
              } else if (f.id === "TRASH") {
                await trashThread(payload.accountId, payload.threadId);
              } else {
                await moveTo(payload.accountId, payload.threadId, f.id);
              }
            } catch {}
          }
        }}
      >
        {f.icon}
        <span style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", lineHeight: 1.25 }}>
          <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {f.label}
          </span>
          {inFavorites && (
            <span
              style={{
                fontSize: 11,
                fontWeight: 400,
                opacity: 0.68,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
              title={acc.email}
            >
              {acc.email}
            </span>
          )}
        </span>
        <span
          className={`folder-fav-btn ${pinned ? "pinned" : ""}`}
          title={pinned ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen"}
          onClick={(e) => {
            e.stopPropagation();
            toggleFavorite(acc.id, f.id);
          }}
        >
          {pinned ? <Pin16Filled /> : <Pin16Regular />}
        </span>
        {count > 0 && <span className="folder-count">{count}</span>}
      </button>
    );
  };

  const folderLabel =
    folder === "ALL_INBOXES"
      ? "Alle Posteingänge"
      : (activeAccount ? findFolderDef(activeAccount, folder)?.label : undefined) ??
        DEFAULT_FOLDER_DEFS.find((f) => f.id === folder)?.label ??
        folderLabelOf(folder);

  const shouldCollapseMiddle = !showMiddleMessages && messages.length >= 4;
  const hiddenMiddleCount = shouldCollapseMiddle ? messages.length - 3 : 0;

  return (
    <div className="mail-layout">
      {/* Pane 1: Outlook/Gmail Multi-Account Collapsible Folder Tree + Favorites */}
      {sidebarOpen && (
        <>
          <aside className="folder-pane" style={{ width: folderWidth }}>
            <Button
              appearance="primary"
              icon={<Edit20Regular />}
              size="large"
              style={{ borderRadius: 12, marginBottom: 12, justifyContent: "center", flexShrink: 0 }}
              onClick={() => onOpenCompose()}
            >
              Schreiben
            </Button>

            <div className="folder-scroll">
              {/* Unified Inbox */}
              <button
                className={`folder-item ${folder === "ALL_INBOXES" ? "active" : ""}`}
                onClick={() => setFolder("ALL_INBOXES")}
              >
                <MailInboxAll20Regular />
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  Alle Posteingänge
                </span>
                {allInboxesCount > 0 && <span className="folder-count">{allInboxesCount}</span>}
              </button>

              {/* Favorites (collapsible + drag-reorderable) */}
              {/* Shown while an account folder is dragged even without favorites, as a drop zone to pin it. */}
              {(sidebarPrefs.favorites.length > 0 || draggingKey?.startsWith("acc:")) && (
                <>
                  <div className="sidebar-divider" />
                  <button
                    className={`folder-group-header ${reorderOver?.key === "fav-header" ? "drag-over" : ""}`}
                    onClick={() =>
                      updateSidebarPrefs((prev) => ({ ...prev, favoritesCollapsed: !prev.favoritesCollapsed }))
                    }
                    onDragOver={(e) => {
                      if (!Array.from(e.dataTransfer.types).includes(DND_FOLDER)) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      if (reorderOver?.key !== "fav-header") setReorderOver({ key: "fav-header", position: "after" });
                    }}
                    onDragLeave={(e) => {
                      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                      if (reorderOver?.key === "fav-header") setReorderOver(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      clearDragState();
                      try {
                        const raw = e.dataTransfer.getData(DND_FOLDER);
                        if (raw) addFavoriteAt(JSON.parse(raw) as FavoriteFolderRef, null, "after");
                      } catch {}
                    }}
                  >
                    {sidebarPrefs.favoritesCollapsed ? <ChevronRight16Regular /> : <ChevronDown16Regular />}
                    <span>Favoriten</span>
                    {sidebarPrefs.favorites.length === 0 && (
                      <span style={{ fontWeight: 400, opacity: 0.7, marginLeft: 6 }}>Hierher ziehen zum Anheften</span>
                    )}
                  </button>
                  {!sidebarPrefs.favoritesCollapsed &&
                    sidebarPrefs.favorites.map((fav) => {
                      const acc = accounts.find((a) => a.id === fav.accountId);
                      const def = acc ? findFolderDef(acc, fav.folderId) : undefined;
                      if (!acc || !def) return null;
                      return renderFolderRow(acc, def, true);
                    })}
                </>
              )}

              {/* All Connected Accounts (collapsible trees) */}
              {accounts.map((acc) => {
                const isCollapsed = Boolean(sidebarPrefs.collapsedAccounts[acc.id]);
                return (
                  <div key={acc.id}>
                    <div className="sidebar-divider" />
                    <button
                      className="folder-group-header"
                      onClick={() =>
                        updateSidebarPrefs((prev) => ({
                          ...prev,
                          collapsedAccounts: {
                            ...prev.collapsedAccounts,
                            [acc.id]: !prev.collapsedAccounts[acc.id],
                          },
                        }))
                      }
                      title={acc.email}
                    >
                      {isCollapsed ? <ChevronRight16Regular /> : <ChevronDown16Regular />}
                      <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                        {acc.email}
                      </span>
                      {acc.unreadCount > 0 && <span className="folder-count">{acc.unreadCount}</span>}
                    </button>
                    {!isCollapsed && folderDefsFor(acc).map((def) => renderFolderRow(acc, def, false))}
                  </div>
                );
              })}
            </div>
          </aside>
          <ResizeHandle
            width={folderWidth}
            min={170}
            max={360}
            onChange={(w) => {
              setFolderWidth(w);
              savePaneWidth("mail.folder", w);
            }}
          />
        </>
      )}

      {/* Pane 2: Outlook + Gmail Thread List */}
      <section className="thread-pane" style={{ width: threadWidth }}>
        <div
          style={{
            height: 46,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 10px 0 8px",
            borderBottom: "1px solid var(--colorNeutralStroke2)",
            gap: 6,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
            <Tooltip content={sidebarOpen ? "Ordnerleiste ausblenden" : "Ordnerleiste einblenden"} relationship="label">
              <Button appearance="subtle" size="small" icon={<PanelLeft20Regular />} onClick={onToggleSidebar} />
            </Tooltip>
            <Text weight="semibold" size={400} truncate title={debouncedSearch.trim() ? `Ergebnisse für „${debouncedSearch.trim()}“` : folderLabel}>
              {debouncedSearch.trim() ? `Ergebnisse für „${debouncedSearch.trim()}“` : folderLabel}
            </Text>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            {!sidebarOpen && (
              <Tooltip content="Neue E-Mail schreiben" relationship="label">
                <Button appearance="primary" size="small" icon={<Edit20Regular />} onClick={() => onOpenCompose()} />
              </Tooltip>
            )}
            {loadingThreads && <Spinner size="tiny" />}
          </div>
        </div>

        <div className="thread-list" role="listbox" aria-label={debouncedSearch.trim() ? "Suchergebnisse" : `E-Mails in ${folderLabel}`}>
          {listError && (
            <MessageBar intent="error" style={{ margin: 10 }}>
              <MessageBarBody>E-Mails konnten nicht geladen werden: {listError}</MessageBarBody>
              <MessageBarActions>
                <Button size="small" onClick={() => loadThreads()}>
                  Erneut versuchen
                </Button>
              </MessageBarActions>
            </MessageBar>
          )}

          {/* First load: placeholder rows instead of an empty pane with a tiny spinner. */}
          {threads.length === 0 && loadingThreads && !listError && (
            <Skeleton aria-label="E-Mails werden geladen" style={{ padding: "8px 14px" }}>
              {Array.from({ length: 7 }, (_, i) => (
                <div key={i} style={{ display: "flex", gap: 12, padding: "10px 0" }}>
                  <SkeletonItem shape="circle" size={36} />
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 6 }}>
                    <SkeletonItem size={12} style={{ width: "45%" }} />
                    <SkeletonItem size={12} style={{ width: "80%" }} />
                    <SkeletonItem size={12} style={{ width: "65%" }} />
                  </div>
                </div>
              ))}
            </Skeleton>
          )}

          {threads.length === 0 && !loadingThreads && !listError && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                padding: "48px 24px",
                gap: 8,
              }}
            >
              {debouncedSearch.trim() ? (
                <>
                  <Search20Regular style={{ fontSize: 28, opacity: 0.6 }} />
                  <Text align="center" style={{ opacity: 0.75 }}>
                    Keine Treffer für „{debouncedSearch.trim()}“
                  </Text>
                  <Text size={200} align="center" style={{ opacity: 0.6 }}>
                    Gesucht wurde in den bereits synchronisierten E-Mails.
                  </Text>
                  <Button appearance="primary" size="small" icon={<Search20Regular />} onClick={onSearchGmail} disabled={!activeAccount}>
                    In Gmail suchen
                  </Button>
                </>
              ) : (
                <>
                  <Mail20Regular style={{ fontSize: 28, opacity: 0.6 }} />
                  <Text align="center" style={{ opacity: 0.6 }}>
                    Keine Nachrichten in diesem Ordner
                  </Text>
                </>
              )}
            </div>
          )}

          {groupedThreads.map((group) => (
            <div key={group.label} role="group" aria-label={group.label}>
              <div className="date-group-header" aria-hidden="true">
                {group.label}
              </div>
              {group.items.map((t) => (
                <ThreadRow
                  key={`${t.accountId}:${t.threadId}`}
                  thread={t}
                  isSelected={selectedThread?.threadId === t.threadId && selectedThread?.accountId === t.accountId}
                  tabbable={
                    selectedSummary
                      ? selectedSummary.threadId === t.threadId && selectedSummary.accountId === t.accountId
                      : threads[0] === t
                  }
                  accounts={accounts}
                  onSelect={selectThreadRow}
                  onOpenContextMenu={openThreadContextMenu}
                  onArchive={archiveThreadRow}
                  onTrash={trashThreadRow}
                  onToggleUnread={toggleUnreadRow}
                  onToggleStar={toggleStarRow}
                />
              ))}
            </div>
          ))}

          {/* The list is loaded in pages; a full page means there may be more. */}
          {threads.length >= threadLimit && (
            <div style={{ display: "flex", justifyContent: "center", padding: "12px 0 18px" }}>
              <Button
                appearance="secondary"
                size="small"
                disabled={loadingThreads}
                icon={loadingThreads ? <Spinner size="extra-tiny" /> : undefined}
                onClick={() => setThreadLimit((l) => l + THREAD_PAGE_SIZE)}
              >
                Ältere E-Mails laden
              </Button>
            </div>
          )}
        </div>
      </section>

      <ResizeHandle
        width={threadWidth}
        min={270}
        max={560}
        onChange={(w) => {
          setThreadWidth(w);
          savePaneWidth("mail.thread", w);
        }}
      />

      {/* Pane 3: Tabbed Reading Pane + Inline Compose */}
      <main className="reading-pane">
        {composeTabs.length > 0 && (
          <div className="reading-tabs">
            <button
              className={`reading-tab ${activeRightTabId === "reader" ? "active" : ""}`}
              onClick={() => onSelectRightTab("reader")}
              title={latestMessage?.subject ?? "E-Mail lesen"}
            >
              <Mail20Regular style={{ flexShrink: 0 }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {latestMessage?.subject ?? "E-Mail lesen"}
              </span>
            </button>

            {composeTabs.map((ct) => (
              <button
                key={ct.id}
                className={`reading-tab ${activeRightTabId === ct.id ? "active" : ""}`}
                onClick={() => onSelectRightTab(ct.id)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onCloseComposeTab(ct.id);
                  }
                }}
                title={`${ct.subject || "Neue Nachricht"} (Mittelklick oder Strg+W zum Schließen)`}
              >
                <Edit20Regular style={{ flexShrink: 0 }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {ct.subject || "Neue Nachricht"}
                </span>
                <span
                  className="reading-tab-close"
                  title="Tab schließen"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseComposeTab(ct.id);
                  }}
                >
                  <Dismiss12Regular />
                </span>
              </button>
            ))}
          </div>
        )}

        {activeRightTabId !== "reader" && composeTabs.some((t) => t.id === activeRightTabId) ? (
          // key: each compose tab gets its own pane state ("Sende...", errors, Cc/Bcc open).
          <ComposePane
            key={activeRightTabId}
            tab={composeTabs.find((t) => t.id === activeRightTabId)!}
            accounts={accounts}
            appTheme={appTheme}
            onChange={onUpdateComposeTab}
            onSent={onComposeSent}
            onSavedDraft={onComposeSent}
            onDiscard={onCloseComposeTab}
          />
        ) : selectedThread && (messagesLoading || messagesError) ? (
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
            {messagesError ? (
              <MessageBar intent="error">
                <MessageBarBody>Die Unterhaltung konnte nicht geladen werden: {messagesError}</MessageBarBody>
                <MessageBarActions>
                  <Button size="small" onClick={() => setMessagesReload((n) => n + 1)}>
                    Erneut versuchen
                  </Button>
                </MessageBarActions>
              </MessageBar>
            ) : (
              <Spinner label="Wird geladen..." />
            )}
          </div>
        ) : !latestMessage ? (
          <div
            style={{
              flex: 1,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              opacity: 0.55,
              gap: 10,
            }}
          >
            <MailRead20Regular style={{ fontSize: 40 }} />
            <Text size={400}>Wähle eine E-Mail zum Lesen aus</Text>
          </div>
        ) : (
          <>
            <div className="reading-toolbar" ref={readingToolbarRef}>
              <ToolbarButton
                compact={readingToolbarAllCompact}
                label="Antworten"
                appearance="subtle"
                icon={<ArrowReply20Regular />}
                onClick={() => handleReply(latestMessage)}
              />
              <ToolbarButton
                compact={readingToolbarCompact}
                label="Allen antworten"
                appearance="subtle"
                icon={<ArrowReplyAll20Regular />}
                onClick={() => handleReplyAll(latestMessage)}
              />
              <ToolbarButton
                compact={readingToolbarAllCompact}
                label="Weiterleiten"
                appearance="subtle"
                icon={<ArrowForward20Regular />}
                onClick={() => handleForward(latestMessage)}
              />
              <div className="toolbar-divider" />
              <ToolbarButton
                compact={readingToolbarCompact}
                label="Archivieren"
                appearance="subtle"
                icon={<Archive20Regular />}
                onClick={() => archiveThread(latestMessage.accountId, latestMessage.threadId)}
              />
              <ToolbarButton
                compact={readingToolbarCompact}
                label="Löschen"
                appearance="subtle"
                icon={<Delete20Regular />}
                onClick={() => trashThread(latestMessage.accountId, latestMessage.threadId)}
              />
              {!readingToolbarOverflow && (
                <ToolbarButton
                  compact={readingToolbarMinorCompact}
                  label={readingToolbarMinorCompact ? "Termin aus E-Mail erstellen" : "Termin"}
                  appearance="subtle"
                  icon={<CalendarAdd20Regular />}
                  onClick={() => onCreateEventFromMail(latestMessage)}
                />
              )}

              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  {readingToolbarMinorCompact ? (
                    <Tooltip content="Verschieben" relationship="label">
                      <Button appearance="subtle" icon={<FolderArrowRight20Regular />} />
                    </Tooltip>
                  ) : (
                    <Button appearance="subtle" icon={<FolderArrowRight20Regular />}>
                      Verschieben
                    </Button>
                  )}
                </MenuTrigger>
                <MenuPopover>
                  <MenuList>
                    {moveTargetsFor(latestMessage.accountId).map((target) => (
                      <MenuItem
                        key={target.id}
                        icon={target.icon as ReactElement}
                        onClick={() => moveTo(latestMessage.accountId, latestMessage.threadId, target.id)}
                      >
                        {target.label}
                      </MenuItem>
                    ))}
                  </MenuList>
                </MenuPopover>
              </Menu>

              {readingToolbarOverflow ? (
                // Narrowest stage: the small view actions move into one "…" menu, so the
                // toolbar still fits on one line at the minimum window size.
                <div style={{ marginLeft: "auto", display: "flex" }}>
                  <Menu>
                    <MenuTrigger disableButtonEnhancement>
                      <Tooltip content="Weitere Aktionen" relationship="label">
                        <Button appearance="subtle" icon={<MoreHorizontal20Regular />} />
                      </Tooltip>
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem icon={<CalendarAdd20Regular />} onClick={() => onCreateEventFromMail(latestMessage)}>
                          Termin aus E-Mail erstellen
                        </MenuItem>
                        {selectedSummary && (
                          <>
                            <MenuItem
                              icon={selectedSummary.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />}
                              onClick={() => toggleUnread(null, selectedSummary)}
                            >
                              {selectedSummary.isUnread ? "Als gelesen markieren (U)" : "Als ungelesen markieren (U)"}
                            </MenuItem>
                            <MenuItem
                              icon={selectedSummary.isStarred ? <Star20Filled style={{ color: "#f5b400" }} /> : <Star20Regular />}
                              onClick={() => toggleStar(null, selectedSummary)}
                            >
                              {selectedSummary.isStarred ? "Stern entfernen (S)" : "Mit Stern markieren (S)"}
                            </MenuItem>
                          </>
                        )}
                        <MenuItem icon={<Keyboard20Regular />} onClick={() => setShortcutsOpen(true)}>
                          Tastenkürzel (?)
                        </MenuItem>
                        <MenuItem
                          icon={darkCanvas ? <WeatherSunny20Regular /> : <WeatherMoon20Regular />}
                          onClick={() => setDarkCanvas((v) => !v)}
                        >
                          {darkCanvas ? "Helle E-Mail-Ansicht (Original)" : "Dunkle E-Mail-Ansicht"}
                        </MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                </div>
              ) : (
              <div style={{ marginLeft: "auto", display: "flex", gap: 2 }}>
                {selectedSummary && (
                  <>
                    <Tooltip content={selectedSummary.isUnread ? "Als gelesen markieren (U)" : "Als ungelesen markieren (U)"} relationship="label">
                      <Button
                        appearance="subtle"
                        icon={selectedSummary.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />}
                        onClick={() => toggleUnread(null, selectedSummary)}
                      />
                    </Tooltip>
                    <Tooltip content={selectedSummary.isStarred ? "Stern entfernen (S)" : "Mit Stern markieren (S)"} relationship="label">
                      <Button
                        appearance="subtle"
                        aria-pressed={selectedSummary.isStarred}
                        icon={selectedSummary.isStarred ? <Star20Filled style={{ color: "#f5b400" }} /> : <Star20Regular />}
                        onClick={() => toggleStar(null, selectedSummary)}
                      />
                    </Tooltip>
                  </>
                )}
                <Tooltip content="Tastenkürzel (?)" relationship="label">
                  <Button appearance="subtle" icon={<Keyboard20Regular />} onClick={() => setShortcutsOpen(true)} />
                </Tooltip>
                <Tooltip
                  content={darkCanvas ? "Helle E-Mail-Ansicht (Original)" : "Dunkle E-Mail-Ansicht"}
                  relationship="label"
                >
                  <Button
                    appearance="subtle"
                    icon={darkCanvas ? <WeatherSunny20Regular /> : <WeatherMoon20Regular />}
                    onClick={() => setDarkCanvas((v) => !v)}
                  />
                </Tooltip>
              </div>
              )}
            </div>

            <div className="reading-content">
              {/* Conversation Subject + Label Pill */}
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", paddingBottom: 4 }}>
                <Text size={600} weight="semibold">
                  {latestMessage.subject}
                </Text>
                <Badge appearance="tint" color="brand">
                  {folderLabel}
                </Badge>
              </div>

              {/* Stacked Gmail-style Message Cards */}
              {/* One flat, keyed list: expanding the hidden middle messages only inserts cards,
                  the visible ones (and their rendered mail) stay mounted. */}
              {messages.map((m, i) => {
                const hidden = shouldCollapseMiddle && i > 0 && i < messages.length - 2;
                if (hidden) {
                  return i === 1 ? (
                    <button
                      key="collapse-bar"
                      type="button"
                      className="thread-collapse-bar"
                      onClick={() => setShowMiddleMessages(true)}
                      title={`${hiddenMiddleCount} weitere Nachrichten anzeigen`}
                      aria-label={`${hiddenMiddleCount} weitere Nachrichten anzeigen`}
                    >
                      <div className="thread-collapse-pill">{hiddenMiddleCount}</div>
                      <div className="thread-collapse-line" />
                    </button>
                  ) : null;
                }
                return (
                  <ThreadMessageCard
                    key={m.id}
                    message={m}
                    expanded={Boolean(expandedIds[m.id])}
                    darkCanvas={darkCanvas}
                    autoLoadRemoteImages={autoLoadRemoteImages}
                    accounts={accounts}
                    onToggleExpand={() => toggleExpand(m.id)}
                    onToggleDarkCanvas={() => setDarkCanvas((v) => !v)}
                    onReply={handleReply}
                    onReplyAll={handleReplyAll}
                    onForward={handleForward}
                    onMailto={handleMailto}
                    onOpenContextMenu={setContextMenu}
                  />
                );
              })}

              {/* Gmail-style Bottom Reply / Forward Pill Buttons */}
              <div style={{ display: "flex", flexWrap: "wrap", gap: 10, paddingTop: 6, paddingBottom: 16 }}>
                <Button
                  appearance="secondary"
                  shape="circular"
                  size="large"
                  icon={<ArrowReply20Regular />}
                  onClick={() => handleReply(latestMessage)}
                >
                  Antworten
                </Button>
                <Button
                  appearance="secondary"
                  shape="circular"
                  size="large"
                  icon={<ArrowReplyAll20Regular />}
                  onClick={() => handleReplyAll(latestMessage)}
                >
                  Allen antworten
                </Button>
                <Button
                  appearance="secondary"
                  shape="circular"
                  size="large"
                  icon={<ArrowForward20Regular />}
                  onClick={() => handleForward(latestMessage)}
                >
                  Weiterleiten
                </Button>
              </div>
            </div>
          </>
        )}
      </main>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />

      <Dialog open={shortcutsOpen} onOpenChange={(_, d) => setShortcutsOpen(d.open)}>
        <DialogSurface style={{ maxWidth: 420 }}>
          <DialogBody>
            <DialogTitle>Tastenkürzel</DialogTitle>
            <DialogContent>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <tbody>
                  {SHORTCUTS.map(([keys, what]) => (
                    <tr key={keys}>
                      <td style={{ padding: "4px 12px 4px 0", whiteSpace: "nowrap" }}>
                        <kbd className="xc-kbd">{keys}</kbd>
                      </td>
                      <td style={{ padding: "4px 0" }}>{what}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DialogContent>
            <DialogActions>
              <Button appearance="primary" onClick={() => setShortcutsOpen(false)}>
                Schließen
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
