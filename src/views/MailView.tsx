import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Avatar,
  Badge,
  Button,
  Menu,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  Spinner,
  Text,
  Tooltip,
} from "@fluentui/react-components";
import {
  Archive20Regular,
  ArrowDown16Regular,
  ArrowResetRegular,
  ArrowForward20Regular,
  ArrowReply20Regular,
  ArrowUp16Regular,
  Attach16Regular,
  CalendarAdd20Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Copy20Regular,
  Delete20Regular,
  Dismiss12Regular,
  Document20Regular,
  Edit20Regular,
  FolderArrowRight20Regular,
  Image20Regular,
  Important20Regular,
  Info20Regular,
  Link20Regular,
  Mail20Regular,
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
import { loadPaneWidth, ResizeHandle, savePaneWidth } from "../components/ResizeHandle";
import { SenderAvatar } from "../components/SenderAvatar";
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
} from "../api/tauri";
import { ToolbarButton, useElementWidth } from "../components/ToolbarButton";

interface Props {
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
  id: string;
  label: string;
  icon: ReactNode;
  countKey: keyof FolderCounts | null;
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
  onForward: (m: MailMessage) => void;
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
  onForward,
  onOpenContextMenu,
}: MessageCardProps) {
  const [allowRemoteImages, setAllowRemoteImages] = useState(autoLoadRemoteImages);
  const [renderedHtml, setRenderedHtml] = useState("");
  const [hasBlockedImages, setHasBlockedImages] = useState(false);
  const [frameHeight, setFrameHeight] = useState(220);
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
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [expanded, message.id, message.accountId, allowRemoteImages, darkCanvas]);

  const observerRef = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    return () => observerRef.current?.disconnect();
  }, []);

  const handleFrameLoad = () => {
    const iframe = iframeRef.current;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc || !doc.body) return;

    const root = doc.getElementById("xc-root") ?? doc.body;
    const updateHeight = () => {
      const rectH = Math.ceil(root.getBoundingClientRect().height);
      const scrollH = Math.ceil(root.scrollHeight);
      const h = Math.max(rectH, scrollH);
      if (h > 20) setFrameHeight(h + 4);
    };

    updateHeight();
    observerRef.current?.disconnect();
    const ro = new ResizeObserver(updateHeight);
    ro.observe(root);
    observerRef.current = ro;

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
        label: "Weiterleiten",
        icon: <ArrowForward20Regular />,
        onClick: () => onForward(message),
      });

      onOpenContextMenu({ x, y, items });
    });
  };

  if (!expanded) {
    return (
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
              <Text weight="semibold" size={300}>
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
    );
  }

  return (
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
            <Text size={200} style={{ opacity: 0.65 }}>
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
          <Tooltip content="Weiterleiten" relationship="label">
            <Button appearance="subtle" size="small" icon={<ArrowForward20Regular />} onClick={() => onForward(message)} />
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

        <div className="email-frame-wrapper">
          <iframe
            ref={iframeRef}
            title={`Nachricht ${message.id}`}
            className="email-iframe"
            scrolling="no"
            style={{ height: frameHeight, overflow: "hidden" }}
            sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
            srcDoc={renderedHtml}
            onLoad={handleFrameLoad}
          />
        </div>
      </div>
    </div>
  );
}

