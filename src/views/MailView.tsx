import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import {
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
import type { ComposeDraftTab } from "../components/ComposePane";
import { ContextMenu, type ContextMenuEntry, type ContextMenuState } from "../components/ContextMenu";
import { loadPaneWidth, ResizeHandle, savePaneWidth } from "../components/ResizeHandle";
import { SenderAvatar } from "../components/SenderAvatar";
import { VirtualThreadList, type VirtualThreadListHandle } from "../components/VirtualThreadList";
import { useStableCallback } from "../hooks/useStableCallback";

const ComposePane = lazy(() => import("../components/ComposePane").then((m) => ({ default: m.ComposePane })));
const RawSourceDialog = lazy(() =>
  import("../components/RawSourceDialog").then((m) => ({ default: m.RawSourceDialog }))
);

const LAST_FOLDER_KEY = "xcmail.lastFolder.v1";
import {
  Account,
  api,
  ComposeRequest,
  FolderCounts,
  formatFileSize,
  MailMessage,
  MailThreadSummary,
  openAttachmentSafely,
  type ImapFolderInfo,
} from "../api/tauri";
import { ToolbarButton, useFitLevel } from "../components/ToolbarButton";
import { errorText, useNotify } from "../components/Notifications";
import { getPref, MARK_READ_DELAY_MS, usePref } from "../prefs";
import { useLang } from "../i18n";
import {
  folderText,
  formatMailDate,
  formatMailDateLong,
  mailDateGroup,
  mailShortcuts,
  mailText,
  standardFolderName,
  type StandardFolderId,
} from "../i18n/messages/mail";

/** Email addresses in a raw header value like `"Doe, J." <j@x.de>, k@y.de`. */
function extractAddresses(raw: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (addr: string) => {
    const trimmed = addr.trim();
    const key = trimmed.toLowerCase();
    if (!trimmed || seen.has(key)) return;
    seen.add(key);
    out.push(trimmed);
  };
  let cur = "";
  let inQuotes = false;
  let escaped = false;
  const parts: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      cur += ch;
      escaped = false;
    } else if (ch === "\\" && inQuotes) {
      cur += ch;
      escaped = true;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
    } else if ((ch === "," || ch === ";") && !inQuotes) {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) parts.push(cur);
  for (const part of parts) {
    const angle = part.match(/<\s*([^\s<>,;"']+@[^\s<>,;"']+)\s*>/);
    if (angle) {
      add(angle[1]);
    } else {
      const bare = part.match(/[^\s<>,;"']+@[^\s<>,;"']+/);
      if (bare) add(bare[0]);
    }
  }
  return out;
}

function safeDecode(s: string, plusAsSpace = false): string {
  try {
    return decodeURIComponent(plusAsSpace ? s.replace(/\+/g, " ") : s);
  } catch {
    return s;
  }
}

function parseMailtoHref(href: string): Partial<ComposeRequest> {
  const rest = href.replace(/^mailto:/i, "");
  const qIdx = rest.indexOf("?");
  const rawTo = qIdx >= 0 ? rest.slice(0, qIdx) : rest;
  const query = qIdx >= 0 ? rest.slice(qIdx + 1) : "";
  const out: Partial<ComposeRequest> = { to: safeDecode(rawTo) };
  if (query) {
    for (const pair of query.split("&")) {
      if (!pair) continue;
      const eq = pair.indexOf("=");
      const key = (eq >= 0 ? pair.slice(0, eq) : pair).toLowerCase();
      const val = safeDecode(eq >= 0 ? pair.slice(eq + 1) : "", true);
      if (key === "to" && val) out.to = out.to ? `${out.to}, ${val}` : val;
      else if (key === "cc" && val) out.cc = val;
      else if (key === "bcc" && val) out.bcc = val;
      else if (key === "subject") out.subject = val;
      else if (key === "body") out.bodyText = val;
    }
  }
  return out;
}

/** Display names of IMAP folder labels ("FOLDER:<name>"), filled when their folders load. */
const imapFolderNames = new Map<string, string>();

function folderLabelOf(folderId: string): string {
  const imapName = imapFolderNames.get(folderId);
  if (imapName) return imapName;
  if (folderId.startsWith("FOLDER:")) return folderId.slice("FOLDER:".length);
  // Standard folders (incl. ALL_INBOXES, INBOX, SPAM) in the current language.
  return standardFolderName(folderId) ?? folderId;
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
const INBOX_FOLDERS = new Set(["ALL_INBOXES", "INBOX", "PRIMARY", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES"]);
/** Inbox tabs a conversation can be moved between (drag onto a folder, "Verschieben nach"). */
const CATEGORY_FOLDERS = new Set(["PRIMARY", "CATEGORY_PROMOTIONS", "CATEGORY_SOCIAL", "CATEGORY_UPDATES"]);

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
  /** Conversation to open (clicked new-mail notification); a new object opens it again. */
  openThreadRequest: { accountId: string; threadId: string } | null;
  onConsumeOpenThread?: () => void;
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

/** A folder the app names itself; its label comes from folderText (by id) in the current language. */
type StandardFolderDef = Omit<FolderDef, "id" | "label"> & { id: StandardFolderId };

const DEFAULT_FOLDER_DEFS: StandardFolderDef[] = [
  { id: "PRIMARY", icon: <MailInbox20Regular />, countKey: "primary" },
  { id: "CATEGORY_PROMOTIONS", icon: <Tag20Regular />, countKey: "promotions" },
  { id: "CATEGORY_SOCIAL", icon: <People20Regular />, countKey: "social" },
  { id: "CATEGORY_UPDATES", icon: <Info20Regular />, countKey: "updates" },
  { id: "STARRED", icon: <Star20Regular />, countKey: "starred" },
  { id: "IMPORTANT", icon: <Important20Regular />, countKey: "important" },
  { id: "SENT", icon: <Send20Regular />, countKey: null },
  { id: "DRAFT", icon: <Document20Regular />, countKey: "drafts" },
  { id: "ALL", icon: <Mail20Regular />, countKey: null },
  { id: "SPAM", icon: <ShieldError20Regular />, countKey: null },
  { id: "TRASH", icon: <Delete20Regular />, countKey: null },
];

/** Standard folders of an IMAP account; the archive, spam and the user's own folders are
 * added from the server's folder list (`folderDefsFor`). */
const IMAP_INBOX_DEF: StandardFolderDef = { id: "INBOX", icon: <MailInbox20Regular />, countKey: "inbox" };
const IMAP_SPAM_DEF: StandardFolderDef = { id: "SPAM", icon: <ShieldError20Regular />, countKey: null };

/** A standard folder with its label in the current language. */
function labeled(def: StandardFolderDef, names = folderText.get()): FolderDef {
  return { ...def, label: names[def.id] };
}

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
      const validIds: string[] = DEFAULT_FOLDER_DEFS.map((f) => f.id);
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
  onMailto: (template: Partial<ComposeRequest>) => void;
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
  const txt = mailText.use();
  const lang = useLang();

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
  const cardPropsRef = useRef({
    message,
    darkCanvas,
    onToggleDarkCanvas,
    onReply,
    onReplyAll,
    onForward,
    onMailto,
    onOpenContextMenu,
  });
  cardPropsRef.current = {
    message,
    darkCanvas,
    onToggleDarkCanvas,
    onReply,
    onReplyAll,
    onForward,
    onMailto,
    onOpenContextMenu,
  };

  useEffect(() => {
    if (!expanded) observerRef.current?.disconnect();
  }, [expanded]);

  useEffect(() => {
    return () => observerRef.current?.disconnect();
  }, []);

  // Documents already set up (listeners, observer); srcDoc changes create a new document.
  const preparedDocs = useRef(new WeakSet<Document>());

  const measureFrame = (doc: Document) => {
    const root = doc.getElementById("xc-root") ?? doc.body;
    if (!root) return;
    // Content height only — not max() with the frame's own box, and no extra margin: both
    // fed the iframe's size back into the measurement. Reserve 16px if a horizontal scrollbar appears.
    const extra = root.scrollWidth > root.clientWidth + 1 ? 16 : 0;
    const h = Math.ceil(Math.max(root.scrollHeight, root.offsetHeight)) + extra;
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

    // Link clicks go through the app: http(s)/tel/sms via open_external_url (which checks the
    // scheme), mailto: opens a compose tab, #anchors scroll inside the message.
    doc.addEventListener("click", (ev) => {
      const link = (ev.target as HTMLElement | null)?.closest("a") as HTMLAnchorElement | null;
      if (!link) return;
      ev.preventDefault();
      const href = link.getAttribute("href")?.trim() ?? "";
      if (/^mailto:/i.test(href)) {
        cardPropsRef.current.onMailto(parseMailtoHref(href));
      } else if (/^(https?:\/\/|tel:|sms:)/i.test(href)) {
        api.openExternalUrl(href).catch(() => {});
      } else if (href.startsWith("#") && href.length > 1) {
        const id = safeDecode(href.slice(1));
        const anchorTarget =
          doc.getElementById(id) ??
          doc.querySelector<HTMLElement>(`[name="${CSS.escape(id)}"]`);
        anchorTarget?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
      // Anything else (cid:, javascript:, …) is ignored.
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
      // Read at click time: this listener lives as long as the document, across language/prop changes.
      const tx = mailText.get();
      const props = cardPropsRef.current;

      if (img?.src) {
        const imgSrc = img.src;
        if (/^https?:\/\//i.test(imgSrc)) {
          items.push({
            label: tx.openImageInBrowser,
            icon: <Open20Regular />,
            onClick: () => {
              api.openExternalUrl(imgSrc).catch(() => {});
            },
          });
          items.push({
            label: tx.copyImageAddress,
            icon: <Link20Regular />,
            onClick: () => {
              navigator.clipboard.writeText(imgSrc).catch(() => {});
            },
          });
        }
        items.push({
          label: tx.saveImageAs,
          icon: <Save20Regular />,
          onClick: async () => {
            try {
              const path = await save({
                title: tx.saveImageTitle,
                defaultPath: tx.saveImageDefaultName,
                filters: [{ name: tx.imageFilterName, extensions: ["png", "jpg", "jpeg", "gif", "webp"] }],
              });
              if (path) await api.saveImageFromSrc(imgSrc, path);
            } catch {}
          },
        });
        items.push({ type: "separator" });
      }

      if (link?.href && /^(https?:\/\/|mailto:)/i.test(link.href)) {
        const href = link.href;
        const isMailto = /^mailto:/i.test(href);
        items.push({
          label: isMailto ? tx.composeNew : tx.openLinkInBrowser,
          icon: isMailto ? <Edit20Regular /> : <Open20Regular />,
          onClick: () => {
            if (isMailto) props.onMailto(parseMailtoHref(href));
            else api.openExternalUrl(href).catch(() => {});
          },
        });
        items.push({
          label: tx.copyLinkAddress,
          icon: <Link20Regular />,
          onClick: () => {
            navigator.clipboard.writeText(href).catch(() => {});
          },
        });
        items.push({ type: "separator" });
      }

      if (selection) {
        items.push({
          label: tx.copy,
          icon: <Copy20Regular />,
          onClick: () => {
            navigator.clipboard.writeText(selection).catch(() => {});
          },
        });
      }

      items.push({
        label: tx.selectAll,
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
        label: props.darkCanvas ? tx.lightMailView : tx.darkMailView,
        icon: props.darkCanvas ? <WeatherSunny20Regular /> : <WeatherMoon20Regular />,
        onClick: () => props.onToggleDarkCanvas(),
      });
      items.push({ type: "separator" });
      items.push({
        label: tx.reply,
        icon: <ArrowReply20Regular />,
        onClick: () => props.onReply(props.message),
      });
      items.push({
        label: tx.replyAll,
        icon: <ArrowReplyAll20Regular />,
        onClick: () => props.onReplyAll(props.message),
      });
      items.push({
        label: tx.forward,
        icon: <ArrowForward20Regular />,
        onClick: () => props.onForward(props.message),
      });
      items.push({ type: "separator" });
      items.push({
        label: tx.showOriginal,
        icon: <Code20Regular />,
        onClick: () => setRawSourceOpen(true),
      });

      props.onOpenContextMenu({ x, y, items });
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
    if (!expanded || !renderedHtml) return;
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
  }, [expanded, renderedHtml]);

  // Rendered outside the clickable card/header: React events bubble out of the dialog's
  // portal to its React parents, so a click inside it would toggle the card.
  const rawSourceDialog = rawSourceOpen ? (
    <Suspense fallback={null}>
      <RawSourceDialog message={message} onClose={() => setRawSourceOpen(false)} />
    </Suspense>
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
                  {formatMailDate(message.dateUnixMs, lang)}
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
                title={formatMailDateLong(message.dateUnixMs, lang)}
              >
                {formatMailDate(message.dateUnixMs, lang)}
              </Text>
            </div>
            <Text size={200} style={{ opacity: 0.65 }} block truncate title={message.toRaw}>
              {txt.toPrefix} {message.toRaw}
            </Text>
            {message.ccRaw.trim() && (
              <Text size={200} style={{ opacity: 0.65 }} block truncate title={message.ccRaw}>
                {txt.ccPrefix} {message.ccRaw}
              </Text>
            )}
          </div>

          <div style={{ display: "flex", gap: 2 }} onClick={(e) => e.stopPropagation()}>
            <Tooltip content={txt.reply} relationship="label">
              <Button appearance="subtle" size="small" icon={<ArrowReply20Regular />} onClick={() => onReply(message)} />
            </Tooltip>
            <Tooltip content={txt.replyAll} relationship="label">
              <Button appearance="subtle" size="small" icon={<ArrowReplyAll20Regular />} onClick={() => onReplyAll(message)} />
            </Tooltip>
            <Tooltip content={txt.forward} relationship="label">
              <Button appearance="subtle" size="small" icon={<ArrowForward20Regular />} onClick={() => onForward(message)} />
            </Tooltip>
            <Tooltip content={txt.showOriginal} relationship="label">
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
                <Text size={200}>{txt.remoteImagesBlocked}</Text>
              </div>
              <Button size="small" appearance="secondary" onClick={() => setAllowRemoteImages(true)}>
                {txt.loadImages}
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
              <MessageBarBody>{txt.renderFailed(renderError)}</MessageBarBody>
            </MessageBar>
          )}

          <div className="email-frame-wrapper">
            {frameHeight === 0 && !renderError && (
              <Skeleton aria-label={txt.messageLoading} style={{ padding: "6px 2px" }}>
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
              title={txt.messageFrameTitle(message.fromName, message.subject)}
              className="email-iframe"
              scrolling="no"
              referrerPolicy="no-referrer"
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
  openThreadRequest,
  onConsumeOpenThread,
}: Props) {
  const [folder, setFolder] = useState(() => {
    try {
      return localStorage.getItem(LAST_FOLDER_KEY) || "PRIMARY";
    } catch {
      return "PRIMARY";
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(LAST_FOLDER_KEY, folder);
    } catch {}
  }, [folder]);
  const [countsByAccount, setCountsByAccount] = useState<Record<string, FolderCounts>>({});
  const [imapFolders, setImapFolders] = useState<Record<string, ImapFolderInfo[]>>({});
  const [allInboxesCount, setAllInboxesCount] = useState(0);
  const [threads, setThreads] = useState<MailThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  // How many threads the list loads; scrolling to the end raises it in steps.
  const [threadLimit, setThreadLimit] = useState(THREAD_PAGE_SIZE);
  // Infinite scroll beyond the stored mail: the view (folder|account) being fetched from the
  // server, the views where the server had nothing older, and the last failure.
  const [olderLoadingKey, setOlderLoadingKey] = useState<string | null>(null);
  const [olderExhausted, setOlderExhausted] = useState<ReadonlySet<string>>(() => new Set());
  const [olderError, setOlderError] = useState<string | null>(null);
  const threadListRef = useRef<HTMLDivElement>(null);
  const virtualListRef = useRef<VirtualThreadListHandle>(null);
  const [selectedThread, setSelectedThread] = useState<MailThreadSummary | null>(null);
  const [messages, setMessages] = useState<MailMessage[]>([]);
  const [messagesLoading, setMessagesLoading] = useState(false);
  const [messagesError, setMessagesError] = useState<string | null>(null);
  const [messagesReload, setMessagesReload] = useState(0);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const notify = useNotify();
  const txt = mailText.use();
  const fnames = folderText.use();
  const lang = useLang();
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
  const mailLayoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(0);

  useEffect(() => {
    const el = mailLayoutRef.current;
    if (!el) return;
    const update = () => setLayoutWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Dynamically clamp pane widths on narrow windows so the reading pane keeps at least 320px,
  // while preserving the user's saved widths when the window expands again.
  let effectiveFolderWidth = folderWidth;
  let effectiveThreadWidth = threadWidth;
  if (layoutWidth > 0) {
    const handles = sidebarOpen ? 8 : 4;
    const avail = Math.max(0, layoutWidth - 320 - handles);
    if (sidebarOpen) {
      const maxThread = Math.max(220, avail - effectiveFolderWidth);
      if (effectiveThreadWidth > maxThread) effectiveThreadWidth = Math.max(220, Math.min(effectiveThreadWidth, maxThread));
      const maxFolder = Math.max(150, avail - effectiveThreadWidth);
      if (effectiveFolderWidth > maxFolder) effectiveFolderWidth = Math.max(150, Math.min(effectiveFolderWidth, maxFolder));
    } else {
      effectiveThreadWidth = Math.min(effectiveThreadWidth, Math.max(220, avail));
    }
  }
  const folderMaxWidth =
    layoutWidth > 0 ? Math.max(170, Math.min(360, layoutWidth - 320 - effectiveThreadWidth - 8)) : 360;
  const threadMaxWidth =
    layoutWidth > 0
      ? Math.max(270, Math.min(560, layoutWidth - 320 - (sidebarOpen ? effectiveFolderWidth + 8 : 4)))
      : 560;

  const updateSidebarPrefs = (updater: (prev: SidebarPrefs) => SidebarPrefs) => {
    setSidebarPrefs((prev) => {
      const next = updater(prev);
      try {
        localStorage.setItem(SIDEBAR_PREFS_KEY, JSON.stringify(next));
      } catch {}
      return next;
    });
  };

  // Seed default favorite (Primary/Inbox of first account) once if empty and accounts exist
  useEffect(() => {
    if (accounts.length > 0 && sidebarPrefs.favorites.length === 0 && !localStorage.getItem(SIDEBAR_PREFS_KEY)) {
      updateSidebarPrefs((prev) => ({
        ...prev,
        favorites: [{ accountId: accounts[0].id, folderId: accounts[0].kind === "imap" ? "INBOX" : "PRIMARY" }],
      }));
    }
  }, [accounts.length]);

  // Keep the selected folder valid when switching accounts via the top-bar AccountSwitcher.
  useEffect(() => {
    if (!activeAccount || folder === "ALL_INBOXES") return;
    if (activeAccount.kind === "imap") {
      if (folder === "PRIMARY" || folder.startsWith("CATEGORY_") || folder === "IMPORTANT") {
        setFolder("INBOX");
      } else if (folder.startsWith("FOLDER:")) {
        const known = imapFolders[activeAccount.id];
        if (known && !known.some((f) => f.label === folder)) setFolder("INBOX");
      }
    } else if (folder === "INBOX" || folder.startsWith("FOLDER:")) {
      setFolder("PRIMARY");
    }
  }, [activeAccount?.id, activeAccount?.kind]);

  const orderedFolders = useMemo(() => {
    const map = new Map<string, FolderDef>(DEFAULT_FOLDER_DEFS.map((f) => [f.id, labeled(f, fnames)]));
    return sidebarPrefs.folderOrder.map((id) => map.get(id)).filter((f): f is FolderDef => Boolean(f));
  }, [sidebarPrefs.folderOrder, fnames]);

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
      notify({ intent: "info", title: txt.alreadyIn(target), body: subjectOf(accountId, threadId) });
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
      doneTitle: from ? txt.movedFromTo(from, target) : txt.movedTo(target),
      errorTitle: txt.moveFailed,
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
      notify({ intent: "info", title: txt.alreadyIn(to), body: subjectOf(accountId, threadId) });
      return;
    }
    const from = current ? folderLabelOf(current) : "";
    await removeThreadWithUndo(accountId, threadId, {
      removesFromList: folder !== target && folder !== "ALL" && folder !== "STARRED",
      run: () => api.modifyThreadLabels(accountId, threadId, [target], current ? [current] : []),
      undo: () => (current ? api.modifyThreadLabels(accountId, threadId, [current], [target]) : Promise.resolve()),
      doneTitle: from ? txt.movedFromTo(from, to) : txt.movedTo(to),
      errorTitle: txt.moveFailed,
    });
  };

  /** Short description of a conversation for toasts: its subject. */
  const subjectOf = (accountId: string, threadId: string): string | undefined => {
    const t = threads.find((x) => x.accountId === accountId && x.threadId === threadId);
    if (!t) return undefined;
    const subject = t.subject.trim() || txt.noSubject;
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
    const queryFolder = search.trim() && f !== "TRASH" && f !== "SPAM" ? "ALL" : f;
    setLoadingThreads(true);
    try {
      const list = await api.listThreads(f === "ALL_INBOXES" ? null : accountId, queryFolder, search, limit);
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

  // A different folder, account or search starts again at the top with the first page.
  useEffect(() => {
    setThreadLimit(THREAD_PAGE_SIZE);
    if (threadListRef.current) threadListRef.current.scrollTop = 0;
  }, [activeAccount?.id, folder, debouncedSearch]);

  useEffect(() => {
    loadThreads();
  }, [activeAccount?.id, accounts.length, folder, debouncedSearch, refreshTick, threadLimit]);

  // Infinite scroll: near the end of the list, show more of the stored threads; once all of
  // them are shown, fetch older mail of this folder from the server.
  const olderViewKey = `${folder}|${folder === "ALL_INBOXES" ? "" : activeAccount?.id ?? ""}`;
  const olderViewKeyRef = useRef(olderViewKey);
  olderViewKeyRef.current = olderViewKey;
  const searching = debouncedSearch.trim() !== "";
  const loadingOlder = olderLoadingKey === olderViewKey;
  const olderDone = olderExhausted.has(olderViewKey);
  const loadOlderFromServer = async () => {
    const key = olderViewKey;
    const accountId = folder === "ALL_INBOXES" ? null : activeAccount?.id ?? null;
    if (folder !== "ALL_INBOXES" && !accountId) return;
    setOlderLoadingKey(key);
    setOlderError(null);
    try {
      const added = await api.loadOlderMail(accountId, folder);
      if (added === 0) {
        setOlderExhausted((prev) => new Set(prev).add(key));
      } else {
        if (olderViewKeyRef.current === key) {
          setThreadLimit((l) => l + THREAD_PAGE_SIZE);
        }
        void loadCounts();
      }
    } catch (e) {
      if (olderViewKeyRef.current === key) setOlderError(errorText(e));
    } finally {
      setOlderLoadingKey((k) => (k === key ? null : k));
    }
  };
  const maybeLoadMore = () => {
    const el = threadListRef.current;
    if (!el || loadingThreads || olderLoadingKey !== null || listError || olderError) return;
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 400) return;
    if (threads.length >= threadLimit) setThreadLimit((l) => l + THREAD_PAGE_SIZE);
    else if (!searching && !olderDone && loadedViewKey.current?.startsWith(`${olderViewKey}|`)) void loadOlderFromServer();
  };
  // A failure belongs to the folder it happened in.
  useEffect(() => {
    setOlderError(null);
  }, [olderViewKey]);
  // Also after each load: a list shorter than the pane never scrolls.
  useEffect(() => {
    maybeLoadMore();
  }, [threads, loadingThreads, olderLoadingKey, olderViewKey, olderDone]);

  // A clicked notification: show all inboxes and select its conversation once it is listed.
  const pendingOpen = useRef<{ accountId: string; threadId: string } | null>(null);
  const openPendingIfListed = (list: MailThreadSummary[]) => {
    const want = pendingOpen.current;
    const t = want && list.find((x) => x.accountId === want.accountId && x.threadId === want.threadId);
    if (!t) return;
    pendingOpen.current = null;
    onConsumeOpenThread?.();
    selectThreadRow(t);
    virtualListRef.current?.scrollToKey(`${t.accountId}:${t.threadId}`, false);
  };
  useEffect(() => {
    if (!openThreadRequest) return;
    pendingOpen.current = openThreadRequest;
    if (folder !== "ALL_INBOXES") setFolder("ALL_INBOXES");
    else void loadThreads();
    openPendingIfListed(threads);
  }, [openThreadRequest]);
  useEffect(() => {
    openPendingIfListed(threads);
  }, [threads]);

  // Folder counts don't depend on the folder or the search text.
  useEffect(() => {
    loadCounts();
  }, [accounts.length, refreshTick]);

  const markReadTimerRef = useRef<number | null>(null);
  const clearMarkReadTimer = () => {
    if (markReadTimerRef.current !== null) {
      window.clearTimeout(markReadTimerRef.current);
      markReadTimerRef.current = null;
    }
  };
  const activeStateRef = useRef({ active, activeRightTabId });
  activeStateRef.current = { active, activeRightTabId };

  useEffect(() => {
    if (!active || activeRightTabId !== "reader") clearMarkReadTimer();
  }, [active, activeRightTabId]);

  useEffect(() => {
    // Clear the previous conversation right away: otherwise toolbar actions would still hit
    // thread A while thread B is already highlighted and loading.
    clearMarkReadTimer();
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
          markReadTimerRef.current = null;
          if (cancelled || !activeStateRef.current.active || activeStateRef.current.activeRightTabId !== "reader") {
            return;
          }
          await api.modifyThreadLabels(accountId, threadId, [], ["UNREAD"]).catch(() => {});
          loadData();
          onAccountsUpdated();
        };
        if (markRead === "delay") markReadTimerRef.current = window.setTimeout(apply, MARK_READ_DELAY_MS);
        else await apply();
      }
    })();
    return () => {
      cancelled = true;
      clearMarkReadTimer();
    };
  }, [selectedThread?.threadId, selectedThread?.accountId, messagesReload]);

  // Silently refresh messages in the currently open conversation when a sync completes so
  // incoming replies appear without resetting scroll/expansion state.
  const openThreadRef = useRef<{ accountId: string; threadId: string } | null>(null);
  openThreadRef.current = selectedThread
    ? { accountId: selectedThread.accountId, threadId: selectedThread.threadId }
    : null;
  useEffect(() => {
    if (refreshTick === 0 || !openThreadRef.current) return;
    const { accountId, threadId } = openThreadRef.current;
    let cancelled = false;
    api
      .getThreadMessages(accountId, threadId)
      .then((msgs) => {
        if (cancelled) return;
        if (openThreadRef.current?.accountId !== accountId || openThreadRef.current?.threadId !== threadId) return;
        setMessages((prev) => {
          if (
            prev.length === msgs.length &&
            prev.every((p, i) => p.id === msgs[i].id && p.isUnread === msgs[i].isUnread && p.isStarred === msgs[i].isStarred)
          ) {
            return prev;
          }
          const prevIds = new Set(prev.map((p) => p.id));
          const addedIds = msgs.filter((m) => !prevIds.has(m.id)).map((m) => m.id);
          if (addedIds.length > 0) {
            setExpandedIds((e) => {
              const next = { ...e };
              for (const id of addedIds) next[id] = true;
              return next;
            });
          }
          return msgs;
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [refreshTick]);

  const groupedThreads = useMemo(() => {
    const groups: { label: string; items: MailThreadSummary[] }[] = [];
    for (const t of threads) {
      const g = mailDateGroup(t.latestDateUnixMs, lang);
      const last = groups[groups.length - 1];
      if (last && last.label === g) last.items.push(t);
      else groups.push({ label: g, items: [t] });
    }
    return groups;
  }, [threads, lang]);

  const latestMessage = messages[messages.length - 1] ?? null;

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const patchThread = (t: MailThreadSummary, patch: Partial<MailThreadSummary>) => {
    setThreads((prev) =>
      prev.map((x) => (x.accountId === t.accountId && x.threadId === t.threadId ? { ...x, ...patch } : x))
    );
    setSelectedThread((prev) =>
      prev && prev.accountId === t.accountId && prev.threadId === t.threadId ? { ...prev, ...patch } : prev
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
        if (loadInputs.current.folder === "STARRED") {
          setThreads((prev) => prev.filter((x) => !(x.accountId === t.accountId && x.threadId === t.threadId)));
        }
      } else {
        // Like Gmail: starring marks the newest message.
        await api.modifyMessageLabels(t.accountId, t.latestMessageId, ["STARRED"], []);
      }
    } catch (err) {
      patchThread(t, { isStarred: t.isStarred });
      notify({ intent: "error", title: txt.starFailed, body: errorText(err) });
      return;
    }
    loadCounts();
  };

  const toggleUnread = async (e: React.MouseEvent | null, t: MailThreadSummary) => {
    e?.stopPropagation();
    if (selectedThread?.accountId === t.accountId && selectedThread?.threadId === t.threadId) {
      clearMarkReadTimer();
    }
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
      notify({ intent: "error", title: txt.readStateFailed, body: errorText(err) });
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
        label: txt.undo,
        onClick: async () => {
          try {
            await options.undo();
            notify({ intent: "info", title: mailText.get().undone, body: subject });
          } catch (e) {
            notify({ intent: "error", title: mailText.get().undoFailed, body: errorText(e) });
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
      doneTitle: txt.archived,
      errorTitle: txt.archiveFailed,
    });

  const trashThread = (accountId: string, threadId: string) => {
    let wasInInbox = false;
    return removeThreadWithUndo(accountId, threadId, {
      removesFromList: folder !== "TRASH",
      run: async () => {
        wasInInbox = await api.trashThread(accountId, threadId);
      },
      undo: () => api.untrashThread(accountId, threadId, wasInInbox),
      doneTitle: txt.movedToTrash,
      errorTitle: txt.deleteFailed,
    });
  };

  // Stable handlers for the memoized ThreadRow (they always see the current state).
  const selectThreadRow = useStableCallback((t: MailThreadSummary) => {
    if (
      pendingOpen.current &&
      (pendingOpen.current.accountId !== t.accountId || pendingOpen.current.threadId !== t.threadId)
    ) {
      pendingOpen.current = null;
      onConsumeOpenThread?.();
    }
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
          label: t.isUnread ? txt.markRead : txt.markUnread,
          icon: t.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />,
          onClick: () => toggleUnread(null, t),
        },
        {
          label: t.isStarred ? txt.removeStar : txt.addStar,
          icon: t.isStarred ? <Star20Filled /> : <Star20Regular />,
          onClick: () => toggleStar(null, t),
        },
        { type: "separator" },
        ...moveTargetsFor(t.accountId).map((target) => ({
          label: txt.moveToFolder(target.label.replace(` (${fnames.INBOX})`, "")),
          icon: target.icon,
          onClick: () => moveTo(t.accountId, t.threadId, target.id),
        })),
        { type: "separator" },
        {
          label: txt.copySenderEmail,
          icon: <Copy20Regular />,
          onClick: () => navigator.clipboard.writeText(t.fromEmail),
        },
        {
          label: txt.archiveWithKey,
          icon: <Archive20Regular />,
          onClick: () => archiveThread(t.accountId, t.threadId),
        },
        {
          label: txt.deleteWithKey,
          icon: <Delete20Regular />,
          danger: true,
          onClick: () => trashThread(t.accountId, t.threadId),
        },
      ],
    });
  });

  const ownAddresses = useMemo(() => new Set(accounts.map((a) => a.email.toLowerCase())), [accounts]);

  const openReply = (m: MailMessage, to: string[], cc: string[]) => {
    const subj = /^(re|aw|sv|antw):\s*/i.test(m.subject) ? m.subject : `Re: ${m.subject}`;
    onOpenCompose({
      accountId: m.accountId,
      to: to.join(", "),
      cc: cc.length > 0 ? cc.join(", ") : null,
      subject: subj,
      bodyText: `\n\n${txt.originalMessageFrom(m.fromRaw)}\n${m.bodyText}`,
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

  const handleMailto = (template: Partial<ComposeRequest>) => {
    onOpenCompose({ accountId: selectedThread?.accountId ?? activeAccount?.id, ...template });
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
    const shouldFocus = Boolean(document.activeElement?.closest(".thread-list"));
    setSelectedThread(next);
    onSelectRightTab("reader");
    virtualListRef.current?.scrollToKey(`${next.accountId}:${next.threadId}`, shouldFocus);
  };

  const handleShortcut = useStableCallback((e: KeyboardEvent) => {
    if (!active || activeRightTabId !== "reader" || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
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
    const subj = /^(fwd|fw|wg):\s*/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`;
    onOpenCompose({
      accountId: m.accountId,
      to: "",
      subject: subj,
      bodyText: `\n\n${txt.forwardedHeader(m.fromRaw, m.subject)}\n\n${m.bodyText}`,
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
    const byId = (id: string) => labeled(DEFAULT_FOLDER_DEFS.find((d) => d.id === id)!, fnames);
    const archive = list.find((f) => f.role === "archive");
    const own = list.filter((f) => f.label.startsWith("FOLDER:") && f.role !== "archive");
    return [
      labeled(IMAP_INBOX_DEF, fnames),
      byId("STARRED"),
      byId("SENT"),
      byId("DRAFT"),
      ...(archive ? [{ id: archive.label, label: archive.name, icon: <Archive20Regular />, countKey: null, countLabel: archive.label }] : []),
      ...(list.some((f) => f.label === "SPAM") ? [labeled(IMAP_SPAM_DEF, fnames)] : []),
      byId("TRASH"),
      byId("ALL"),
      ...own.map((f) => ({ id: f.label, label: f.name, icon: <Folder20Regular />, countKey: null, countLabel: f.label })),
    ];
  };

  /** A folder of the account by id; "Allgemein" favorites of IMAP accounts show their inbox. */
  const findFolderDef = (acc: Account, id: string): FolderDef | undefined => {
    const defs = folderDefsFor(acc);
    return defs.find((d) => d.id === id) ?? (acc.kind === "imap" && id === "PRIMARY" ? labeled(IMAP_INBOX_DEF, fnames) : undefined);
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
      { id: "PRIMARY", label: `${fnames.PRIMARY} (${fnames.INBOX})`, icon: <MailInbox20Regular /> },
      { id: "CATEGORY_PROMOTIONS", label: fnames.CATEGORY_PROMOTIONS, icon: <Tag20Regular /> },
      { id: "CATEGORY_SOCIAL", label: fnames.CATEGORY_SOCIAL, icon: <People20Regular /> },
      { id: "CATEGORY_UPDATES", label: fnames.CATEGORY_UPDATES, icon: <Info20Regular /> },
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
    const canReorder = inFavorites || acc.kind !== "imap";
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
        type="button"
        className={[
          "folder-item",
          isActive ? "active" : "",
          dragOverFolderKey === key ? "drag-over" : "",
          reorderOver?.key === key ? `reorder-${reorderOver.position}` : "",
          draggingKey === key ? "dragging" : "",
        ].join(" ")}
        draggable
        title={inFavorites || !canReorder ? undefined : txt.dragToReorder}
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
          if (!canReorder || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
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
                label: pinned ? txt.removeFromFavorites : txt.addToFavorites,
                icon: pinned ? <Pin16Filled /> : <Pin16Regular />,
                onClick: () => toggleFavorite(acc.id, f.id),
              },
              ...(canReorder
                ? [
                    { type: "separator" as const },
                    {
                      label: txt.moveUp,
                      icon: <ArrowUp16Regular />,
                      onClick: () =>
                        inFavorites ? moveFavoriteStep(acc.id, f.id, -1) : moveFolderStep(f.id, -1),
                    },
                    {
                      label: txt.moveDown,
                      icon: <ArrowDown16Regular />,
                      onClick: () =>
                        inFavorites ? moveFavoriteStep(acc.id, f.id, 1) : moveFolderStep(f.id, 1),
                    },
                    ...(inFavorites
                      ? []
                      : [
                          { type: "separator" as const },
                          {
                            label: txt.resetFolderOrder,
                            icon: <ArrowResetRegular />,
                            onClick: resetFolderOrder,
                          },
                        ]),
                  ]
                : []),
            ],
          });
        }}
        onDragOver={(e) => {
          const types = Array.from(e.dataTransfer.types);
          // Favorites accept favorites (reorder) and account folders (pin at this spot);
          // Google account folders accept account folders (reorder).
          const isReorder =
            (inFavorites && (types.includes(DND_FAVORITE) || types.includes(DND_FOLDER))) ||
            (!inFavorites && canReorder && types.includes(DND_FOLDER));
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
              else if (canReorder) reorderFolderOrder(dragged.folderId, f.id, position);
            } catch {}
            return;
          }

          const threadRaw = e.dataTransfer.getData(DND_THREAD);
          if (isDropTarget && threadRaw) {
            try {
              const payload = JSON.parse(threadRaw) as { accountId: string; threadId: string };
              if (payload.accountId !== acc.id) {
                notify({ intent: "info", title: txt.onlyWithinAccount });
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
          title={pinned ? txt.removeFromFavorites : txt.addToFavorites}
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
      ? fnames.ALL_INBOXES
      : (activeAccount ? findFolderDef(activeAccount, folder)?.label : undefined) ??
        standardFolderName(folder, fnames) ??
        folderLabelOf(folder);

  const shouldCollapseMiddle = !showMiddleMessages && messages.length >= 4;
  const hiddenMiddleCount = shouldCollapseMiddle ? messages.length - 3 : 0;

  const activeComposeId =
    activeRightTabId !== "reader" && composeTabs.some((t) => t.id === activeRightTabId)
      ? activeRightTabId
      : null;

  return (
    <div className="mail-layout" ref={mailLayoutRef}>
      {/* Pane 1: Outlook/Gmail Multi-Account Collapsible Folder Tree + Favorites */}
      {sidebarOpen && (
        <>
          <aside className="folder-pane" style={{ width: effectiveFolderWidth }}>
            <Button
              appearance="primary"
              icon={<Edit20Regular />}
              size="large"
              style={{ borderRadius: 12, marginBottom: 12, justifyContent: "center", flexShrink: 0 }}
              onClick={() => onOpenCompose()}
            >
              {txt.compose}
            </Button>

            <div className="folder-scroll">
              {/* Unified Inbox */}
              <button
                className={`folder-item ${folder === "ALL_INBOXES" ? "active" : ""}`}
                onClick={() => setFolder("ALL_INBOXES")}
              >
                <MailInboxAll20Regular />
                <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {fnames.ALL_INBOXES}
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
                    <span>{txt.favorites}</span>
                    {sidebarPrefs.favorites.length === 0 && (
                      <span style={{ fontWeight: 400, opacity: 0.7, marginLeft: 6 }}>{txt.dragHereToPin}</span>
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
            width={effectiveFolderWidth}
            min={170}
            max={folderMaxWidth}
            onChange={(w) => {
              setFolderWidth(w);
              savePaneWidth("mail.folder", w);
            }}
          />
        </>
      )}

      {/* Pane 2: Outlook + Gmail Thread List */}
      <section className="thread-pane" style={{ width: effectiveThreadWidth }}>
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
            <Tooltip content={sidebarOpen ? txt.hideFolderPane : txt.showFolderPane} relationship="label">
              <Button appearance="subtle" size="small" icon={<PanelLeft20Regular />} onClick={onToggleSidebar} />
            </Tooltip>
            <Text weight="semibold" size={400} truncate title={debouncedSearch.trim() ? txt.resultsFor(debouncedSearch.trim()) : folderLabel}>
              {debouncedSearch.trim() ? txt.resultsFor(debouncedSearch.trim()) : folderLabel}
            </Text>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
            {!sidebarOpen && (
              <Tooltip content={txt.composeNew} relationship="label">
                <Button appearance="primary" size="small" icon={<Edit20Regular />} onClick={() => onOpenCompose()} />
              </Tooltip>
            )}
            {loadingThreads && <Spinner size="tiny" />}
          </div>
        </div>

        <div
          ref={threadListRef}
          className="thread-list"
          role="listbox"
          aria-label={debouncedSearch.trim() ? txt.searchResults : txt.messagesIn(folderLabel)}
          onScroll={maybeLoadMore}
        >
          {listError && (
            <MessageBar intent="error" style={{ margin: 10 }}>
              <MessageBarBody>{txt.listLoadFailed(listError)}</MessageBarBody>
              <MessageBarActions>
                <Button size="small" onClick={() => loadThreads()}>
                  {txt.retry}
                </Button>
              </MessageBarActions>
            </MessageBar>
          )}

          {/* First load: placeholder rows instead of an empty pane with a tiny spinner. */}
          {threads.length === 0 && loadingThreads && !listError && (
            <Skeleton aria-label={txt.messagesLoading} style={{ padding: "8px 14px" }}>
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

          {threads.length === 0 && !loadingThreads && !loadingOlder && !listError && (searching || olderDone || olderError || (!activeAccount && folder !== "ALL_INBOXES")) && (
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
                    {txt.noResultsFor(debouncedSearch.trim())}
                  </Text>
                  <Text size={200} align="center" style={{ opacity: 0.6 }}>
                    {txt.searchedSyncedOnly}
                  </Text>
                  {activeAccount && activeAccount.kind !== "imap" && (
                    <Button appearance="primary" size="small" icon={<Search20Regular />} onClick={onSearchGmail}>
                      {txt.searchInGmail}
                    </Button>
                  )}
                </>
              ) : (
                <>
                  <Mail20Regular style={{ fontSize: 28, opacity: 0.6 }} />
                  <Text align="center" style={{ opacity: 0.6 }}>
                    {txt.emptyFolder}
                  </Text>
                </>
              )}
            </div>
          )}

          <VirtualThreadList
            ref={virtualListRef}
            groups={groupedThreads}
            scrollRef={threadListRef}
            selectedKey={selectedThread ? `${selectedThread.accountId}:${selectedThread.threadId}` : null}
            tabbableKey={
              selectedSummary
                ? `${selectedSummary.accountId}:${selectedSummary.threadId}`
                : threads[0]
                  ? `${threads[0].accountId}:${threads[0].threadId}`
                  : null
            }
            accounts={accounts}
            onSelect={selectThreadRow}
            onOpenContextMenu={openThreadContextMenu}
            onArchive={archiveThreadRow}
            onTrash={trashThreadRow}
            onToggleUnread={toggleUnreadRow}
            onToggleStar={toggleStarRow}
          />

          {/* End of the list: more is loaded automatically when it comes into view. */}
          {loadingOlder && (
            <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 8, padding: "12px 0 18px" }}>
              <Spinner size="extra-tiny" />
              <Text size={200} style={{ opacity: 0.7 }}>
                {txt.loadingOlder}
              </Text>
            </div>
          )}
          {olderError && !loadingOlder && (
            <MessageBar intent="warning" style={{ margin: 10 }}>
              <MessageBarBody>{txt.loadOlderFailed(olderError)}</MessageBarBody>
              <MessageBarActions>
                <Button size="small" onClick={() => void loadOlderFromServer()}>
                  {txt.retry}
                </Button>
              </MessageBarActions>
            </MessageBar>
          )}
          {olderDone && !searching && threads.length > 0 && threads.length < threadLimit && (
            <Text as="p" size={200} align="center" style={{ opacity: 0.55, padding: "12px 0 18px", margin: 0 }}>
              {txt.noOlder}
            </Text>
          )}
        </div>
      </section>

      <ResizeHandle
        width={effectiveThreadWidth}
        min={270}
        max={threadMaxWidth}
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
              title={latestMessage?.subject ?? txt.readMessage}
            >
              <Mail20Regular style={{ flexShrink: 0 }} />
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {latestMessage?.subject ?? txt.readMessage}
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
                title={txt.composeTabTitle(ct.subject || txt.newMessage)}
              >
                <Edit20Regular style={{ flexShrink: 0 }} />
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {ct.subject || txt.newMessage}
                </span>
                <span
                  className="reading-tab-close"
                  title={txt.closeTab}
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

        {/* Keep compose panes mounted while hidden so undo history, cursor position, and in-flight
            sending state survive switching back to the reader or another draft tab. */}
        {composeTabs.map((ct) => (
          <div
            key={ct.id}
            style={{
              display: activeComposeId === ct.id ? "flex" : "none",
              flexDirection: "column",
              flex: 1,
              minHeight: 0,
              overflow: "hidden",
            }}
          >
            <Suspense
              fallback={
                <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
                  <Spinner label={txt.loading} />
                </div>
              }
            >
              <ComposePane
                tab={ct}
                accounts={accounts}
                appTheme={appTheme}
                onChange={onUpdateComposeTab}
                onSent={onComposeSent}
                onSavedDraft={onComposeSent}
                onDiscard={onCloseComposeTab}
              />
            </Suspense>
          </div>
        ))}

        {activeComposeId !== null ? null : selectedThread && (messagesLoading || messagesError) ? (
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", padding: 24 }}>
            {messagesError ? (
              <MessageBar intent="error">
                <MessageBarBody>{txt.conversationLoadFailed(messagesError)}</MessageBarBody>
                <MessageBarActions>
                  <Button size="small" onClick={() => setMessagesReload((n) => n + 1)}>
                    {txt.retry}
                  </Button>
                </MessageBarActions>
              </MessageBar>
            ) : (
              <Spinner label={txt.loading} />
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
            <Text size={400}>{txt.selectMessage}</Text>
          </div>
        ) : (
          <>
            <div className="reading-toolbar" ref={readingToolbarRef}>
              <ToolbarButton
                compact={readingToolbarAllCompact}
                label={txt.reply}
                appearance="subtle"
                icon={<ArrowReply20Regular />}
                onClick={() => handleReply(latestMessage)}
              />
              <ToolbarButton
                compact={readingToolbarCompact}
                label={txt.replyAll}
                appearance="subtle"
                icon={<ArrowReplyAll20Regular />}
                onClick={() => handleReplyAll(latestMessage)}
              />
              <ToolbarButton
                compact={readingToolbarAllCompact}
                label={txt.forward}
                appearance="subtle"
                icon={<ArrowForward20Regular />}
                onClick={() => handleForward(latestMessage)}
              />
              <div className="toolbar-divider" />
              <ToolbarButton
                compact={readingToolbarCompact}
                label={txt.archive}
                appearance="subtle"
                icon={<Archive20Regular />}
                onClick={() => archiveThread(latestMessage.accountId, latestMessage.threadId)}
              />
              <ToolbarButton
                compact={readingToolbarCompact}
                label={txt.delete}
                appearance="subtle"
                icon={<Delete20Regular />}
                onClick={() => trashThread(latestMessage.accountId, latestMessage.threadId)}
              />
              {!readingToolbarOverflow && (
                <ToolbarButton
                  compact={readingToolbarMinorCompact}
                  label={readingToolbarMinorCompact ? txt.createEventFromMail : txt.event}
                  appearance="subtle"
                  icon={<CalendarAdd20Regular />}
                  onClick={() => onCreateEventFromMail(latestMessage)}
                />
              )}

              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  {readingToolbarMinorCompact ? (
                    <Tooltip content={txt.move} relationship="label">
                      <Button appearance="subtle" icon={<FolderArrowRight20Regular />} />
                    </Tooltip>
                  ) : (
                    <Button appearance="subtle" icon={<FolderArrowRight20Regular />}>
                      {txt.move}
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
                      <Tooltip content={txt.moreActions} relationship="label">
                        <Button appearance="subtle" icon={<MoreHorizontal20Regular />} />
                      </Tooltip>
                    </MenuTrigger>
                    <MenuPopover>
                      <MenuList>
                        <MenuItem icon={<CalendarAdd20Regular />} onClick={() => onCreateEventFromMail(latestMessage)}>
                          {txt.createEventFromMail}
                        </MenuItem>
                        {selectedSummary && (
                          <>
                            <MenuItem
                              icon={selectedSummary.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />}
                              onClick={() => toggleUnread(null, selectedSummary)}
                            >
                              {selectedSummary.isUnread ? txt.markReadWithKey : txt.markUnreadWithKey}
                            </MenuItem>
                            <MenuItem
                              icon={selectedSummary.isStarred ? <Star20Filled style={{ color: "#f5b400" }} /> : <Star20Regular />}
                              onClick={() => toggleStar(null, selectedSummary)}
                            >
                              {selectedSummary.isStarred ? txt.removeStarWithKey : txt.addStarWithKey}
                            </MenuItem>
                          </>
                        )}
                        <MenuItem icon={<Keyboard20Regular />} onClick={() => setShortcutsOpen(true)}>
                          {txt.shortcutsWithKey}
                        </MenuItem>
                        <MenuItem
                          icon={darkCanvas ? <WeatherSunny20Regular /> : <WeatherMoon20Regular />}
                          onClick={() => setDarkCanvas((v) => !v)}
                        >
                          {darkCanvas ? txt.lightMailViewOriginal : txt.darkMailView}
                        </MenuItem>
                      </MenuList>
                    </MenuPopover>
                  </Menu>
                </div>
              ) : (
              <div style={{ marginLeft: "auto", display: "flex", gap: 2 }}>
                {selectedSummary && (
                  <>
                    <Tooltip content={selectedSummary.isUnread ? txt.markReadWithKey : txt.markUnreadWithKey} relationship="label">
                      <Button
                        appearance="subtle"
                        icon={selectedSummary.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />}
                        onClick={() => toggleUnread(null, selectedSummary)}
                      />
                    </Tooltip>
                    <Tooltip content={selectedSummary.isStarred ? txt.removeStarWithKey : txt.addStarWithKey} relationship="label">
                      <Button
                        appearance="subtle"
                        aria-pressed={selectedSummary.isStarred}
                        icon={selectedSummary.isStarred ? <Star20Filled style={{ color: "#f5b400" }} /> : <Star20Regular />}
                        onClick={() => toggleStar(null, selectedSummary)}
                      />
                    </Tooltip>
                  </>
                )}
                <Tooltip content={txt.shortcutsWithKey} relationship="label">
                  <Button appearance="subtle" icon={<Keyboard20Regular />} onClick={() => setShortcutsOpen(true)} />
                </Tooltip>
                <Tooltip
                  content={darkCanvas ? txt.lightMailViewOriginal : txt.darkMailView}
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
                      title={txt.showMoreMessages(hiddenMiddleCount)}
                      aria-label={txt.showMoreMessages(hiddenMiddleCount)}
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
                  {txt.reply}
                </Button>
                <Button
                  appearance="secondary"
                  shape="circular"
                  size="large"
                  icon={<ArrowReplyAll20Regular />}
                  onClick={() => handleReplyAll(latestMessage)}
                >
                  {txt.replyAll}
                </Button>
                <Button
                  appearance="secondary"
                  shape="circular"
                  size="large"
                  icon={<ArrowForward20Regular />}
                  onClick={() => handleForward(latestMessage)}
                >
                  {txt.forward}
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
            <DialogTitle>{txt.shortcutsTitle}</DialogTitle>
            <DialogContent>
              <table style={{ width: "100%", borderCollapse: "collapse" }}>
                <tbody>
                  {mailShortcuts(txt).map(([keys, what]) => (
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
                {txt.close}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </div>
  );
}
