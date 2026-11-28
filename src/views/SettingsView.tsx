import { useEffect, useState, type ReactNode } from "react";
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
import { sendNotification } from "@tauri-apps/plugin-notification";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Account, api, AppSettings, ConfigStatus, IdleStatus } from "../api/tauri";
import { setSenderLogosEnabled, useSenderLogosEnabled } from "../components/SenderAvatar";
import { errorText, useNotify } from "../components/Notifications";
import { getComposeSurfacePref, setComposeSurfacePref, type ComposeSurfacePref } from "../components/ComposePane";
import { getAutostartEnabled, setAutostartEnabled } from "../autostart";
import { AddAccountDialog } from "../components/AddAccountDialog";
import { setLanguagePref } from "../i18n";
import { checkForUpdate, installUpdate, type Update } from "../updater";
import {
  type ComposeFormatPref,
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
  /** Incremented to open "Konto hinzufügen" (e.g. from the account switcher). */
  addAccountRequest?: number;
  onSettingsChanged: (next: AppSettings) => void;
  onAccountsChanged: () => void;
}

type SectionId = "accounts" | "general" | "appearance" | "compose" | "notifications" | "privacy";

const SECTIONS: { id: SectionId; label: string; icon: ReactNode; description: string }[] = [
  { id: "accounts", label: "Konten", icon: <PersonAccounts20Regular />, description: "Google-Zugang und verbundene Konten." },
  { id: "general", label: "Allgemein", icon: <Settings20Regular />, description: "Start, Hintergrundbetrieb und Synchronisierung." },
  { id: "appearance", label: "Darstellung & Lesen", icon: <PaintBrush20Regular />, description: "Design der App und wie E-Mails angezeigt werden." },
  { id: "compose", label: "Verfassen", icon: <Compose20Regular />, description: "Standards für neue Nachrichten und Signaturen." },
  { id: "notifications", label: "Benachrichtigungen", icon: <Alert20Regular />, description: "Hinweise bei neuen E-Mails im Posteingang." },
  { id: "privacy", label: "Datenschutz & Daten", icon: <ShieldLock20Regular />, description: "Was XCMail aus dem Internet nachlädt und wo deine Daten liegen." },
];