export function MailView({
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
  const [allInboxesCount, setAllInboxesCount] = useState(0);
  const [threads, setThreads] = useState<MailThreadSummary[]>([]);
  const [loadingThreads, setLoadingThreads] = useState(false);
  const [selectedThread, setSelectedThread] = useState<MailThreadSummary | null>(null);
  const [messages, setMessages] = useState<MailMessage[]>([]);
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [showMiddleMessages, setShowMiddleMessages] = useState(false);
  const [darkCanvas, setDarkCanvas] = useState(appTheme === "dark");
  const [dragOverFolderKey, setDragOverFolderKey] = useState<string | null>(null);
  // Row currently hovered while reordering, and on which side the dragged folder would land.
  const [reorderOver, setReorderOver] = useState<{ key: string; position: DropPosition } | null>(null);
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  // The reading toolbar collapses labels in two steps instead of pushing buttons out of view:
  // first the secondary actions, then everything (labels stay available as tooltips).
  const [readingToolbarRef, readingToolbarWidth] = useElementWidth<HTMLDivElement>();
  const readingToolbarCompact = readingToolbarWidth < 760;
  const readingToolbarAllCompact = readingToolbarWidth < 460;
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
    const removeLabels = ALL_CATEGORIES.filter((c) => c !== targetCategory);
    const addLabels = ["INBOX", targetCategory];
    await api.modifyThreadLabels(accountId, threadId, addLabels, removeLabels);
    if (selectedThread?.threadId === threadId && folder !== targetFolderId && folder !== "ALL_INBOXES" && folder !== "ALL") {
      setSelectedThread(null);
    }
    await loadData();
    onAccountsUpdated();
  };

  useEffect(() => {
    setDarkCanvas(appTheme === "dark");
  }, [appTheme]);

  const loadData = async () => {
    setLoadingThreads(true);
    try {
      const accId = activeAccount?.id ?? null;
      const [allCounts, perAccCounts, list] = await Promise.all([
        api.getFolderCounts(null),
        Promise.all(accounts.map(async (a) => [a.id, await api.getFolderCounts(a.id)] as const)),
        api.listThreads(folder === "ALL_INBOXES" ? null : accId, folder, searchQuery),
      ]);
      setAllInboxesCount(allCounts.allInboxes);
      const map: Record<string, FolderCounts> = {};
      for (const [id, c] of perAccCounts) map[id] = c;
      setCountsByAccount(map);
      setThreads(list);
    } finally {
      setLoadingThreads(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [activeAccount?.id, accounts.length, folder, searchQuery, refreshTick]);

  useEffect(() => {
    if (!selectedThread) {
      setMessages([]);
      setExpandedIds({});
      setShowMiddleMessages(false);
      return;
    }
    let cancelled = false;
    (async () => {
      const msgs = await api.getThreadMessages(selectedThread.accountId, selectedThread.threadId);
      if (cancelled) return;
      setMessages(msgs);
      const latest = msgs[msgs.length - 1];
      setExpandedIds(latest ? { [latest.id]: true } : {});
      setShowMiddleMessages(false);

      if (msgs.some((m) => m.isUnread)) {
        await api
          .modifyThreadLabels(selectedThread.accountId, selectedThread.threadId, [], ["UNREAD"])
          .catch(() => {});
        loadData();
        onAccountsUpdated();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [selectedThread?.threadId, selectedThread?.accountId]);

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

  const toggleStar = async (e: React.MouseEvent | null, t: MailThreadSummary) => {
    e?.stopPropagation();
    if (t.isStarred) {
      // Unstar the whole conversation; otherwise an older starred message keeps it starred.
      await api.modifyThreadLabels(t.accountId, t.threadId, [], ["STARRED"]);
    } else {
      // Like Gmail: starring marks the newest message.
      await api.modifyMessageLabels(t.accountId, t.latestMessageId, ["STARRED"], []);
    }
    await loadData();
  };

  const toggleUnread = async (e: React.MouseEvent | null, t: MailThreadSummary) => {
    e?.stopPropagation();
    if (t.isUnread) {
      await api.modifyThreadLabels(t.accountId, t.threadId, [], ["UNREAD"]);
    } else {
      // Like Gmail: marking unread flags the newest message.
      await api.modifyMessageLabels(t.accountId, t.latestMessageId, ["UNREAD"], []);
    }
    await loadData();
    onAccountsUpdated();
  };

  const archiveThread = async (accountId: string, threadId: string) => {
    await api.modifyThreadLabels(accountId, threadId, [], ["INBOX"]);
    if (selectedThread?.threadId === threadId) setSelectedThread(null);
    await loadData();
    onAccountsUpdated();
  };

  const trashThread = async (accountId: string, threadId: string) => {
    await api.trashThread(accountId, threadId);
    if (selectedThread?.threadId === threadId) setSelectedThread(null);
    await loadData();
    onAccountsUpdated();
  };

  const handleReply = (m: MailMessage | null) => {
    if (!m) return;
    const subj = m.subject.toLowerCase().startsWith("re:") ? m.subject : `Re: ${m.subject}`;
    onOpenCompose({
      accountId: m.accountId,
      to: m.fromEmail,
      subject: subj,
      bodyText: `\n\n--- Ursprüngliche Nachricht von ${m.fromRaw} ---\n${m.bodyText}`,
      inReplyTo: m.messageIdHeader,
      references: m.messageIdHeader,
      threadId: m.threadId,
    });
  };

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

  const renderFolderRow = (acc: Account, f: FolderDef, inFavorites: boolean) => {
    const key = `${inFavorites ? "fav" : "acc"}:${acc.id}:${f.id}`;
    const isActive = folder === f.id && activeAccount?.id === acc.id;
    const accCounts = countsByAccount[acc.id];
    const count = f.countKey && accCounts ? accCounts[f.countKey] : 0;
    const pinned = isFavorite(acc.id, f.id);
    const isDropTarget =
      f.id === "PRIMARY" ||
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
              if (f.id === "TRASH") {
                await trashThread(payload.accountId, payload.threadId);
              } else {
                await moveToCategory(payload.accountId, payload.threadId, f.id);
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
      : DEFAULT_FOLDER_DEFS.find((f) => f.id === folder)?.label ?? "Posteingang";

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
                      const def = DEFAULT_FOLDER_DEFS.find((d) => d.id === fav.folderId);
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
                    {!isCollapsed && orderedFolders.map((def) => renderFolderRow(acc, def, false))}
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
            <Text weight="semibold" size={400} truncate>
              {folderLabel}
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

        <div className="thread-list">
          {threads.length === 0 && !loadingThreads && (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                textAlign: "center",
                padding: "48px 24px",
                gap: 8,
                opacity: 0.6,
              }}
            >
              <Mail20Regular style={{ fontSize: 28 }} />
              <Text align="center">Keine Nachrichten in diesem Ordner</Text>
            </div>
          )}

          {groupedThreads.map((group) => (
            <div key={group.label}>
              <div className="date-group-header">{group.label}</div>
              {group.items.map((t) => {
                const isSelected =
                  selectedThread?.threadId === t.threadId && selectedThread?.accountId === t.accountId;
                return (
                  <div
                    key={`${t.accountId}:${t.threadId}`}
                    className={`thread-row ${isSelected ? "selected" : ""} ${t.isUnread ? "unread" : ""}`}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData(
                        DND_THREAD,
                        JSON.stringify({ accountId: t.accountId, threadId: t.threadId })
                      );
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setContextMenu({
                        x: e.clientX,
                        y: e.clientY,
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
                          {
                            label: "Nach Allgemein verschieben",
                            icon: <MailInbox20Regular />,
                            onClick: () => moveToCategory(t.accountId, t.threadId, "PRIMARY"),
                          },
                          {
                            label: "Nach Werbung verschieben",
                            icon: <Tag20Regular />,
                            onClick: () => moveToCategory(t.accountId, t.threadId, "CATEGORY_PROMOTIONS"),
                          },
                          {
                            label: "Nach Soziale Netzwerke",
                            icon: <People20Regular />,
                            onClick: () => moveToCategory(t.accountId, t.threadId, "CATEGORY_SOCIAL"),
                          },
                          {
                            label: "Nach Benachrichtigungen",
                            icon: <Info20Regular />,
                            onClick: () => moveToCategory(t.accountId, t.threadId, "CATEGORY_UPDATES"),
                          },
                          { type: "separator" },
                          {
                            label: "Absender-E-Mail kopieren",
                            icon: <Copy20Regular />,
                            onClick: () => navigator.clipboard.writeText(t.fromEmail),
                          },
                          {
                            label: "Archivieren",
                            icon: <Archive20Regular />,
                            onClick: () => archiveThread(t.accountId, t.threadId),
                          },
                          {
                            label: "Löschen",
                            icon: <Delete20Regular />,
                            danger: true,
                            onClick: () => trashThread(t.accountId, t.threadId),
                          },
                        ],
                      });
                    }}
                    onClick={() => {
                      setSelectedThread(t);
                      onSelectRightTab("reader");
                    }}
                  >
                    <SenderAvatar
                      name={t.fromName}
                      email={t.fromEmail}
                      accounts={accounts}
                      size={36}
                      style={{ marginTop: 2 }}
                    />

                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                          <span className="thread-sender" style={{ fontWeight: t.isUnread ? 600 : 400 }}>
                            {t.fromName}
                          </span>
                          {t.messageCount > 1 && (
                            <Badge appearance="tint" size="small">
                              {t.messageCount}
                            </Badge>
                          )}
                        </div>

                        <Text className="thread-row-time" size={200} style={{ opacity: 0.65, flexShrink: 0 }}>
                          {formatRelativeDate(t.latestDateUnixMs)}
                        </Text>

                        <div className="thread-row-actions">
                          <Tooltip content="Archivieren" relationship="label">
                            <Button
                              appearance="subtle"
                              size="small"
                              icon={<Archive20Regular />}
                              onClick={(e) => {
                                e.stopPropagation();
                                archiveThread(t.accountId, t.threadId);
                              }}
                            />
                          </Tooltip>
                          <Tooltip content={t.isUnread ? "Als gelesen markieren" : "Als ungelesen markieren"} relationship="label">
                            <Button
                              appearance="subtle"
                              size="small"
                              icon={t.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />}
                              onClick={(e) => toggleUnread(e, t)}
                            />
                          </Tooltip>
                          <Tooltip content="Löschen" relationship="label">
                            <Button
                              appearance="subtle"
                              size="small"
                              icon={<Delete20Regular />}
                              onClick={(e) => {
                                e.stopPropagation();
                                trashThread(t.accountId, t.threadId);
                              }}
                            />
                          </Tooltip>
                        </div>
                      </div>

                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginTop: 2 }}>
                        <span className="thread-subject" style={{ fontWeight: t.isUnread ? 600 : 400 }}>
                          {t.subject}
                        </span>
                        {t.hasAttachments && <Attach16Regular style={{ opacity: 0.65, flexShrink: 0 }} />}
                      </div>

                      <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6, marginTop: 2 }}>
                        <span className="thread-snippet">{t.snippet}</span>
                        <button
                          onClick={(e) => toggleStar(e, t)}
                          style={{
                            background: "transparent",
                            border: "none",
                            cursor: "pointer",
                            padding: 2,
                            color: t.isStarred ? "#f5b400" : "var(--colorNeutralForeground3)",
                            display: "flex",
                            flexShrink: 0,
                          }}
                          title="Markieren"
                        >
                          {t.isStarred ? <Star20Filled /> : <Star20Regular />}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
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
          <ComposePane
            tab={composeTabs.find((t) => t.id === activeRightTabId)!}
            accounts={accounts}
            onChange={onUpdateComposeTab}
            onSent={onComposeSent}
            onSavedDraft={onComposeSent}
            onDiscard={onCloseComposeTab}
          />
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
              <ToolbarButton
                compact={readingToolbarCompact}
                label={readingToolbarCompact ? "Termin aus E-Mail erstellen" : "Termin"}
                appearance="subtle"
                icon={<CalendarAdd20Regular />}
                onClick={() => onCreateEventFromMail(latestMessage)}
              />

              <Menu>
                <MenuTrigger disableButtonEnhancement>
                  {readingToolbarCompact ? (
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
                    <MenuItem
                      icon={<MailInbox20Regular />}
                      onClick={() =>
                        moveToCategory(
                          latestMessage.accountId,
                          latestMessage.threadId,
                          "PRIMARY"
                        )
                      }
                    >
                      Allgemein (Posteingang)
                    </MenuItem>
                    <MenuItem
                      icon={<Tag20Regular />}
                      onClick={() =>
                        moveToCategory(
                          latestMessage.accountId,
                          latestMessage.threadId,
                          "CATEGORY_PROMOTIONS"
                        )
                      }
                    >
                      Werbung
                    </MenuItem>
                    <MenuItem
                      icon={<People20Regular />}
                      onClick={() =>
                        moveToCategory(
                          latestMessage.accountId,
                          latestMessage.threadId,
                          "CATEGORY_SOCIAL"
                        )
                      }
                    >
                      Soziale Netzwerke
                    </MenuItem>
                    <MenuItem
                      icon={<Info20Regular />}
                      onClick={() =>
                        moveToCategory(
                          latestMessage.accountId,
                          latestMessage.threadId,
                          "CATEGORY_UPDATES"
                        )
                      }
                    >
                      Benachrichtigungen
                    </MenuItem>
                  </MenuList>
                </MenuPopover>
              </Menu>

              <div style={{ marginLeft: "auto" }}>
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
              {shouldCollapseMiddle ? (
                <>
                  <ThreadMessageCard
                    message={messages[0]}
                    expanded={Boolean(expandedIds[messages[0].id])}
                    darkCanvas={darkCanvas}
                    autoLoadRemoteImages={autoLoadRemoteImages}
                    accounts={accounts}
                    onToggleExpand={() => toggleExpand(messages[0].id)}
                    onToggleDarkCanvas={() => setDarkCanvas((v) => !v)}
                    onReply={handleReply}
                    onForward={handleForward}
                    onOpenContextMenu={setContextMenu}
                  />

                  <div
                    className="thread-collapse-bar"
                    onClick={() => setShowMiddleMessages(true)}
                    title={`${hiddenMiddleCount} weitere Nachrichten anzeigen`}
                  >
                    <div className="thread-collapse-pill">{hiddenMiddleCount}</div>
                    <div className="thread-collapse-line" />
                  </div>

                  {messages.slice(messages.length - 2).map((m) => (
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
                      onForward={handleForward}
                      onOpenContextMenu={setContextMenu}
                    />
                  ))}
                </>
              ) : (
                messages.map((m) => (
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
                    onForward={handleForward}
                    onOpenContextMenu={setContextMenu}
                  />
                ))
              )}

              {/* Gmail-style Bottom Reply / Forward Pill Buttons */}
              <div style={{ display: "flex", gap: 10, paddingTop: 6, paddingBottom: 16 }}>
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
    </div>
  );
}
