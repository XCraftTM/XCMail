import { useEffect, useRef, useState } from "react";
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
import { type ComposeDraftTab } from "./components/ComposePane";
import {
  buildComposeBodies,
  type ComposeFormat,
  getDefaultComposeFormat,
  pruneInlineImages,
  quoteAsMarkdown,
} from "./compose/composeFormat";
import { AppToaster, errorText, useNotify } from "./components/Notifications";
import { applyAutostartDefault } from "./autostart";
import { getPref, getSignature } from "./prefs";
import { setLanguagePref } from "./i18n";
import { checkForUpdate, installUpdate, UPDATE_CHECK_INTERVAL_MS, type Update } from "./updater";
import { CalendarView } from "./views/CalendarView";
import { ContactsView } from "./views/ContactsView";
import { MailView } from "./views/MailView";
import { SettingsView } from "./views/SettingsView";

type Section = "mail" | "calendar" | "contacts" | "settings";

function splitAddresses(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

const normalizeBody = (s: string) => s.replace(/\s+/g, " ").trim();

function isDraftDirty(tab: ComposeDraftTab): boolean {
  const base = tab.baseline ?? { bodyText: "", source: "" };
  return (
    tab.to.length > 0 ||
    tab.cc.length > 0 ||
    tab.bcc.length > 0 ||
    tab.subject.trim().length > 0 ||
    normalizeBody(tab.bodyText) !== normalizeBody(base.bodyText) ||
    normalizeBody(tab.source ?? "") !== normalizeBody(base.source) ||
    (tab.inlineImages ?? []).length > 0 ||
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
  const [syncing, setSyncing] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  // Inline right-pane compose tabs + close confirmation modal
  const [composeTabs, setComposeTabs] = useState<ComposeDraftTab[]>([]);
  const [activeRightTabId, setActiveRightTabId] = useState<string>("reader");
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null);
  const [savingDraftOnClose, setSavingDraftOnClose] = useState(false);
  const [prefillMail, setPrefillMail] = useState<MailMessage | null>(null);
  // Banner under the top bar when a sync failed or the computer is offline.
  const [syncProblem, setSyncProblem] = useState<string | null>(null);
  const [offline, setOffline] = useState(() => !navigator.onLine);
  // Sections are mounted on first visit and then kept (hidden), so the mail view keeps its
  // folder, selection and scroll position and the calendar doesn't re-sync on every visit.
  const [visitedSections, setVisitedSections] = useState<Set<Section>>(() => new Set(["mail"]));

  // A newer version found on GitHub Releases (banner under the top bar).
  const [update, setUpdate] = useState<Update | null>(null);
  const [updateDismissed, setUpdateDismissed] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<number | null | undefined>(undefined);

  // Calendar and contacts exist only for Google accounts (plain mail accounts have neither).
  const googleAccounts = accounts.filter((a) => a.kind !== "imap");
  const googleActiveAccount =
    activeAccount && activeAccount.kind !== "imap" ? activeAccount : googleAccounts.find((a) => a.isDefault) ?? googleAccounts[0] ?? null;

  const notify = useNotify();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const composeTabsRef = useRef(composeTabs);
  composeTabsRef.current = composeTabs;

  useEffect(() => {
    setVisitedSections((prev) => (prev.has(section) ? prev : new Set(prev).add(section)));
  }, [section]);

  useEffect(() => {
    const goOnline = () => setOffline(false);
    const goOffline = () => setOffline(true);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  const loadAccounts = async () => {
    const list = await api.listAccounts();
    setAccounts(list);
    setActiveAccount((prev) => {
      if (prev && list.some((a) => a.id === prev.id)) {
        return list.find((a) => a.id === prev.id) ?? null;
      }
      return list.find((a) => a.isDefault) ?? list[0] ?? null;
    });
    if (list.length === 0) setSection("settings");
    return list;
  };

  useEffect(() => {
    (async () => {
      const s = await api.getSettings();
      setSettings(s);
      setLanguagePref(s.language);
      // First run of the installed app: "Mit Windows starten" on (can be turned off in the settings).
      applyAutostartDefault();
      const list = await loadAccounts();
      if (list.length > 0) {
        triggerSync();
      }
    })();

    // Every sync (background or started here) ends with this event; it is the one place
    // that refreshes accounts and views after a sync.
    const unlistenPromise = listen<SyncResult[]>("sync-completed", (event) => {
      loadAccounts();
      setRefreshTick((t) => t + 1);
      const failed = (event.payload ?? []).filter((r) => r.error);
      setSyncProblem(failed.length > 0 ? failed.map((r) => r.error).join(" · ") : null);
    });

    return () => {
      unlistenPromise.then((fn) => fn());
    };
  }, []);

  // Update check: shortly after start (not competing with the first sync) and every few
  // hours, unless turned off in Einstellungen → Allgemein. Failures (offline …) stay silent.
  useEffect(() => {
    const run = () => {
      if (!getPref("autoUpdateCheck")) return;
      checkForUpdate()
        .then((u) => {
          if (u) setUpdate(u);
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
    if (!update) return;
    setUpdateProgress(null);
    try {
      await installUpdate(update, setUpdateProgress);
    } catch (e) {
      setUpdateProgress(undefined);
      notify({ intent: "error", title: "Update fehlgeschlagen", body: errorText(e) });
    }
  };

  const triggerSync = async () => {
    setSyncing(true);
    try {
      // The refresh (and the error banner) happens in the "sync-completed" listener.
      await api.syncAllAccounts();
    } catch (e) {
      setSyncProblem(errorText(e));
    } finally {
      setSyncing(false);
    }
  };

  /** Searches Gmail on the server (beyond the locally synced mail) and adds the hits. */
  const searchGmail = async () => {
    const query = searchQuery.trim();
    if (!activeAccount || !query) return;
    setSyncing(true);
    try {
      const found = await api.searchGmailRemote(activeAccount.id, query);
      setRefreshTick((t) => t + 1);
      notify({
        intent: found > 0 ? "success" : "info",
        title: found > 0 ? `${found} Treffer aus Gmail geladen` : "Keine weiteren Treffer in Gmail",
      });
    } catch (e) {
      notify({ intent: "error", title: "Gmail-Suche fehlgeschlagen", body: errorText(e) });
    } finally {
      setSyncing(false);
    }
  };

  const handleRemoteSearch = (e: React.KeyboardEvent) => {
    if (e.key === "Escape" && searchQuery) {
      setSearchQuery("");
      return;
    }
    if (e.key === "Enter") searchGmail();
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
    const newTab: ComposeDraftTab = {
      format,
      source,
      baseline: { bodyText: rich.text, source },
      inlineImages: [],
      id,
      accountId: accId,
      to: splitAddresses(template?.to),
      cc: splitAddresses(template?.cc),
      bcc: splitAddresses(template?.bcc),
      subject: template?.subject ?? "",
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

  const forceCloseComposeTab = (tabId: string) => {
    // Uses the latest tabs and the *current* active tab (functional update). Before, a send
    // that finished after the user switched tabs read a stale active tab and jumped away.
    const remaining = composeTabsRef.current.filter((t) => t.id !== tabId);
    setComposeTabs((prev) => prev.filter((t) => t.id !== tabId));
    setActiveRightTabId((current) => (current === tabId ? remaining[remaining.length - 1]?.id ?? "reader" : current));
  };

  const requestCloseComposeTab = (tabId: string) => {
    const tab = composeTabs.find((t) => t.id === tabId);
    if (!tab) return;
    if (!isDraftDirty(tab)) {
      forceCloseComposeTab(tabId);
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
      notify({ intent: "success", title: "Entwurf gespeichert" });
    } catch (e) {
      notify({ intent: "error", title: "Entwurf konnte nicht gespeichert werden", body: errorText(e) });
    } finally {
      setSavingDraftOnClose(false);
    }
  };

  const handleComposeDone = (tabId: string) => {
    forceCloseComposeTab(tabId);
    setRefreshTick((t) => t + 1);
  };

  // Global desktop keyboard shortcuts (disable browser Find / Print / Close-Window)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      if (ctrl && key === "f") {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }

      if (ctrl && key === "p") {
        e.preventDefault();
        return;
      }

      if (e.key === "F5" || (ctrl && key === "r")) {
        e.preventDefault();
        if (!syncing && accounts.length > 0) triggerSync();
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
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [section, activeRightTabId, composeTabs, syncing, accounts, activeAccount]);

  // "Konto hinzufügen" in the account switcher opens the dialog in Einstellungen → Konten.
  const [addAccountRequest, setAddAccountRequest] = useState(0);
  const handleAddAccountFromSwitcher = () => {
    setSection("settings");
    setAddAccountRequest((n) => n + 1);
  };


  return (
    <FluentProvider theme={resolvedTheme === "light" ? webLightTheme : webDarkTheme}>
      <div
        className="app-shell"
        onContextMenu={(e) => {
          const target = e.target as HTMLElement | null;
          if (target?.closest("input, textarea, [contenteditable='true']")) return;
          e.preventDefault();
        }}
      >
        {/* Top Outlook/Gmail Hybrid Header */}
        <header className="top-bar">
          <div style={{ display: "flex", alignItems: "center", gap: 10, width: 220 }}>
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
                  aria-label="Suche löschen"
                  title="Suche löschen (Esc)"
                  onClick={() => {
                    setSearchQuery("");
                    searchInputRef.current?.focus();
                  }}
                />
              ) : undefined
            }
            aria-label="In E-Mails suchen"
            placeholder="In E-Mails suchen (Strg+F · Enter für Gmail-Suche)..."
            value={searchQuery}
            onChange={(_, d) => setSearchQuery(d.value)}
            onKeyDown={handleRemoteSearch}
            style={{ width: 460, maxWidth: "48vw", borderRadius: 20 }}
          />

          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <Tooltip content="Synchronisieren (F5)" relationship="label">
              <Button
                appearance="subtle"
                icon={syncing ? <Spinner size="tiny" /> : <ArrowSync20Regular />}
                onClick={triggerSync}
                disabled={syncing}
              />
            </Tooltip>

            <AccountSwitcher
              accounts={accounts}
              activeAccount={activeAccount}
              onSelectAccount={(acc) => setActiveAccount(acc)}
              onAddAccount={handleAddAccountFromSwitcher}
              onOpenSettings={() => setSection("settings")}
            />
          </div>
        </header>

        {update && !updateDismissed && (
          <MessageBar intent="info" layout="singleline" style={{ borderRadius: 0, flexShrink: 0 }}>
            <MessageBarBody>
              <MessageBarTitle>XCMail {update.version} ist verfügbar</MessageBarTitle>
              {updateProgress === undefined
                ? `Du nutzt ${update.currentVersion}. Das Update wird heruntergeladen, geprüft und installiert; XCMail startet danach neu.`
                : updateProgress === null
                  ? "Update wird heruntergeladen…"
                  : `Update wird heruntergeladen… ${updateProgress} %`}
            </MessageBarBody>
            <MessageBarActions
              containerAction={
                <Button
                  appearance="transparent"
                  size="small"
                  icon={<Dismiss16Regular />}
                  aria-label="Später"
                  disabled={updateProgress !== undefined}
                  onClick={() => setUpdateDismissed(true)}
                />
              }
            >
              <Button size="small" appearance="primary" onClick={startUpdate} disabled={updateProgress !== undefined}>
                Jetzt aktualisieren
              </Button>
            </MessageBarActions>
          </MessageBar>
        )}

        {(offline || syncProblem) && (
          <MessageBar intent={offline ? "warning" : "error"} layout="singleline" style={{ borderRadius: 0, flexShrink: 0 }}>
            <MessageBarBody>
              <MessageBarTitle>{offline ? "Offline" : "Synchronisierung fehlgeschlagen"}</MessageBarTitle>
              {offline
                ? "Keine Internetverbindung. Gespeicherte E-Mails bleiben lesbar; Änderungen sind erst wieder online möglich."
                : syncProblem}
            </MessageBarBody>
            {!offline && (
              <MessageBarActions
                containerAction={
                  <Button
                    appearance="transparent"
                    size="small"
                    icon={<Dismiss16Regular />}
                    aria-label="Hinweis schließen"
                    onClick={() => setSyncProblem(null)}
                  />
                }
              >
                <Button size="small" onClick={triggerSync} disabled={syncing}>
                  Erneut versuchen
                </Button>
              </MessageBarActions>
            )}
          </MessageBar>
        )}

        {/* Body: Compact Left Rail + Active View */}
        <div className="workspace">
          <nav className="nav-rail">
            <Tooltip content="E-Mail (erneut klicken: Sidebar ein-/ausblenden)" relationship="label" positioning="after">
              <button
                className={`nav-rail-btn ${section === "mail" ? "active" : ""}`}
                onClick={() => {
                  if (section === "mail") setMailSidebarOpen((v) => !v);
                  else setSection("mail");
                }}
              >
                <Mail24Regular />
              </button>
            </Tooltip>
            <Tooltip content="Kalender (erneut klicken: Sidebar ein-/ausblenden)" relationship="label" positioning="after">
              <button
                className={`nav-rail-btn ${section === "calendar" ? "active" : ""}`}
                onClick={() => {
                  if (section === "calendar") setCalendarSidebarOpen((v) => !v);
                  else setSection("calendar");
                }}
              >
                <CalendarLtr24Regular />
              </button>
            </Tooltip>
            <Tooltip content="Kontakte" relationship="label" positioning="after">
              <button
                className={`nav-rail-btn ${section === "contacts" ? "active" : ""}`}
                onClick={() => setSection("contacts")}
              >
                <People24Regular />
              </button>
            </Tooltip>

            <div style={{ marginTop: "auto" }}>
              <Tooltip content="Konten &amp; Einstellungen" relationship="label" positioning="after">
                <button
                  className={`nav-rail-btn ${section === "settings" ? "active" : ""}`}
                  onClick={() => setSection("settings")}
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
            />
          </div>

          {visitedSections.has("calendar") && (
            <div style={{ display: section === "calendar" ? "contents" : "none" }}>
              <CalendarView
                accounts={googleAccounts}
                activeAccount={googleActiveAccount}
                sidebarOpen={calendarSidebarOpen}
                onToggleSidebar={() => setCalendarSidebarOpen((v) => !v)}
                refreshTick={refreshTick}
                prefillMail={prefillMail}
                onConsumePrefill={() => setPrefillMail(null)}
              />
            </div>
          )}

          {section === "contacts" && (
            <ContactsView
              activeAccount={googleActiveAccount}
              refreshTick={refreshTick}
              onMailToContact={(email) => openComposeTab({ to: email })}
            />
          )}

          {section === "settings" && (
            <SettingsView
              accounts={accounts}
              settings={settings}
              addAccountRequest={addAccountRequest}
              onSettingsChanged={setSettings}
              onAccountsChanged={() => {
                loadAccounts();
                setRefreshTick((t) => t + 1);
              }}
            />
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
              <DialogTitle>Nachricht nicht gesendet</DialogTitle>
              <DialogContent>
                <Text>
                  Diese Nachricht wurde noch nicht gesendet oder gespeichert. Möchtest du sie als Entwurf in Gmail speichern oder verwerfen?
                </Text>
              </DialogContent>
              <DialogActions>
                <Button
                  appearance="subtle"
                  disabled={savingDraftOnClose}
                  onClick={() => setPendingCloseTabId(null)}
                >
                  Abbrechen
                </Button>
                <Button
                  appearance="secondary"
                  icon={<Delete20Regular />}
                  disabled={savingDraftOnClose}
                  onClick={() => {
                    if (pendingCloseTabId) forceCloseComposeTab(pendingCloseTabId);
                    setPendingCloseTabId(null);
                  }}
                >
                  Verwerfen
                </Button>
                <Button
                  appearance="primary"
                  icon={<Save20Regular />}
                  disabled={savingDraftOnClose}
                  onClick={handleSaveDraftAndClose}
                >
                  {savingDraftOnClose ? "Speichere..." : "Als Entwurf speichern"}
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