const SYNC_PRESETS: { seconds: number; label: string }[] = [
  { seconds: 15, label: "Alle 15 Sekunden" },
  { seconds: 30, label: "Alle 30 Sekunden" },
  { seconds: 60, label: "Jede Minute" },
  { seconds: 120, label: "Alle 2 Minuten" },
  { seconds: 300, label: "Alle 5 Minuten" },
  { seconds: 600, label: "Alle 10 Minuten" },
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

export function SettingsView({ accounts, settings, addAccountRequest = 0, onSettingsChanged, onAccountsChanged }: Props) {
  const [section, setSection] = useState<SectionId>(
    accounts.length === 0 || addAccountRequest > 0 ? "accounts" : "general"
  );
  useEffect(() => {
    if (addAccountRequest > 0) setSection("accounts");
  }, [addAccountRequest]);
  const notify = useNotify();
  const [settingsError, setSettingsError] = useState("");

  const updateSettings = async (patch: Partial<AppSettings>) => {
    const next = { ...settings, ...patch };
    onSettingsChanged(next);
    try {
      await api.saveSettings(next);
      setSettingsError("");
    } catch (e) {
      setSettingsError(`Einstellungen konnten nicht gespeichert werden: ${String(e)}`);
    }
  };

  const current = SECTIONS.find((s) => s.id === section)!;

  return (
    <div className="xc-settings">
      <nav className="xc-settings-nav" aria-label="Einstellungsbereiche">
        <Text size={500} weight="semibold" className="xc-settings-title" block>
          Einstellungen
        </Text>
        <TabList
          vertical
          size="large"
          selectedValue={section}
          onTabSelect={(_, d) => setSection(d.value as SectionId)}
        >
          {SECTIONS.map((s) => (
            <Tab key={s.id} value={s.id} icon={<span>{s.icon}</span>}>
              {s.label}
            </Tab>
          ))}
        </TabList>
      </nav>

      <div className="xc-settings-content">
        <div className="xc-settings-inner">
          <header style={{ marginBottom: 16 }}>
            <Text size={600} weight="semibold" block>
              {current.label}
            </Text>
            <Text size={300} className="xc-setting-desc" block>
              {current.description}
            </Text>
          </header>

          {settingsError && (
            <MessageBar intent="error" style={{ marginBottom: 12 }}>
              <MessageBarBody>{settingsError}</MessageBarBody>
            </MessageBar>
          )}

          {section === "accounts" && (
            <AccountsSection accounts={accounts} addAccountRequest={addAccountRequest} onAccountsChanged={onAccountsChanged} />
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
  onAccountsChanged,
}: {
  accounts: Account[];
  addAccountRequest: number;
  onAccountsChanged: () => void;
}) {
  const [addOpen, setAddOpen] = useState(addAccountRequest > 0);
  const [editAccount, setEditAccount] = useState<Account | null>(null);
  useEffect(() => {
    if (addAccountRequest > 0) {
      setEditAccount(null);
      setAddOpen(true);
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
      setConfigError(`Konfiguration konnte nicht gelesen werden: ${String(e)}`);
    }
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const importJson = async () => {
    try {
      const selected = await open({
        multiple: false,
        title: "Google Desktop OAuth JSON auswählen",
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (!selected || Array.isArray(selected)) return;
      await api.importClientConfig(selected);
      await loadConfig();
      showInfo("google-client.json erfolgreich importiert.");
    } catch (e) {
      setConfigError(`google-client.json konnte nicht importiert werden: ${String(e)}`);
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
    const confirmed = await ask(
      "Zum eingebauten Google-Zugang wechseln? Konten, die über deinen eigenen OAuth-Client verbunden wurden, müssen danach neu verbunden werden.",
      { title: "Eingebauten Zugang verwenden", kind: "warning", okLabel: "Wechseln", cancelLabel: "Abbrechen" }
    );
    if (!confirmed) return;
    try {
      await api.removeImportedClientConfig();
      await loadConfig();
      showInfo("Eingebauter Google-Zugang aktiv.");
    } catch (e) {
      setConfigError(`Wechsel fehlgeschlagen: ${String(e)}`);
    }
  };

  const connectGoogle = async (email?: string) => {
    setConnecting(true);
    showInfo("Browser für Google-Anmeldung wird geöffnet...");
    let connectedEmail: string | null = null;
    try {
      const acc = await api.connectGoogleAccount(email);
      connectedEmail = acc.email;
      showInfo(`Verbunden mit ${acc.email}. Synchronisiere Daten...`);
      onAccountsChanged();
      await api.syncAllAccounts();
      onAccountsChanged();
      showInfo(`Synchronisation für ${acc.email} abgeschlossen.`);
    } catch (e) {
      showError(
        connectedEmail
          ? `${connectedEmail} ist verbunden, aber die Synchronisation ist fehlgeschlagen: ${String(e)}`
          : `Verbindung mit Google fehlgeschlagen: ${String(e)}`
      );
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = async (accountId: string, email: string) => {
    const confirmed = await ask(
      `Möchtest du das Konto ${email} wirklich trennen? Die lokal gespeicherten E-Mails und weiteren Daten dieses Kontos werden von diesem Computer entfernt. Auf dem Server deines Anbieters bleibt alles erhalten, und du kannst das Konto später jederzeit wieder verbinden.`,
      { title: "Konto trennen", kind: "warning", okLabel: "Trennen", cancelLabel: "Abbrechen" }
    );
    if (!confirmed) return;
    setDisconnectingId(accountId);
    try {
      await api.disconnectGoogleAccount(accountId);
      showInfo(`Konto ${email} getrennt.`);
      onAccountsChanged();
    } catch (e) {
      showError(`Konto ${email} konnte nicht getrennt werden: ${String(e)}`);
    } finally {
      setDisconnectingId(null);
    }
  };

  const imapAdded = async (acc: Account) => {
    showInfo(`Verbunden mit ${acc.email}. Synchronisiere…`);
    onAccountsChanged();
    try {
      await api.syncAllAccounts();
      onAccountsChanged();
      showInfo(`${acc.email} ist eingerichtet.`);
    } catch (e) {
      showError(`${acc.email} ist verbunden, aber die Synchronisation ist fehlgeschlagen: ${String(e)}`);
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
      <SettingGroup title="Verbundene Konten">
        {accounts.length === 0 && (
          <SettingRow
            label="Noch kein Konto verbunden"
            description="Verbinde ein Google-Konto (mit Kalender und Kontakten) oder ein E-Mail-Konto eines anderen Anbieters."
          />
        )}
        {accounts.map((acc) => (
          <div key={acc.id} className="xc-setting-row">
            <Avatar
              name={acc.displayName}
              image={acc.avatarUrl ? { src: acc.avatarUrl } : undefined}
              size={36}
              color="colorful"
            />
            <div className="xc-setting-text">
              <Text weight="semibold" block>
                {acc.displayName}
              </Text>
              <Text size={200} className="xc-setting-desc" block>
                {acc.email}
                {acc.kind === "imap" ? " · E-Mail (IMAP)" : " · Google"}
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
                  {idle[acc.id]?.state === "needsScope" ? "Passwort aktualisieren" : "Bearbeiten"}
                </Button>
              ) : (
                idle[acc.id]?.state === "needsScope" && (
                  <Button appearance="primary" disabled={connecting} onClick={() => connectGoogle(acc.email)}>
                    Neu verbinden
                  </Button>
                )
              )}
              <Button
                appearance="subtle"
                icon={<SignOut20Regular />}
                disabled={disconnectingId === acc.id}
                onClick={() => disconnect(acc.id, acc.email)}
              >
                {disconnectingId === acc.id ? "Trenne..." : "Trennen"}
              </Button>
            </div>
          </div>
        ))}
        <SettingRow label="Weiteres Konto" description="Google, GMX, WEB.DE, iCloud, Telekom und alle anderen Anbieter mit IMAP.">
          <Button
            appearance="primary"
            icon={<PersonAdd20Regular />}
            disabled={connecting}
            onClick={() => {
              setEditAccount(null);
              setAddOpen(true);
            }}
          >
            {connecting ? "Verbinde..." : "Konto hinzufügen"}
          </Button>
        </SettingRow>
      </SettingGroup>

      {accounts.some((a) => a.kind !== "imap" && idle[a.id]?.state === "needsScope") && (
        <MessageBar intent="info" style={{ marginBottom: 16 }}>
          <MessageBarBody>
            Für die Sofort-Zustellung braucht XCMail die Google-Berechtigung „Vollzugriff auf Gmail“ (IMAP). Sie wird nur
            genutzt, damit Gmail neue E-Mails sofort meldet. Bei „Neu verbinden“ einmal zustimmen, bis dahin wird wie bisher
            regelmäßig abgefragt.
          </MessageBarBody>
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

      <SettingGroup title="Google-Zugang">
        {config?.clientSource === "imported" ? (
          <SettingRow
            label="Eigener OAuth-Client"
            description={
              <>
                Anmeldung über deinen importierten Desktop-OAuth-Client.
                <br />
                <span style={{ wordBreak: "break-all" }}>Pfad: {config.clientConfigPath}</span>
              </>
            }
          >
            <Badge appearance="tint" color="informative">
              Eigener Client
            </Badge>
            <Button icon={<FolderOpen20Regular />} onClick={importJson}>
              Ersetzen
            </Button>
            {config.hasEmbeddedClient && (
              <Button appearance="subtle" onClick={switchToEmbeddedClient}>
                Eingebauten verwenden
              </Button>
            )}
          </SettingRow>
        ) : config?.clientSource === "embedded" ? (
          <SettingRow
            label="Eingebauter Google-Zugang"
            description="XCMail bringt einen eigenen OAuth-Client mit, du musst nichts einrichten. Nur für Fortgeschrittene: einen eigenen Desktop-OAuth-Client aus der Google Cloud Console verwenden."
          >
            <Badge appearance="tint" color="success">
              Eingebaut
            </Badge>
            <Button appearance="subtle" icon={<FolderOpen20Regular />} onClick={importJson}>
              Eigenen importieren
            </Button>
          </SettingRow>
        ) : (
          <SettingRow
            label="Desktop-OAuth-Client"
            description={
              <>
                Diese Version hat keinen eingebauten Google-Zugang. Aktiviere in der Google Cloud Console Gmail API,
                Calendar API &amp; People API und importiere die OAuth-JSON deiner Desktop-App.
              </>
            }
          >
            {config && (
              <Badge appearance="tint" color="danger">
                Fehlt
              </Badge>
            )}
            <Button icon={<FolderOpen20Regular />} onClick={importJson}>
              Importieren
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
  if (!status) return null;
  if (imap && status.state === "needsScope") {
    return (
      <Tooltip content={status.message ?? "Der Server hat die Anmeldung abgelehnt."} relationship="description">
        <Badge appearance="tint" color="danger">
          Anmeldung fehlgeschlagen
        </Badge>
      </Tooltip>
    );
  }
  const { label, color, tip } = {
    live: { label: "Sofort-Zustellung", color: "success" as const, tip: "Gmail meldet neue E-Mails sofort (IMAP IDLE)." },
    connecting: { label: "Verbinde…", color: "informative" as const, tip: "Verbindung für die Sofort-Zustellung wird aufgebaut." },
    needsScope: {
      label: "Nur Abfrage",
      color: "warning" as const,
      tip: "Für die Sofort-Zustellung das Konto neu verbinden. Bis dahin wird regelmäßig abgefragt.",
    },
    error: {
      label: "Nur Abfrage",
      color: "warning" as const,
      tip: `Sofort-Zustellung gerade nicht verbunden, neuer Versuch läuft automatisch.${status.message ? ` (${status.message})` : ""}`,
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
      notify({ intent: "error", title: "Autostart konnte nicht geändert werden", body: errorText(e) });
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

  const checkNow = async () => {
    setChecking(true);
    try {
      setFound(await checkForUpdate());
    } catch (e) {
      notify({ intent: "error", title: "Suche nach Updates fehlgeschlagen", body: errorText(e) });
    } finally {
      setChecking(false);
    }
  };

  const installNow = async () => {
    if (!found) return;
    setInstalling(null);
    try {
      await installUpdate(found, setInstalling);
    } catch (e) {
      setInstalling(undefined);
      notify({ intent: "error", title: "Update fehlgeschlagen", body: errorText(e) });
    }
  };

  const updateDescription =
    installing !== undefined
      ? installing === null
        ? "Update wird heruntergeladen…"
        : `Update wird heruntergeladen… ${installing} %`
      : found
        ? `Version ${found.version} ist verfügbar. XCMail startet nach der Installation neu.`
        : found === null
          ? "XCMail ist auf dem neuesten Stand."
          : "Updates kommen von den GitHub Releases und werden vor der Installation auf ihre Signatur geprüft.";

  const interval = settings.syncIntervalSeconds;
  const isPreset = SYNC_PRESETS.some((p) => p.seconds === interval);

  return (
    <>
      <SettingGroup title="Start & Hintergrund">
        <SettingRow
          label="Mit Windows starten"
          description="Startet unsichtbar im System-Tray, Synchronisierung und Benachrichtigungen laufen sofort."
        >
          <Switch
            aria-label="Mit Windows starten"
            checked={autostart ?? false}
            disabled={autostart === null || autostartBusy}
            onChange={(_, d) => toggleAutostart(d.checked)}
          />
        </SettingRow>
        <SettingRow
          label="Beim Schließen in den Tray"
          description="Das Fenster-X beendet XCMail nicht, Hintergrund-Sync und Benachrichtigungen bleiben aktiv. Beenden über das Tray-Menü."
        >
          <Switch
            aria-label="Beim Schließen in den Tray"
            checked={settings.minimizeToTray}
            onChange={(_, d) => updateSettings({ minimizeToTray: d.checked })}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Synchronisierung">
        <SettingRow
          label="Regelmäßig abgleichen"
          description="Neue E-Mails im Posteingang kommen per Sofort-Zustellung (siehe Konten). Der Abgleich erfasst zusätzlich andere Ordner, Labels und Gelesen-Status von anderen Geräten. Kalender und Kontakte höchstens alle 5 Minuten, F5 jederzeit sofort."
        >
          <Select
            aria-label="Sync-Intervall"
            value={String(interval)}
            onChange={(_, d) => updateSettings({ syncIntervalSeconds: Number(d.value) })}
          >
            {!isPreset && <option value={String(interval)}>Alle {interval} Sekunden</option>}
            {SYNC_PRESETS.map((p) => (
              <option key={p.seconds} value={String(p.seconds)}>
                {p.label}
              </option>
            ))}
          </Select>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Updates">
        <SettingRow label={version ? `XCMail ${version}` : "XCMail"} description={updateDescription}>
          {found ? (
            <Button appearance="primary" disabled={installing !== undefined} onClick={installNow}>
              Jetzt aktualisieren
            </Button>
          ) : (
            <Button disabled={checking} onClick={checkNow}>
              {checking ? "Suche…" : "Nach Updates suchen"}
            </Button>
          )}
        </SettingRow>
        <SettingRow
          label="Automatisch nach Updates suchen"
          description="Kurz nach dem Start und alle 6 Stunden. Installiert wird erst, wenn du zustimmst."
        >
          <Switch
            aria-label="Automatisch nach Updates suchen"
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
  const mailCanvas = usePref("mailCanvas");
  const markRead = usePref("markRead");

  return (
    <>
      <SettingGroup title="App">
        <SettingRow label="Sprache / Language" description="„System“ folgt der Anzeigesprache von Windows.">
          <Select
            aria-label="Sprache / Language"
            value={settings.language}
            onChange={(_, d) => {
              const language = d.value as AppSettings["language"];
              setLanguagePref(language);
              updateSettings({ language });
            }}
          >
            <option value="system">System</option>
            <option value="de">Deutsch</option>
            <option value="en">English</option>
          </Select>
        </SettingRow>
        <SettingRow label="Design" description="„System“ folgt dem hellen oder dunklen App-Modus von Windows.">
          <RadioGroup
            layout="horizontal"
            value={settings.theme}
            onChange={(_, d) => updateSettings({ theme: d.value as AppSettings["theme"] })}
          >
            <Radio value="light" label="Hell" />
            <Radio value="dark" label="Dunkel" />
            <Radio value="system" label="System" />
          </RadioGroup>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="E-Mails lesen">
        <SettingRow
          label="E-Mail-Ansicht"
          description="Im dunklen Design werden E-Mails abgedunkelt. In der Leseansicht lässt sich das pro E-Mail umschalten."
        >
          <Select
            aria-label="E-Mail-Ansicht"
            value={mailCanvas}
            onChange={(_, d) => setPref("mailCanvas", d.value as MailCanvasMode)}
          >
            <option value="auto">An Design anpassen</option>
            <option value="original">Immer Original (hell)</option>
          </Select>
        </SettingRow>
        <SettingRow
          label="Als gelesen markieren"
          description="Wann eine geöffnete Unterhaltung als gelesen gilt. Von Hand jederzeit mit U."
        >
          <Select
            aria-label="Als gelesen markieren"
            value={markRead}
            onChange={(_, d) => setPref("markRead", d.value as MarkReadMode)}
          >
            <option value="immediate">Sofort beim Öffnen</option>
            <option value="delay">Nach 2,5 Sekunden</option>
            <option value="manual">Nur von Hand</option>
          </Select>
        </SettingRow>
      </SettingGroup>
    </>
  );
}

// ---------------------------------------------------------------------------------------
// Verfassen

function ComposeSection({ accounts }: { accounts: Account[] }) {
  const composeFormat = usePref("composeFormat");
  usePref("signatures"); // re-render when a signature is saved
  const [surface, setSurface] = useState<ComposeSurfacePref>(getComposeSurfacePref);
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  return (
    <>
      <SettingGroup title="Neue Nachrichten">
        <SettingRow label="Format" description="Womit neue E-Mails beginnen. Im Entwurf lässt es sich jederzeit wechseln.">
          <Select
            aria-label="Standardformat"
            value={composeFormat}
            onChange={(_, d) => setPref("composeFormat", d.value as ComposeFormatPref)}
          >
            <option value="last">Zuletzt verwendetes</option>
            <option value="rich">Formatierter Text</option>
            <option value="markdown">Markdown</option>
            <option value="html">HTML</option>
          </Select>
        </SettingRow>
        <SettingRow label="Schreibfläche" description="Hell oder dunkel beim Schreiben, auch im Entwurf umschaltbar.">
          <Select
            aria-label="Schreibfläche"
            value={surface}
            onChange={(_, d) => {
              const next = d.value as ComposeSurfacePref;
              setSurface(next);
              setComposeSurfacePref(next);
            }}
          >
            <option value="auto">Wie App-Design</option>
            <option value="light">Hell</option>
            <option value="dark">Dunkel</option>
          </Select>
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Signaturen">
        {accounts.length === 0 && <SettingRow label="Kein Konto verbunden" description="Signaturen gelten pro Konto." />}
        {accounts.map((acc) => {
          const saved = getSignature(acc.id);
          const value = drafts[acc.id] ?? saved;
          return (
            <SettingRow
              key={acc.id}
              stacked
              label={acc.email}
              description="Wird in neue E-Mails, Antworten und Weiterleitungen über dem zitierten Text eingefügt (nach „-- “)."
            >
              <Textarea
                aria-label={`Signatur für ${acc.email}`}
                resize="vertical"
                rows={3}
                placeholder="z. B. Viele Grüße&#10;Max Mustermann"
                value={value}
                onChange={(_, d) => setDrafts((prev) => ({ ...prev, [acc.id]: d.value }))}
                onBlur={() => {
                  if (value !== saved) setSignature(acc.id, value);
                }}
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
  const test = () => {
    try {
      sendNotification(
        settings.notificationPreview
          ? { title: "XCMail", body: "Testnachricht — so sehen Benachrichtigungen für neue E-Mails aus." }
          : { title: "XCMail", body: "Neue E-Mail" }
      );
    } catch (e) {
      notify({ intent: "error", title: "Benachrichtigung fehlgeschlagen", body: errorText(e) });
    }
  };

  return (
    <SettingGroup title="Neue E-Mails">
      <SettingRow
        label="Desktop-Benachrichtigungen"
        description="Hinweis von Windows, wenn ungelesene E-Mails im Posteingang ankommen."
      >
        <Switch
          aria-label="Desktop-Benachrichtigungen"
          checked={settings.notificationsEnabled}
          onChange={(_, d) => updateSettings({ notificationsEnabled: d.checked })}
        />
      </SettingRow>
      <SettingRow
        label="Betreff und Vorschau anzeigen"
        description="Aus: nur der Absender wird gezeigt, z. B. wenn andere auf deinen Bildschirm sehen können."
      >
        <Switch
          aria-label="Betreff und Vorschau anzeigen"
          checked={settings.notificationPreview}
          disabled={!settings.notificationsEnabled}
          onChange={(_, d) => updateSettings({ notificationPreview: d.checked })}
        />
      </SettingRow>
      <SettingRow
        label="Ausprobieren"
        description="Ton, Banner und „Nicht stören“ stellst du in Windows ein: Einstellungen › System › Benachrichtigungen."
      >
        <Button onClick={test} disabled={!settings.notificationsEnabled}>
          Testbenachrichtigung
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
      <SettingGroup title="Inhalte aus dem Internet">
        <SettingRow
          label="Externe Bilder automatisch laden"
          description="Externe Bilder verraten Absendern oft, wann und wo du eine E-Mail geöffnet hast. Aus: pro E-Mail per Klick laden."
        >
          <Switch
            aria-label="Externe Bilder automatisch laden"
            checked={settings.autoLoadRemoteImages}
            onChange={(_, d) => updateSettings({ autoLoadRemoteImages: d.checked })}
          />
        </SettingRow>
        <SettingRow
          label="Absender-Logos anzeigen"
          description="Lädt Firmenlogos über Google, dabei sieht Google die Domains deiner Absender. Aus: Initialen."
        >
          <Switch
            aria-label="Absender-Logos anzeigen"
            checked={senderLogos}
            onChange={(_, d) => setSenderLogosEnabled(d.checked)}
          />
        </SettingRow>
      </SettingGroup>

      <SettingGroup title="Lokale Daten">
        <SettingRow
          label="Datenordner"
          description={
            <>
              E-Mail-Cache, Anmeldedaten (verschlüsselt) und Einstellungen.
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
                notify({ intent: "error", title: "Ordner konnte nicht geöffnet werden", body: errorText(e) })
              )
            }
          >
            Im Explorer zeigen
          </Button>
        </SettingRow>
        <SettingRow label="Version" description="XCMail für Windows">
          <Text>{version || "–"}</Text>
        </SettingRow>
      </SettingGroup>
    </>
  );
}
