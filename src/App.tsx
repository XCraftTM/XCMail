import { lazy, Suspense, useEffect, useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  FluentProvider,
  Input,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
  Spinner,
  Text,
  Tooltip,
  webDarkTheme,
  webLightTheme,
} from "@fluentui/react-components";
import {
  ArrowSync20Regular,
  CalendarLtr24Regular,
  Delete20Regular,
  Dismiss16Regular,
  Mail24Regular,
  People24Regular,
  Save20Regular,
  Search20Regular,
  Settings24Regular,
} from "@fluentui/react-icons";
import { listen } from "@tauri-apps/api/event";
import { Account, api, AppSettings, ComposeRequest, MailMessage, SyncResult } from "./api/tauri";
import { AccountSwitcher } from "./components/AccountSwitcher";
import type { ComposeDraftTab } from "./components/ComposePane";
import {
  type ComposeFormat,
  getDefaultComposeFormat,
  pruneInlineImages,
  quoteAsMarkdown,
} from "./compose/composeLite";
import { AppToaster, errorText, useNotify } from "./components/Notifications";
import { applyAutostartDefault } from "./autostart";
import { getPref, getSignature } from "./prefs";
import { setLanguagePref } from "./i18n";
import { appText } from "./i18n/messages/app";
import { checkForUpdate, installUpdate, UPDATE_CHECK_INTERVAL_MS, type Update } from "./updater";
import { useStableCallback } from "./hooks/useStableCallback";
import { MailView } from "./views/MailView";

const CalendarView = lazy(() => import("./views/CalendarView").then((m) => ({ default: m.CalendarView })));
const ContactsView = lazy(() => import("./views/ContactsView").then((m) => ({ default: m.ContactsView })));
const SettingsView = lazy(() => import("./views/SettingsView").then((m) => ({ default: m.SettingsView })));

const LAST_ACCOUNT_KEY = "xcmail.lastAccountId.v1";

function ViewFallback() {
  return (
    <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <Spinner />
    </div>
  );
}

type Section = "mail" | "calendar" | "contacts" | "settings";

