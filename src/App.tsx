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
  Mail24Regular,
  People24Regular,
  Save20Regular,
  Search20Regular,
  Settings24Regular,
} from "@fluentui/react-icons";
import { listen } from "@tauri-apps/api/event";
import { Account, api, AppSettings, ComposeRequest, MailMessage } from "./api/tauri";
import { AccountSwitcher } from "./components/AccountSwitcher";
import { type ComposeDraftTab } from "./components/ComposePane";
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

function isDraftDirty(tab: ComposeDraftTab): boolean {
  return (
    tab.to.length > 0 ||
    tab.cc.length > 0 ||
    tab.bcc.length > 0 ||
    tab.subject.trim().length > 0 ||
    tab.bodyText.trim().length > 0 ||
    tab.attachments.length > 0
  );
}

export function App() {
  const [settings, setSettings] = useState<AppSettings>({
    theme: "dark",
    minimizeToTray: true,
    syncIntervalSeconds: 30,
    autoLoadRemoteImages: false,
  });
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

  const searchInputRef = useRef<HTMLInputElement>(null);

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
      const list = await loadAccounts();
      if (list.length > 0) {
        triggerSync();
      }
    })();

    // Every sync (background or started here) ends with this event; it is the one place
    // that refreshes accounts and views after a sync.
    const unlistenPromise = listen("sync-completed", () => {
      loadAccounts();
      setRefreshTick((t) => t + 1);
    });

    return () => {
      unlistenPromise.then((fn) => fn());
    };
  }, []);

  const triggerSync = async () => {
    setSyncing(true);
    try {
      // The refresh happens in the "sync-completed" listener.
      await api.syncAllAccounts();
    } finally {
      setSyncing(false);
    }
  };

  const handleRemoteSearch = async (e: React.KeyboardEvent) => {
    if (e.key !== "Enter" || !activeAccount || !searchQuery.trim()) return;
    setSyncing(true);
    try {
      await api.searchGmailRemote(activeAccount.id, searchQuery.trim());
      setRefreshTick((t) => t + 1);
    } finally {
      setSyncing(false);
    }
  };

  const openComposeTab = (template?: Partial<ComposeRequest>) => {
    const accId = template?.accountId ?? activeAccount?.id ?? accounts[0]?.id;
    if (!accId) {
      setSection("settings");
      return;
    }
    const id = `compose-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const newTab: ComposeDraftTab = {
      id,
      accountId: accId,
      to: splitAddresses(template?.to),
      cc: splitAddresses(template?.cc),
      bcc: splitAddresses(template?.bcc),
      subject: template?.subject ?? "",
      bodyText: template?.bodyText ?? "",
      bodyHtml: template?.bodyHtml ?? "",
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
    setComposeTabs((prev) => {
      const next = prev.filter((t) => t.id !== tabId);
      if (activeRightTabId === tabId) {
        setActiveRightTabId(next[next.length - 1]?.id ?? "reader");
      }
      return next;
    });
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
      await api.saveGmailDraft({
        accountId: tab.accountId,
        to: tab.to.join(", "),
        cc: tab.cc.length > 0 ? tab.cc.join(", ") : null,
        bcc: tab.bcc.length > 0 ? tab.bcc.join(", ") : null,
        subject: tab.subject.trim(),
        bodyText: tab.bodyText,
        bodyHtml: tab.bodyHtml,
        attachmentPaths: tab.attachments,
        inReplyTo: tab.inReplyTo ?? null,
        references: tab.references ?? null,
        threadId: tab.threadId ?? null,
      });
      forceCloseComposeTab(tab.id);
      setPendingCloseTabId(null);
      setRefreshTick((t) => t + 1);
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

  const handleAddAccountFromSwitcher = async () => {
    const cfg = await api.getConfigStatus();
    if (!cfg.hasClientConfig) {
      setSection("settings");
      return;
    }
    setSyncing(true);
    try {
      const acc = await api.connectGoogleAccount();
      await loadAccounts();
      setActiveAccount(acc);
      // Accounts and views are refreshed by the "sync-completed" listener.
      await api.syncAllAccounts();
      setSection("mail");
    } finally {
      setSyncing(false);
    }
  };

  return (
    <FluentProvider theme={settings.theme === "light" ? webLightTheme : webDarkTheme}>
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

          {section === "mail" && (
            <MailView
              accounts={accounts}
              activeAccount={activeAccount}
              onSelectAccount={(acc) => setActiveAccount(acc)}
              appTheme={settings.theme}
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
          )}

          {section === "calendar" && (
            <CalendarView
              accounts={accounts}
              activeAccount={activeAccount}
              sidebarOpen={calendarSidebarOpen}
              onToggleSidebar={() => setCalendarSidebarOpen((v) => !v)}
              refreshTick={refreshTick}
              prefillMail={prefillMail}
              onConsumePrefill={() => setPrefillMail(null)}
            />
          )}

          {section === "contacts" && (
            <ContactsView
              activeAccount={activeAccount}
              refreshTick={refreshTick}
              onMailToContact={(email) => openComposeTab({ to: email })}
            />
          )}

          {section === "settings" && (
            <SettingsView
              accounts={accounts}
              settings={settings}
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
      </div>
    </FluentProvider>
  );
}
