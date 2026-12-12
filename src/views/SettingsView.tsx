import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Avatar,
  Badge,
  Button,
  MessageBar,
  MessageBarBody,
  Radio,
  RadioGroup,
  Select,
  Switch,
  Tab,
  TabList,
  Text,
  Textarea,
  Tooltip,
} from "@fluentui/react-components";
import {
  Alert20Regular,
  Compose20Regular,
  FolderOpen20Regular,
  PaintBrush20Regular,
  PersonAccounts20Regular,
  PersonAdd20Regular,
  Settings20Regular,
  ShieldLock20Regular,
  SignOut20Regular,
} from "@fluentui/react-icons";
import { getVersion } from "@tauri-apps/api/app";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { isPermissionGranted, requestPermission, sendNotification } from "@tauri-apps/plugin-notification";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Account, api, AppSettings, ConfigStatus, IdleStatus } from "../api/tauri";
import { setSenderLogosEnabled, useSenderLogosEnabled } from "../components/SenderAvatar";
import { errorText, useNotify } from "../components/Notifications";
import { getComposeSurfacePref, setComposeSurfacePref, type ComposeSurfacePref } from "../components/ComposePane";
import { getAutostartEnabled, setAutostartEnabled } from "../autostart";
import { AddAccountDialog } from "../components/AddAccountDialog";
import { setLanguagePref } from "../i18n";
import { settingsText } from "../i18n/messages/settings";
import { checkForUpdate, installUpdate, type Update } from "../updater";
import {
  type ComposeFormatPref,
  deleteSignature,
  getSignature,
  type MailCanvasMode,
  type MarkReadMode,
  setPref,
  setSignature,
  usePref,
} from "../prefs";

interface Props {
  accounts: Account[];
  settings: AppSettings;
  initialSection?: "accounts" | "general";
  /** Incremented to open "Konto hinzufügen" (e.g. from the account switcher). */
  addAccountRequest?: number;
  onConsumeAddAccountRequest?: () => void;
  onSettingsChanged: (next: AppSettings) => void;
  onAccountsChanged: () => void;
  onAccountDisconnected?: (accountId: string) => void;
}

type SectionId = "accounts" | "general" | "appearance" | "compose" | "notifications" | "privacy";

type SettingsText = ReturnType<typeof settingsText.get>;

const SECTIONS: {
  id: SectionId;
  label: (t: SettingsText) => string;
  icon: ReactNode;
  description: (t: SettingsText) => string;
}[] = [
  { id: "accounts", label: (t) => t.accounts, icon: <PersonAccounts20Regular />, description: (t) => t.accountsDesc },
  { id: "general", label: (t) => t.general, icon: <Settings20Regular />, description: (t) => t.generalDesc },
  { id: "appearance", label: (t) => t.appearance, icon: <PaintBrush20Regular />, description: (t) => t.appearanceDesc },
  { id: "compose", label: (t) => t.compose, icon: <Compose20Regular />, description: (t) => t.composeDesc },
  { id: "notifications", label: (t) => t.notifications, icon: <Alert20Regular />, description: (t) => t.notificationsDesc },
  { id: "privacy", label: (t) => t.privacy, icon: <ShieldLock20Regular />, description: (t) => t.privacyDesc },
];

const SYNC_PRESETS: { seconds: number; label: (t: SettingsText) => string }[] = [
  { seconds: 15, label: (t) => t.everySeconds(15) },
  { seconds: 30, label: (t) => t.everySeconds(30) },
  { seconds: 60, label: (t) => t.everyMinute },
  { seconds: 120, label: (t) => t.everyMinutes(2) },
  { seconds: 300, label: (t) => t.everyMinutes(5) },
  { seconds: 600, label: (t) => t.everyMinutes(10) },
];

type StatusKind = "info" | "error";