function splitAddresses(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const normalizeBody = (s: string) => s.replace(/\s+/g, " ").trim();
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

function isDraftDirty(tab: ComposeDraftTab): boolean {
  const base = tab.baseline ?? { bodyText: "", bodyHtml: "", source: "", to: [], cc: [], bcc: [], subject: "" };
  const format = tab.format ?? "rich";
  const content = format === "rich" ? tab.bodyHtml : tab.source ?? "";
  const activeImages = pruneInlineImages(content, tab.inlineImages ?? []);
  const richHtmlChanged =
    format === "rich" &&
    normalizeBody(tab.bodyHtml) !== normalizeBody(base.bodyHtml ?? "");
  return (
    !sameList(tab.to, base.to ?? []) ||
    !sameList(tab.cc, base.cc ?? []) ||
    !sameList(tab.bcc, base.bcc ?? []) ||
    tab.subject.trim() !== (base.subject ?? "").trim() ||
    normalizeBody(tab.bodyText) !== normalizeBody(base.bodyText) ||
    richHtmlChanged ||
    normalizeBody(tab.source ?? "") !== normalizeBody(base.source) ||
    activeImages.length > 0 ||
    tab.attachments.length > 0
  );
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/**
 * Starting content of a new draft in the given format. Reply/forward templates come as plain
 * text ("\n\n--- Ursprüngliche Nachricht ... ---\n<text>"): in Markdown the original is quoted
 * with ">", in HTML it becomes a <blockquote>.
 */
function initialSource(format: ComposeFormat, text: string, signature: string): string {
  const sig = signature.trim();
  const sigLines = sig ? sig.split(/\r?\n/) : [];
  if (format === "markdown") {
    // Two trailing spaces = line break; the blank line before "-- " keeps it from becoming a heading.
    const sigBlock = sig ? `\n\n-- ${"  \n"}${sigLines.join("  \n")}\n` : "";
    const quote = text.trim() ? `\n\n${quoteAsMarkdown(text.trim())}\n` : "";
    return sigBlock || quote ? `${sigBlock}${quote}` : "";
  }
  if (format === "html") {
    const sigBlock = sig ? `<p><br></p>\n<p>-- <br>\n${sigLines.map(escapeHtml).join("<br>\n")}</p>\n` : "";
    const quote = text.trim()
      ? `<p><br></p>\n<blockquote style="margin:0;padding-left:12px;border-left:3px solid #d1d9e0;color:#59636e;">\n${escapeHtml(text.trim()).replace(/\n/g, "<br>\n")}\n</blockquote>\n`
      : "";
    return `${sigBlock}${quote}`;
  }
  return "";
}

/** Rich-text start content: the signature goes above the quoted original ("\n\n--- ..."). */
function withSignature(bodyText: string, bodyHtml: string, signature: string): { text: string; html: string } {
  const sig = signature.trim();
  if (!sig) return { text: bodyText, html: bodyHtml };
  return {
    text: `\n\n-- \n${sig}${bodyText}`,
    html: bodyHtml
      ? `<div><br></div><div>-- <br>${sig.split(/\r?\n/).map(escapeHtml).join("<br>")}</div>${bodyHtml}`
      : "",
  };
}

/** "system" follows Windows' light/dark app mode (and switches live when it changes). */
function useResolvedTheme(theme: AppSettings["theme"]): "dark" | "light" {
  const [systemDark, setSystemDark] = useState(() => window.matchMedia("(prefers-color-scheme: dark)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => setSystemDark(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  if (theme === "system") return systemDark ? "dark" : "light";
  return theme;
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>({
    theme: "dark",
    minimizeToTray: true,
    syncIntervalSeconds: 30,
    autoLoadRemoteImages: false,
    notificationsEnabled: true,
    notificationPreview: true,
    language: "system",
  });
  const resolvedTheme = useResolvedTheme(settings.theme);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [activeAccount, setActiveAccount] = useState<Account | null>(null);
  const [section, setSection] = useState<Section>("mail");
  const [mailSidebarOpen, setMailSidebarOpen] = useState(true);
  const [calendarSidebarOpen, setCalendarSidebarOpen] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [openThreadRequest, setOpenThreadRequest] = useState<{ accountId: string; threadId: string } | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  // Inline right-pane compose tabs + close confirmation modal
  const [composeTabs, setComposeTabs] = useState<ComposeDraftTab[]>([]);
  const [activeRightTabId, setActiveRightTabId] = useState<string>("reader");
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null);
  const [savingDraftOnClose, setSavingDraftOnClose] = useState(false);
  const [prefillMail, setPrefillMail] = useState<MailMessage | null>(null);
  // Banner under the top bar when a sync failed (tracked per account) or the computer is offline.
  const [syncErrors, setSyncErrors] = useState<Record<string, string>>({});
  const [offline, setOffline] = useState(() => !navigator.onLine);
  const syncProblem = Object.values(syncErrors).filter(Boolean).join(" · ") || null;
  // Sections are mounted on first visit and then kept (hidden), so the mail view keeps its
  // folder, selection and scroll position and the calendar doesn't re-sync on every visit.
  const [visitedSections, setVisitedSections] = useState<Set<Section>>(() => new Set(["mail"]));

  // A newer version found on GitHub Releases (banner under the top bar).
  const [update, setUpdate] = useState<Update | null>(null);
  const [dismissedUpdateVersion, setDismissedUpdateVersion] = useState<string | null>(null);
  const [updateProgress, setUpdateProgress] = useState<number | null | undefined>(undefined);
  const [updateInstalling, setUpdateInstalling] = useState(false);

  useEffect(() => {
    document.documentElement.style.colorScheme = resolvedTheme;
  }, [resolvedTheme]);

  // Tell the Rust host whether closing to tray must keep the WebView alive (unsaved drafts
  // or an active update download) or may destroy it to reclaim ~150-300 MB of WebView2 RAM.
  const keepWebviewAlive = composeTabs.length > 0 || updateProgress !== undefined;
  useEffect(() => {
    api.setKeepWebviewAlive(keepWebviewAlive).catch(() => {});
  }, [keepWebviewAlive]);

  // Remember the active account so reopening from the tray returns to the same mailbox.
  useEffect(() => {
    if (!activeAccount) return;
    try {
      localStorage.setItem(LAST_ACCOUNT_KEY, activeAccount.id);
    } catch {}
  }, [activeAccount?.id]);

  // Calendar and contacts exist only for Google accounts (plain mail accounts have neither).
  const googleAccounts = accounts.filter((a) => a.kind !== "imap");
  const googleActiveAccount =
    activeAccount && activeAccount.kind !== "imap" ? activeAccount : googleAccounts.find((a) => a.isDefault) ?? googleAccounts[0] ?? null;

  const notify = useNotify();
  const t = appText.use();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const composeTabsRef = useRef(composeTabs);
  composeTabsRef.current = composeTabs;

  useEffect(() => {
    setVisitedSections((prev) => (prev.has(section) ? prev : new Set(prev).add(section)));
  }, [section]);

  const onReconnectSync = useStableCallback(() => {
    setSyncErrors({});
    if (accounts.length > 0 && !syncing) triggerSync();
  });

  useEffect(() => {
    let reconnectTimer: number | null = null;
    const goOnline = () => {
      setOffline(false);
      reconnectTimer = window.setTimeout(() => onReconnectSync(), 1500);
    };
    const goOffline = () => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      setOffline(true);
    };
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, [onReconnectSync]);

  const loadAccounts = async () => {
    const list = await api.listAccounts();
    setAccounts(list);
    setActiveAccount((prev) => {
      if (prev && list.some((a) => a.id === prev.id)) {
        return list.find((a) => a.id === prev.id) ?? null;
      }
      try {
        const savedId = localStorage.getItem(LAST_ACCOUNT_KEY);
        if (savedId) {
          const saved = list.find((a) => a.id === savedId);
          if (saved) return saved;
        }
      } catch {}
      return list.find((a) => a.isDefault) ?? list[0] ?? null;
    });
    if (list.length === 0) setSection("settings");
    return list;
  };

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const s = await api.getSettings();
        if (!alive) return;
        setSettings(s);
        setLanguagePref(s.language);
        // First run of the installed app: "Mit Windows starten" on (can be turned off in the settings).
        applyAutostartDefault();
        const list = await loadAccounts();
        if (alive && list.length > 0) {
          triggerSync();
        }
      } catch (e) {
        if (alive) setSyncErrors({ _init: errorText(e) });
      }
    })();

    // A clicked new-mail notification (the backend already brought the window up).
    const unlistenOpen = listen<{ accountId: string; threadId: string }>("open-thread", (event) => {
      setSection("mail");
      setSearchQuery("");
      setOpenThreadRequest({ ...event.payload });
    });
    // If the notification tap had to recreate the WebView from the tray, pick up the queued target.
    api
      .takePendingOpenThread()
      .then((pending) => {
        if (!alive || !pending) return;
        setSection("mail");
        setSearchQuery("");
        setOpenThreadRequest(pending);
      })
      .catch(() => {});

    // Every sync (background or started here) ends with this event; update errors per account
    // so a single-account IDLE sync never erases an active error from another account.
    const unlistenPromise = listen<SyncResult[]>("sync-completed", (event) => {
      loadAccounts().catch(() => {});
      setRefreshTick((t) => t + 1);
      const payload = event.payload ?? [];
      if (payload.length === 0) return;
      setSyncErrors((prev) => {
        const next = { ...prev };
        delete next._sync;
        delete next._init;
        for (const r of payload) {
          if (r.error) next[r.accountId] = r.error;
          else delete next[r.accountId];
        }
        return next;
      });
    });

    return () => {
      alive = false;
      unlistenPromise.then((fn) => fn());
      unlistenOpen.then((fn) => fn());
    };
  }, []);

  // Update check: shortly after start (not competing with the first sync) and every few
  // hours, unless turned off in Einstellungen → Allgemein. Failures (offline …) stay silent.
  useEffect(() => {
    const run = () => {
      if (!getPref("autoUpdateCheck")) return;
      checkForUpdate()
        .then((u) => {
          if (!u) return;
          setUpdate((prev) => {
            if (prev && prev !== u) prev.close().catch(() => {});
            return u;
          });
        })
        .catch(() => {});
    };
    const first = window.setTimeout(run, 15_000);
    const timer = window.setInterval(run, UPDATE_CHECK_INTERVAL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, []);

  const startUpdate = async () => {
    if (!update || updateProgress !== undefined) return;
    setUpdateProgress(null);
    setUpdateInstalling(false);
    try {
      await installUpdate(update, setUpdateProgress, () => setUpdateInstalling(true));
    } catch (e) {
      setUpdateProgress(undefined);
      setUpdateInstalling(false);
      notify({ intent: "error", title: t.updateFailed, body: errorText(e) });
    }
  };

  const triggerSync = async () => {
    if (syncing || offline || accounts.length === 0) return;
    setSyncing(true);
    try {
      // The refresh (and the error banner) happens in the "sync-completed" listener.
      await api.syncAllAccounts();
    } catch (e) {
      setSyncErrors((prev) => ({ ...prev, _sync: errorText(e) }));
    } finally {
      setSyncing(false);
    }
  };

  /** Searches Gmail on the server (beyond the locally synced mail) and adds the hits. */
  const searchGmail = async () => {
    const query = searchQuery.trim();
    if (!activeAccount || !query) return;
    if (activeAccount.kind === "imap") return;
    setSyncing(true);
    try {
      const found = await api.searchGmailRemote(activeAccount.id, query);
      setRefreshTick((t) => t + 1);
      notify({
        intent: found > 0 ? "success" : "info",
        title: found > 0 ? t.gmailHits(found) : t.noMoreGmailHits,
      });
    } catch (e) {
      notify({ intent: "error", title: t.gmailSearchFailed, body: errorText(e) });
    } finally {
      setSyncing(false);
    }
  };

  const handleRemoteSearch = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && searchQuery) {
      setSearchQuery("");
      return;
    }
    if (e.key === "Enter") {
      if (section !== "mail") setSection("mail");
      if (activeAccount?.kind !== "imap") searchGmail();
    }
  };

  const openComposeTab = (template?: Partial<ComposeRequest>) => {
    const accId = template?.accountId ?? activeAccount?.id ?? accounts[0]?.id;
    if (!accId) {
      setSection("settings");
      return;
    }
    const id = `compose-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const format = getDefaultComposeFormat();
    const signature = getSignature(accId);
    const rich = withSignature(template?.bodyText ?? "", template?.bodyHtml ?? "", signature);
    const source = initialSource(format, template?.bodyText ?? "", signature);
    const initialTo = splitAddresses(template?.to);
    const initialCc = splitAddresses(template?.cc);
    const initialBcc = splitAddresses(template?.bcc);
    const initialSubject = template?.subject ?? "";
    const newTab: ComposeDraftTab = {
      format,
      source,
      baseline: {
        bodyText: rich.text,
        bodyHtml: rich.html,
        source,
        to: initialTo,
        cc: initialCc,
        bcc: initialBcc,
        subject: initialSubject,
      },
      inlineImages: [],
      id,
      accountId: accId,
      to: initialTo,
      cc: initialCc,
      bcc: initialBcc,
      subject: initialSubject,
      bodyText: rich.text,
      bodyHtml: rich.html,
      attachments: template?.attachmentPaths ?? [],
      inReplyTo: template?.inReplyTo ?? null,
      references: template?.references ?? null,
      threadId: template?.threadId ?? null,
    };
    setComposeTabs((prev) => [...prev, newTab]);
    setActiveRightTabId(id);
    setSection("mail");
  };

  const updateComposeTab = (updated: ComposeDraftTab) => {
    setComposeTabs((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
  };

  const forceCloseComposeTab = (tabId: string, cleanupStaged = false) => {
    const closing = composeTabsRef.current.find((t) => t.id === tabId);
    if (cleanupStaged && closing && closing.attachments.length > 0) {
      api.unstageAttachment(closing.attachments).catch(() => {});
    }
    // Uses the latest tabs and the *current* active tab (functional update). Before, a send
    // that finished after the user switched tabs read a stale active tab and jumped away.
    const remaining = composeTabsRef.current.filter((t) => t.id !== tabId);
    setComposeTabs((prev) => prev.filter((t) => t.id !== tabId));
    setActiveRightTabId((current) => (current === tabId ? remaining[remaining.length - 1]?.id ?? "reader" : current));
  };

  const requestCloseComposeTab = (tabId: string) => {
    const tab = composeTabsRef.current.find((t) => t.id === tabId);
    if (!tab) return;
    if (!isDraftDirty(tab)) {
      forceCloseComposeTab(tabId, true);
      return;
    }
    setPendingCloseTabId(tabId);
  };

  const handleSaveDraftAndClose = async () => {
    const tab = composeTabs.find((t) => t.id === pendingCloseTabId);
    if (!tab) {
      setPendingCloseTabId(null);
      return;
    }
    setSavingDraftOnClose(true);
    try {
      const { buildComposeBodies } = await import("./compose/composeFormat");
      const format = tab.format ?? "rich";
      const content = format === "rich" ? tab.bodyHtml : tab.source ?? "";
      const bodies = buildComposeBodies(
        format,
        tab.source ?? "",
        tab.bodyHtml,
        tab.bodyText,
        pruneInlineImages(content, tab.inlineImages ?? [])
      );
      await api.saveGmailDraft({
        accountId: tab.accountId,
        to: tab.to.join(", "),
        cc: tab.cc.length > 0 ? tab.cc.join(", ") : null,
        bcc: tab.bcc.length > 0 ? tab.bcc.join(", ") : null,
        subject: tab.subject.trim(),
        bodyText: bodies.bodyText,
        bodyHtml: bodies.bodyHtml,
        attachmentPaths: tab.attachments,
        inReplyTo: tab.inReplyTo ?? null,
        references: tab.references ?? null,
        threadId: tab.threadId ?? null,
      });
      forceCloseComposeTab(tab.id);
      setPendingCloseTabId(null);
      setRefreshTick((t) => t + 1);
      notify({ intent: "success", title: t.draftSaved });
    } catch (e) {
      notify({ intent: "error", title: t.draftSaveFailed, body: errorText(e) });
    } finally {
      setSavingDraftOnClose(false);
    }
  };

  const handleComposeDone = (tabId: string) => {
    forceCloseComposeTab(tabId);
    setRefreshTick((t) => t + 1);
  };

  // Global desktop keyboard shortcuts (disable browser Find / Print / Close-Window).
  // Uses a stable callback so typing in ComposePane doesn't re-bind the window listener.
  const handleGlobalKeyDown = useStableCallback((e: KeyboardEvent) => {
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();

    if (ctrl && key === "p") {
      e.preventDefault();
      return;
    }

    if (e.key === "F5" || (ctrl && key === "r")) {
      e.preventDefault();
      if (!syncing && !offline && accounts.length > 0) triggerSync();
      return;
    }

    // Do not steal focus or trigger navigation while a modal dialog is open.
    if (document.querySelector("[role='dialog'], [role='alertdialog']")) {
      return;
    }

    if (ctrl && key === "f") {
      e.preventDefault();
      if (section !== "mail") setSection("mail");
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      return;
    }

    if (ctrl && key === "n") {
      e.preventDefault();
      openComposeTab();
      return;
    }

    if (ctrl && key === "w") {
      e.preventDefault();
      if (section === "mail" && activeRightTabId !== "reader") {
        requestCloseComposeTab(activeRightTabId);
      }
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", handleGlobalKeyDown, true);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown, true);
  }, [handleGlobalKeyDown]);

  // "Konto hinzufügen" / "Konten verwalten" in the account switcher target Einstellungen → Konten.
  const [addAccountRequest, setAddAccountRequest] = useState(0);
  const [settingsInitialSection, setSettingsInitialSection] = useState<"accounts" | "general" | undefined>(undefined);
  const handleAddAccountFromSwitcher = () => {
    setSettingsInitialSection("accounts");
    setSection("settings");
    setAddAccountRequest((n) => n + 1);
  };
  const handleManageAccountsFromSwitcher = () => {
    setSettingsInitialSection("accounts");
    setSection("settings");
  };
  const handleAccountDisconnected = (accountId: string) => {
    setSyncErrors((prev) => {
      if (!(accountId in prev)) return prev;
      const next = { ...prev };
      delete next[accountId];
      return next;
    });
    // Close any open compose tabs belonging to the removed account.
    const orphaned = composeTabsRef.current.filter((t) => t.accountId === accountId);
    for (const tab of orphaned) forceCloseComposeTab(tab.id, true);
  };


  return (
    <FluentProvider theme={resolvedTheme === "light" ? webLightTheme : webDarkTheme}>
      <div
        className="app-shell"
        onContextMenu={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest("input, textarea, [contenteditable='true']")) return;
          if (window.getSelection()?.toString()) return;
          e.preventDefault();
        }}
      >
        {/* Top Outlook/Gmail Hybrid Header */}
        <header className="top-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Text size={400} weight="semibold" style={{ letterSpacing: "-0.01em" }}>
              XCMail
            </Text>
          </div>

          <Input
            ref={searchInputRef}
            contentBefore={<Search20Regular />}
            contentAfter={
              searchQuery ? (
                <Button
                  appearance="transparent"
                  size="small"
                  icon={<Dismiss16Regular />}
                  aria-label={t.clearSearch}
                  title={t.clearSearchTitle}
                  onClick={() => {
                    setSearchQuery("");
                    searchInputRef.current?.focus();
                  }}
                />
              ) : undefined
            }
            aria-label={t.searchAria}
            placeholder={activeAccount?.kind === "imap" ? t.searchPlaceholderLocal : t.searchPlaceholder}
            value={searchQuery}
            onChange={(_, d) => setSearchQuery(d.value)}
            onKeyDown={handleRemoteSearch}
            style={{ width: 460, maxWidth: "48vw", borderRadius: 20 }}
          />

          <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
            <Tooltip content={t.syncTooltip} relationship="label">
              <Button
                appearance="subtle"
                icon={syncing ? <Spinner size="tiny" /> : <ArrowSync20Regular />}
                onClick={triggerSync}
                disabled={syncing || offline || accounts.length === 0}
              />
            </Tooltip>

            <AccountSwitcher
              accounts={accounts}
              activeAccount={activeAccount}
              onSelectAccount={(acc) => setActiveAccount(acc)}
              onAddAccount={handleAddAccountFromSwitcher}
              onOpenSettings={handleManageAccountsFromSwitcher}
            />
          </div>
        </header>

        {update && dismissedUpdateVersion !== update.version && (
          <MessageBar intent="info" layout="singleline" style={{ borderRadius: 0, flexShrink: 0 }}>
            <MessageBarBody>
              <MessageBarTitle>{t.updateAvailable(update.version)}</MessageBarTitle>
              {updateProgress === undefined
                ? t.updateBody(update.currentVersion)
                : updateInstalling
                  ? t.installing
                  : updateProgress === null
                    ? t.downloading
                    : t.downloadingPercent(updateProgress)}
            </MessageBarBody>
            <MessageBarActions
              containerAction={
                <Button
                  appearance="transparent"
                  size="small"
                  icon={<Dismiss16Regular />}
                  aria-label={t.later}
                  disabled={updateProgress !== undefined}
                  onClick={() => setDismissedUpdateVersion(update.version)}
                />
              }
            >
              <Button size="small" appearance="primary" onClick={startUpdate} disabled={updateProgress !== undefined}>
                {t.updateNow}
              </Button>
            </MessageBarActions>
          </MessageBar>
        )}

        {(offline || syncProblem) && (
          <MessageBar intent={offline ? "warning" : "error"} layout="singleline" style={{ borderRadius: 0, flexShrink: 0 }}>
            <MessageBarBody>
              <MessageBarTitle>{offline ? t.offline : t.syncFailed}</MessageBarTitle>
              {offline ? t.offlineBody : syncProblem}
            </MessageBarBody>
            {!offline && (
              <MessageBarActions
                containerAction={
                  <Button
                    appearance="transparent"
                    size="small"
                    icon={<Dismiss16Regular />}
                    aria-label={t.dismiss}
                    onClick={() => setSyncErrors({})}
                  />
                }
              >
                <Button size="small" onClick={triggerSync} disabled={syncing}>
                  {t.retry}
                </Button>
              </MessageBarActions>
            )}
          </MessageBar>
        )}

        {/* Body: Compact Left Rail + Active View */}
        <div className="workspace">
          <nav className="nav-rail" aria-label="XCMail">
            <Tooltip content={t.navMail} relationship="label" positioning="after">
              <button
                type="button"
                aria-current={section === "mail" ? "page" : undefined}
                className={`nav-rail-btn ${section === "mail" ? "active" : ""}`}
                onClick={() => {
                  if (section === "mail") setMailSidebarOpen((v) => !v);
                  else setSection("mail");
                }}
              >
                <Mail24Regular />
              </button>
            </Tooltip>
            <Tooltip content={t.navCalendar} relationship="label" positioning="after">
              <button
                type="button"
                aria-current={section === "calendar" ? "page" : undefined}
                className={`nav-rail-btn ${section === "calendar" ? "active" : ""}`}
                onClick={() => {
                  if (section === "calendar") setCalendarSidebarOpen((v) => !v);
                  else setSection("calendar");
                }}
              >
                <CalendarLtr24Regular />
              </button>
            </Tooltip>
            <Tooltip content={t.navContacts} relationship="label" positioning="after">
              <button
                type="button"
                aria-current={section === "contacts" ? "page" : undefined}
                className={`nav-rail-btn ${section === "contacts" ? "active" : ""}`}
                onClick={() => setSection("contacts")}
              >
                <People24Regular />
              </button>
            </Tooltip>

            <div style={{ marginTop: "auto" }}>
              <Tooltip content={t.navSettings} relationship="label" positioning="after">
                <button
                  type="button"
                  aria-current={section === "settings" ? "page" : undefined}
                  className={`nav-rail-btn ${section === "settings" ? "active" : ""}`}
                  onClick={() => {
                    setSettingsInitialSection(undefined);
                    setSection("settings");
                  }}
                >
                  <Settings24Regular />
                </button>
              </Tooltip>
            </div>
          </nav>

          {/* Mail and calendar stay mounted once visited (hidden via display:none). */}
          <div style={{ display: section === "mail" ? "contents" : "none" }}>
            <MailView
              active={section === "mail"}
              onSearchGmail={searchGmail}
              accounts={accounts}
              activeAccount={activeAccount}
              onSelectAccount={(acc) => setActiveAccount(acc)}
              appTheme={resolvedTheme}
              autoLoadRemoteImages={settings.autoLoadRemoteImages}
              sidebarOpen={mailSidebarOpen}
              onToggleSidebar={() => setMailSidebarOpen((v) => !v)}
              composeTabs={composeTabs}
              activeRightTabId={activeRightTabId}
              onSelectRightTab={setActiveRightTabId}
              onUpdateComposeTab={updateComposeTab}
              onCloseComposeTab={requestCloseComposeTab}
              onComposeSent={handleComposeDone}
              searchQuery={searchQuery}
              refreshTick={refreshTick}
              onOpenCompose={openComposeTab}
              onCreateEventFromMail={(msg) => {
                setPrefillMail(msg);
                setSection("calendar");
              }}
              onAccountsUpdated={loadAccounts}
              openThreadRequest={openThreadRequest}
              onConsumeOpenThread={() => setOpenThreadRequest(null)}
            />
          </div>

          {visitedSections.has("calendar") && (
            <div style={{ display: section === "calendar" ? "contents" : "none" }}>
              <Suspense fallback={<ViewFallback />}>
                <CalendarView
                  accounts={googleAccounts}
                  activeAccount={googleActiveAccount}
                  sidebarOpen={calendarSidebarOpen}
                  onToggleSidebar={() => setCalendarSidebarOpen((v) => !v)}
                  refreshTick={refreshTick}
                  prefillMail={prefillMail}
                  onConsumePrefill={() => setPrefillMail(null)}
                  onAccountsChanged={() => {
                    loadAccounts().catch(() => {});
                    setRefreshTick((t) => t + 1);
                  }}
                />
              </Suspense>
            </div>
          )}

          {section === "contacts" && (
            <Suspense fallback={<ViewFallback />}>
              <ContactsView
                activeAccount={googleActiveAccount}
                refreshTick={refreshTick}
                onMailToContact={(email) => openComposeTab({ to: email })}
              />
            </Suspense>
          )}

          {section === "settings" && (
            <Suspense fallback={<ViewFallback />}>
              <SettingsView
                accounts={accounts}
                settings={settings}
                initialSection={settingsInitialSection}
                addAccountRequest={addAccountRequest}
                onConsumeAddAccountRequest={() => setAddAccountRequest(0)}
                onAccountDisconnected={handleAccountDisconnected}
                onSettingsChanged={setSettings}
                onAccountsChanged={() => {
                  loadAccounts().catch(() => {});
                  setRefreshTick((t) => t + 1);
                }}
              />
            </Suspense>
          )}
        </div>

        {/* Unsaved Draft Close Confirmation Dialog */}
        <Dialog
          open={Boolean(pendingCloseTabId)}
          onOpenChange={(_, d) => {
            if (!d.open && !savingDraftOnClose) setPendingCloseTabId(null);
          }}
        >
          <DialogSurface style={{ maxWidth: 440 }}>
            <DialogBody>
              <DialogTitle>{t.unsentTitle}</DialogTitle>
              <DialogContent>
                <Text>{t.unsentBody}</Text>
              </DialogContent>
              <DialogActions>
                <Button
                  appearance="subtle"
                  disabled={savingDraftOnClose}
                  onClick={() => setPendingCloseTabId(null)}
                >
                  {t.cancel}
                </Button>
                <Button
                  appearance="secondary"
                  icon={<Delete20Regular />}
                  disabled={savingDraftOnClose}
                  onClick={() => {
                    if (pendingCloseTabId) forceCloseComposeTab(pendingCloseTabId, true);
                    setPendingCloseTabId(null);
                  }}
                >
                  {t.discard}
                </Button>
                <Button
                  appearance="primary"
                  icon={<Save20Regular />}
                  disabled={savingDraftOnClose}
                  onClick={handleSaveDraftAndClose}
                >
                  {savingDraftOnClose ? t.saving : t.saveAsDraft}
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
        <AppToaster />
      </div>
    </FluentProvider>
  );
}