/** One setting: label and explanation on the left, the control on the right. */
function SettingRow({
  label,
  description,
  children,
  stacked,
}: {
  label: string;
  description?: ReactNode;
  children?: ReactNode;
  /** Control below the text instead of beside it (wide controls like text areas). */
  stacked?: boolean;
}) {
  return (
    <div className={`xc-setting-row ${stacked ? "stacked" : ""}`}>
      <div className="xc-setting-text">
        <Text weight="semibold" block>
          {label}
        </Text>
        {description && (
          <Text size={200} className="xc-setting-desc" block>
            {description}
          </Text>
        )}
      </div>
      {children && <div className="xc-setting-control">{children}</div>}
    </div>
  );
}

function SettingGroup({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <section className="xc-setting-group">
      {title && (
        <Text size={300} weight="semibold" className="xc-setting-group-title" block>
          {title}
        </Text>
      )}
      <div className="xc-setting-tiles">{children}</div>
    </section>
  );
}

export function SettingsView({
  accounts,
  settings,
  initialSection,
  addAccountRequest = 0,
  onConsumeAddAccountRequest,
  onSettingsChanged,
  onAccountsChanged,
  onAccountDisconnected,
}: Props) {
  const [section, setSection] = useState<SectionId>(
    accounts.length === 0 || addAccountRequest > 0 ? "accounts" : initialSection ?? "general"
  );
  useEffect(() => {
    if (addAccountRequest > 0) setSection("accounts");
  }, [addAccountRequest]);
  useEffect(() => {
    if (initialSection) setSection(initialSection);
  }, [initialSection]);
  const notify = useNotify();
  const t = settingsText.use();
  const [settingsError, setSettingsError] = useState("");

  const updateSettings = async (patch: Partial<AppSettings>) => {
    const prev = settings;
    const next = { ...settings, ...patch };
    onSettingsChanged(next);
    try {
      await api.saveSettings(next);
      setSettingsError("");
    } catch (e) {
      onSettingsChanged(prev);
      if (patch.language) setLanguagePref(prev.language);
      setSettingsError(settingsText.get().saveFailed(String(e)));
    }
  };

  const current = SECTIONS.find((s) => s.id === section)!;

  return (
    <div className="xc-settings">
      <nav className="xc-settings-nav" aria-label={t.navAria}>
        <Text size={500} weight="semibold" className="xc-settings-title" block>
          {t.title}
        </Text>
        <TabList
          vertical
          size="large"
          selectedValue={section}
          onTabSelect={(_, d) => setSection(d.value as SectionId)}
        >
          {SECTIONS.map((s) => (
            <Tab key={s.id} value={s.id} icon={<span>{s.icon}</span>}>
              {s.label(t)}
            </Tab>
          ))}
        </TabList>
      </nav>

      <div className="xc-settings-content">
        <div className="xc-settings-inner">
          <header style={{ marginBottom: 16 }}>
            <Text size={600} weight="semibold" block>
              {current.label(t)}
            </Text>
            <Text size={300} className="xc-setting-desc" block>
              {current.description(t)}
            </Text>
          </header>

          {settingsError && (
            <MessageBar intent="error" style={{ marginBottom: 12 }}>
              <MessageBarBody>{settingsError}</MessageBarBody>
            </MessageBar>
          )}

          {section === "accounts" && (
            <AccountsSection
              accounts={accounts}
              addAccountRequest={addAccountRequest}
              onConsumeAddAccountRequest={onConsumeAddAccountRequest}
              onAccountsChanged={onAccountsChanged}
              onAccountDisconnected={onAccountDisconnected}
            />
          )}
          {section === "general" && <GeneralSection settings={settings} updateSettings={updateSettings} notify={notify} />}
          {section === "appearance" && <AppearanceSection settings={settings} updateSettings={updateSettings} />}
          {section === "compose" && <ComposeSection accounts={accounts} />}
          {section === "notifications" && (
            <NotificationsSection settings={settings} updateSettings={updateSettings} notify={notify} />
          )}
          {section === "privacy" && <PrivacySection settings={settings} updateSettings={updateSettings} notify={notify} />}
        </div>
      </div>
    </div>
  );
}

type UpdateSettings = (patch: Partial<AppSettings>) => Promise<void>;
type Notify = ReturnType<typeof useNotify>;

// ---------------------------------------------------------------------------------------
// Konten

function AccountsSection({
  accounts,
  addAccountRequest,
  onConsumeAddAccountRequest,
  onAccountsChanged,
  onAccountDisconnected,
}: {
  accounts: Account[];
  addAccountRequest: number;
  onConsumeAddAccountRequest?: () => void;
  onAccountsChanged: () => void;
  onAccountDisconnected?: (accountId: string) => void;
}) {
  const t = settingsText.use();
  const [addOpen, setAddOpen] = useState(addAccountRequest > 0);
  const [editAccount, setEditAccount] = useState<Account | null>(null);
  useEffect(() => {
    if (addAccountRequest > 0) {
      setEditAccount(null);
      setAddOpen(true);
      onConsumeAddAccountRequest?.();
    }
  }, [addAccountRequest]);
  const [config, setConfig] = useState<ConfigStatus | null>(null);
  const [configError, setConfigError] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [statusKind, setStatusKind] = useState<StatusKind>("info");

  const showInfo = (text: string) => {
    setStatusKind("info");
    setStatus(text);
  };
  const showError = (text: string) => {
    setStatusKind("error");
    setStatus(text);
  };

  const loadConfig = async () => {
    try {
      setConfig(await api.getConfigStatus());
      setConfigError("");
    } catch (e) {
      setConfigError(t.configReadFailed(String(e)));
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const importJson = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: t.pickJsonTitle,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      await api.importClientConfig(selected);
      await loadConfig();
      showInfo(t.jsonImported);
    } catch (e) {
      setConfigError(t.jsonImportFailed(String(e)));
    }
  };

  // Instant delivery (IMAP IDLE) per account; refreshed while this page is open.
  const [idle, setIdle] = useState<Record<string, IdleStatus>>({});
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .getIdleStatus()
        .then((list) => alive && setIdle(Object.fromEntries(list.map((s) => [s.accountId, s]))))
        .catch(() => {});
    load();
    const timer = window.setInterval(load, 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  /** `email`: reconnect that account (preselected in Google's sign-in). */
  const switchToEmbeddedClient = async () => {
    const confirmed = await ask(t.useEmbeddedConfirm, {
      title: t.useEmbeddedTitle,
      kind: "warning",
      okLabel: t.switchLabel,
      cancelLabel: t.cancel,
    });
    if (!confirmed) return;
    try {
      await api.removeImportedClientConfig();
      await loadConfig();
      showInfo(t.embeddedActive);
    } catch (e) {
      setConfigError(t.switchFailed(String(e)));
    }
  };

  const connectGoogle = async (email?: string) => {
    setConnecting(true);
    showInfo(t.openingBrowser);
    let connectedEmail: string | null = null;
    try {
      const acc = await api.connectGoogleAccount(email);
      connectedEmail = acc.email;
      showInfo(t.connectedSyncingData(acc.email));
      onAccountsChanged();
      const results = await api.syncAllAccounts();
      onAccountsChanged();
      const failed = results.find((r) => r.accountId === acc.id && r.error);
      if (failed?.error) showError(t.connectedSyncFailed(acc.email, failed.error));
      else showInfo(t.syncDone(acc.email));
    } catch (e) {
      showError(
        connectedEmail ? t.connectedSyncFailed(connectedEmail, String(e)) : t.googleConnectFailed(String(e))
      );
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = async (accountId: string, email: string) => {
    const confirmed = await ask(t.disconnectConfirm(email), {
      title: t.disconnectTitle,
      kind: "warning",
      okLabel: t.disconnect,
      cancelLabel: t.cancel,
    });
    if (!confirmed) return;
    setDisconnectingId(accountId);
    try {
      await api.disconnectGoogleAccount(accountId);
      deleteSignature(accountId);
      onAccountDisconnected?.(accountId);
      showInfo(t.disconnected(email));
      onAccountsChanged();
    } catch (e) {
      showError(t.disconnectFailed(email, String(e)));
    } finally {
      setDisconnectingId(null);
    }
  };

  const imapAdded = async (acc: Account) => {
    showInfo(t.connectedSyncing(acc.email));
    onAccountsChanged();
    try {
      const results = await api.syncAllAccounts();
      onAccountsChanged();
      const failed = results.find((r) => r.accountId === acc.id && r.error);
      if (failed?.error) showError(t.connectedSyncFailed(acc.email, failed.error));
      else showInfo(t.accountReady(acc.email));
    } catch (e) {
      showError(t.connectedSyncFailed(acc.email, String(e)));
    }
  };

  return (
    <>
      <AddAccountDialog
        open={addOpen}
        editAccount={editAccount}
        onClose={() => {
          setAddOpen(false);
          setEditAccount(null);
        }}
        onAdded={imapAdded}
        onConnectGoogle={() => connectGoogle()}
      />
      <SettingGroup title={t.connectedAccounts}>
        {accounts.length === 0 && <SettingRow label={t.noAccount} description={t.noAccountDesc} />}
        {accounts.map((acc) => (
          <div key={acc.id} className="xc-setting-row">
            <Avatar
              name={acc.displayName}
              image={acc.avatarUrl ? { src: acc.avatarUrl, referrerPolicy: "no-referrer" } : undefined}
              size={36}
              color="colorful"
            />
            <div className="xc-setting-text">
              <Text weight="semibold" block>
                {acc.displayName}
              </Text>
              <Text size={200} className="xc-setting-desc" block>
                {acc.email}
                {acc.kind === "imap" ? t.kindImap : t.kindGoogle}
              </Text>
            </div>
            <div className="xc-setting-control">
              <IdleBadge status={idle[acc.id]} imap={acc.kind === "imap"} />
              {acc.kind === "imap" ? (
                <Button
                  appearance={idle[acc.id]?.state === "needsScope" ? "primary" : "secondary"}
                  onClick={() => {
                    setEditAccount(acc);
                    setAddOpen(true);
                  }}
                >
                  {idle[acc.id]?.state === "needsScope" ? t.updatePassword : t.edit}
                </Button>
              ) : (
                (idle[acc.id]?.state === "needsScope" || idle[acc.id]?.state === "error") && (
                  <Button
                    appearance={idle[acc.id]?.state === "needsScope" ? "primary" : "secondary"}
                    disabled={connecting}
                    onClick={() => connectGoogle(acc.email)}
                  >
                    {t.reconnect}
                  </Button>
                )
              )}
              <Button
                appearance="subtle"
                icon={<SignOut20Regular />}
                disabled={disconnectingId === acc.id}
                onClick={() => disconnect(acc.id, acc.email)}
              >
                {disconnectingId === acc.id ? t.disconnecting : t.disconnect}
              </Button>
            </div>
          </div>
        ))}
        <SettingRow label={t.anotherAccount} description={t.anotherAccountDesc}>
          <Button
            appearance="primary"
            icon={<PersonAdd20Regular />}
            disabled={connecting}
            onClick={() => {
              setEditAccount(null);
              setAddOpen(true);
            }}
          >
            {connecting ? t.connecting : t.addAccount}
          </Button>
        </SettingRow>
      </SettingGroup>

      {accounts.some((a) => a.kind !== "imap" && idle[a.id]?.state === "needsScope") && (
        <MessageBar intent="info" style={{ marginBottom: 16 }}>
          <MessageBarBody>{t.needsScopeInfo}</MessageBarBody>
        </MessageBar>
      )}

      {status &&
        (statusKind === "error" ? (
          <MessageBar intent="error" style={{ marginBottom: 16 }}>
            <MessageBarBody>{status}</MessageBarBody>
          </MessageBar>
        ) : (
          <Text size={200} className="xc-setting-desc" style={{ marginBottom: 16 }} block role="status">
            {status}
          </Text>
        ))}

      <SettingGroup title={t.googleAccess}>
        {config?.clientSource === "imported" ? (
          <SettingRow
            label={t.ownClient}
            description={
              <>
                {t.ownClientDesc}
                <br />
                <span style={{ wordBreak: "break-all" }}>{t.clientPath(config.clientConfigPath)}</span>
              </>
            }
          >
            <Badge appearance="tint" color="informative">
              {t.ownClientBadge}
            </Badge>
            <Button icon={<FolderOpen20Regular />} onClick={importJson}>
              {t.replace}
            </Button>
            {config.hasEmbeddedClient && (
              <Button appearance="subtle" onClick={switchToEmbeddedClient}>
                {t.useEmbedded}
              </Button>
            )}
          </SettingRow>
        ) : config?.clientSource === "embedded" ? (
          <SettingRow label={t.embeddedClient} description={t.embeddedClientDesc}>
            <Badge appearance="tint" color="success">
              {t.embeddedBadge}
            </Badge>
            <Button appearance="subtle" icon={<FolderOpen20Regular />} onClick={importJson}>
              {t.importOwn}
            </Button>
          </SettingRow>
        ) : (
          <SettingRow label={t.desktopClient} description={t.desktopClientDesc}>
            {config && (
              <Badge appearance="tint" color="danger">
                {t.missingBadge}
              </Badge>
            )}
            <Button icon={<FolderOpen20Regular />} onClick={importJson}>
              {t.importLabel}
            </Button>
          </SettingRow>
        )}
      </SettingGroup>
      {configError && (
        <MessageBar intent="error">
          <MessageBarBody>{configError}</MessageBarBody>
        </MessageBar>
      )}
    </>
  );
}

function IdleBadge({ status, imap }: { status?: IdleStatus; imap?: boolean }) {
  const t = settingsText.use();
  if (!status) return null;
  if (imap && status.state === "needsScope") {
    return (
      <Tooltip content={status.message ?? t.loginRejected} relationship="description">
        <Badge appearance="tint" color="danger">
          {t.loginFailed}
        </Badge>
      </Tooltip>
    );
  }
  const { label, color, tip } = {
    live: { label: t.idleLive, color: "success" as const, tip: t.idleLiveTip },
    connecting: { label: t.idleConnecting, color: "informative" as const, tip: t.idleConnectingTip },
    needsScope: {
      label: t.idlePolling,
      color: "warning" as const,
      tip: t.idleNeedsScopeTip,
    },
    error: {
      label: t.idlePolling,
      color: "warning" as const,
      tip: t.idleErrorTip(status.message ?? undefined),
    },
  }[status.state];
  return (
    <Tooltip content={tip} relationship="description">
      <Badge appearance="tint" color={color}>
        {label}
      </Badge>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------------------
// Allgemein

function GeneralSection({
  settings,
  updateSettings,
  notify,
}: {
  settings: AppSettings;
  updateSettings: UpdateSettings;
  notify: Notify;
}) {
  const t = settingsText.use();
  // null until the real state is read from Windows (the Run registry entry).
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartBusy, setAutostartBusy] = useState(false);
  useEffect(() => {
    getAutostartEnabled()
      .then(setAutostart)
      .catch(() => setAutostart(false));
  }, []);

  const toggleAutostart = async (on: boolean) => {
    setAutostartBusy(true);
    try {
      await setAutostartEnabled(on);
      setAutostart(await getAutostartEnabled());
    } catch (e) {
      notify({ intent: "error", title: t.autostartFailed, body: errorText(e) });
    } finally {
      setAutostartBusy(false);
    }
  };

  const autoUpdateCheck = usePref("autoUpdateCheck");
  const [version, setVersion] = useState("");
  useEffect(() => {
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);
  // undefined: not checked yet; null: up to date.
  const [found, setFound] = useState<Update | null | undefined>(undefined);
  const [checking, setChecking] = useState(false);
  const [installing, setInstalling] = useState<number | null | undefined>(undefined);
  const [installingStage, setInstallingStage] = useState(false);

  const checkNow = async () => {
    setChecking(true);
    try {
      const next = await checkForUpdate();
      setFound((prev) => {
        if (prev && prev !== next) prev.close().catch(() => {});
        return next;
      });
    } catch (e) {
      notify({ intent: "error", title: t.updateCheckFailed, body: errorText(e) });
    } finally {
      setChecking(false);
    }
  };

  const installNow = async () => {
    if (!found) return;
    setInstalling(null);
    setInstallingStage(false);
    try {
      await installUpdate(found, setInstalling, () => setInstallingStage(true));
    } catch (e) {
      setInstalling(undefined);
      setInstallingStage(false);
      notify({ intent: "error", title: t.updateFailed, body: errorText(e) });
    }
  };

  const updateDescription =
    installing !== undefined
      ? installingStage
        ? t.installing
        : installing === null
          ? t.downloading
          : t.downloadingPercent(installing)
      : found
        ? t.updateAvailable(found.version)
        : found === null
          ? t.upToDate
          : t.updateSource;

  const interval = settings.syncIntervalSeconds;
  const isPreset = SYNC_PRESETS.some((p) => p.seconds === interval);

  return (
    <>
      <SettingGroup title={t.startBackground}>
        <SettingRow label={t.startWithWindows} description={t.startWithWindowsDesc}>
          <Switch
            aria-label={t.startWithWindows}
            checked={autostart ?? false}
            disabled={autostart === null || autostartBusy}
            onChange={(_, d) => toggleAutostart(d.checked)}
          />
        </SettingRow>
        <SettingRow label={t.closeToTray} description={t.closeToTrayDesc}>
          <Switch
            aria-label={t.closeToTray}
            checked={settings.minimizeToTray}
            onChange={(_, d) => updateSettings({ minimizeToTray: d.checked })}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t.sync}>
        <SettingRow label={t.syncRegularly} description={t.syncRegularlyDesc}>
          <Select
            aria-label={t.syncIntervalAria}
            value={String(interval)}
            onChange={(_, d) => updateSettings({ syncIntervalSeconds: Number(d.value) })}
          >
            {!isPreset && <option value={String(interval)}>{t.everySeconds(interval)}</option>}
            {SYNC_PRESETS.map((p) => (
              <option key={p.seconds} value={String(p.seconds)}>
                {p.label(t)}
              </option>
            ))}
          </Select>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t.updates}>
        <SettingRow label={version ? `XCMail ${version}` : "XCMail"} description={updateDescription}>
          {found ? (
            <Button appearance="primary" disabled={installing !== undefined} onClick={installNow}>
              {t.updateNow}
            </Button>
          ) : (
            <Button disabled={checking} onClick={checkNow}>
              {checking ? t.checking : t.checkForUpdates}
            </Button>
          )}
        </SettingRow>
        <SettingRow label={t.autoUpdate} description={t.autoUpdateDesc}>
          <Switch
            aria-label={t.autoUpdate}
            checked={autoUpdateCheck}
            onChange={(_, d) => setPref("autoUpdateCheck", d.checked)}
          />
        </SettingRow>
      </SettingGroup>
    </>
  );
}

// ---------------------------------------------------------------------------------------
// Darstellung & Lesen

function AppearanceSection({ settings, updateSettings }: { settings: AppSettings; updateSettings: UpdateSettings }) {
  const t = settingsText.use();
  const mailCanvas = usePref("mailCanvas");
  const markRead = usePref("markRead");

  return (
    <>
      <SettingGroup title={t.appGroup}>
        <SettingRow label={t.language} description={t.languageDesc}>
          <Select
            aria-label={t.language}
            value={settings.language}
            onChange={(_, d) => {
              const language = d.value as AppSettings["language"];
              setLanguagePref(language);
              updateSettings({ language });
            }}
          >
            <option value="system">{t.system}</option>
            {/* Language names stay in their own language. */}
            <option value="de">Deutsch</option>
            <option value="en">English</option>
          </Select>
        </SettingRow>
        <SettingRow label={t.theme} description={t.themeDesc}>
          <RadioGroup
            layout="horizontal"
            value={settings.theme}
            onChange={(_, d) => updateSettings({ theme: d.value as AppSettings["theme"] })}
          >
            <Radio value="light" label={t.light} />
            <Radio value="dark" label={t.dark} />
            <Radio value="system" label={t.system} />
          </RadioGroup>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t.readingGroup}>
        <SettingRow label={t.mailView} description={t.mailViewDesc}>
          <Select
            aria-label={t.mailView}
            value={mailCanvas}
            onChange={(_, d) => setPref("mailCanvas", d.value as MailCanvasMode)}
          >
            <option value="auto">{t.canvasAuto}</option>
            <option value="original">{t.canvasOriginal}</option>
          </Select>
        </SettingRow>
        <SettingRow label={t.markRead} description={t.markReadDesc}>
          <Select
            aria-label={t.markRead}
            value={markRead}
            onChange={(_, d) => setPref("markRead", d.value as MarkReadMode)}
          >
            <option value="immediate">{t.markImmediate}</option>
            <option value="delay">{t.markDelay}</option>
            <option value="manual">{t.markManual}</option>
          </Select>
        </SettingRow>
      </SettingGroup>
    </>
  );
}

// ---------------------------------------------------------------------------------------
// Verfassen

function ComposeSection({ accounts }: { accounts: Account[] }) {
  const t = settingsText.use();
  const composeFormat = usePref("composeFormat");
  usePref("signatures"); // re-render when a signature is saved
  const [surface, setSurface] = useState<ComposeSurfacePref>(getComposeSurfacePref);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const saveTimersRef = useRef<Record<string, number>>({});

  // Flush any pending debounced signature edits on unmount (e.g. Ctrl+N or switching tabs).
  useEffect(() => {
    return () => {
      for (const timer of Object.values(saveTimersRef.current)) window.clearTimeout(timer);
      saveTimersRef.current = {};
      for (const [accId, val] of Object.entries(draftsRef.current)) {
        if (val !== getSignature(accId)) setSignature(accId, val);
      }
    };
  }, []);

  const updateSignatureDraft = (accountId: string, value: string) => {
    setDrafts((prev) => ({ ...prev, [accountId]: value }));
    const existing = saveTimersRef.current[accountId];
    if (existing !== undefined) window.clearTimeout(existing);
    saveTimersRef.current[accountId] = window.setTimeout(() => {
      delete saveTimersRef.current[accountId];
      if (value !== getSignature(accountId)) setSignature(accountId, value);
    }, 400);
  };

  const flushSignatureDraft = (accountId: string, value: string) => {
    const existing = saveTimersRef.current[accountId];
    if (existing !== undefined) {
      window.clearTimeout(existing);
      delete saveTimersRef.current[accountId];
    }
    if (value !== getSignature(accountId)) setSignature(accountId, value);
  };

  return (
    <>
      <SettingGroup title={t.newMessages}>
        <SettingRow label={t.format} description={t.formatDesc}>
          <Select
            aria-label={t.formatAria}
            value={composeFormat}
            onChange={(_, d) => setPref("composeFormat", d.value as ComposeFormatPref)}
          >
            <option value="last">{t.formatLast}</option>
            <option value="rich">{t.formatRich}</option>
            <option value="markdown">Markdown</option>
            <option value="html">HTML</option>
          </Select>
        </SettingRow>
        <SettingRow label={t.surface} description={t.surfaceDesc}>
          <Select
            aria-label={t.surface}
            value={surface}
            onChange={(_, d) => {
              const next = d.value as ComposeSurfacePref;
              setSurface(next);
              setComposeSurfacePref(next);
            }}
          >
            <option value="auto">{t.surfaceAuto}</option>
            <option value="light">{t.light}</option>
            <option value="dark">{t.dark}</option>
          </Select>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t.signatures}>
        {accounts.length === 0 && <SettingRow label={t.noAccountConnected} description={t.signaturesPerAccount} />}
        {accounts.map((acc) => {
          const saved = getSignature(acc.id);
          const value = drafts[acc.id] ?? saved;
          return (
            <SettingRow
              key={acc.id}
              stacked
              label={acc.email}
              description={t.signatureDesc}
            >
              <Textarea
                aria-label={t.signatureAria(acc.email)}
                resize="vertical"
                rows={3}
                placeholder={t.signaturePlaceholder}
                value={value}
                onChange={(_, d) => updateSignatureDraft(acc.id, d.value)}
                onBlur={() => flushSignatureDraft(acc.id, value)}
                style={{ width: "100%" }}
              />
            </SettingRow>
          );
        })}
      </SettingGroup>
    </>
  );
}

// ---------------------------------------------------------------------------------------
// Benachrichtigungen

function NotificationsSection({
  settings,
  updateSettings,
  notify,
}: {
  settings: AppSettings;
  updateSettings: UpdateSettings;
  notify: Notify;
}) {
  const t = settingsText.use();
  const test = async () => {
    try {
      let granted = await isPermissionGranted();
      if (!granted) {
        granted = (await requestPermission()) === "granted";
      }
      if (!granted) {
        notify({ intent: "error", title: t.notifyFailed, body: t.tryItDesc });
        return;
      }
      sendNotification(
        settings.notificationPreview ? { title: "XCMail", body: t.testBody } : { title: "XCMail", body: t.testBodyShort }
      );
    } catch (e) {
      notify({ intent: "error", title: t.notifyFailed, body: errorText(e) });
    }
  };

  return (
    <SettingGroup title={t.newEmails}>
      <SettingRow label={t.desktopNotifications} description={t.desktopNotificationsDesc}>
        <Switch
          aria-label={t.desktopNotifications}
          checked={settings.notificationsEnabled}
          onChange={(_, d) => updateSettings({ notificationsEnabled: d.checked })}
        />
      </SettingRow>
      <SettingRow label={t.showPreview} description={t.showPreviewDesc}>
        <Switch
          aria-label={t.showPreview}
          checked={settings.notificationPreview}
          disabled={!settings.notificationsEnabled}
          onChange={(_, d) => updateSettings({ notificationPreview: d.checked })}
        />
      </SettingRow>
      <SettingRow label={t.tryIt} description={t.tryItDesc}>
        <Button onClick={test} disabled={!settings.notificationsEnabled}>
          {t.testNotification}
        </Button>
      </SettingRow>
    </SettingGroup>
  );
}

// ---------------------------------------------------------------------------------------
// Datenschutz & Daten

function PrivacySection({
  settings,
  updateSettings,
  notify,
}: {
  settings: AppSettings;
  updateSettings: UpdateSettings;
  notify: Notify;
}) {
  const t = settingsText.use();
  const senderLogos = useSenderLogosEnabled();
  const [dataDir, setDataDir] = useState("");
  const [version, setVersion] = useState("");

  useEffect(() => {
    api
      .getConfigStatus()
      .then((c) => setDataDir(c.dataDir))
      .catch(() => {});
    getVersion()
      .then(setVersion)
      .catch(() => {});
  }, []);

  return (
    <>
      <SettingGroup title={t.internetContent}>
        <SettingRow label={t.remoteImages} description={t.remoteImagesDesc}>
          <Switch
            aria-label={t.remoteImages}
            checked={settings.autoLoadRemoteImages}
            onChange={(_, d) => updateSettings({ autoLoadRemoteImages: d.checked })}
          />
        </SettingRow>
        <SettingRow label={t.senderLogos} description={t.senderLogosDesc}>
          <Switch
            aria-label={t.senderLogos}
            checked={senderLogos}
            onChange={(_, d) => setSenderLogosEnabled(d.checked)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title={t.localData}>
        <SettingRow
          label={t.dataFolder}
          description={
            <>
              {t.dataFolderDesc}
              {dataDir && (
                <>
                  <br />
                  <span style={{ wordBreak: "break-all" }}>{dataDir}</span>
                </>
              )}
            </>
          }
        >
          <Button
            icon={<FolderOpen20Regular />}
            disabled={!dataDir}
            onClick={() =>
              revealItemInDir(dataDir).catch((e) =>
                notify({ intent: "error", title: t.openFolderFailed, body: errorText(e) })
              )
            }
          >
            {t.showInExplorer}
          </Button>
        </SettingRow>
        <SettingRow label={t.version} description={t.versionDesc}>
          <Text>{version || "–"}</Text>
        </SettingRow>
      </SettingGroup>
    </>
  );
}
