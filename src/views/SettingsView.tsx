import { useEffect, useState } from "react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  Checkbox,
  Input,
  MessageBar,
  MessageBarBody,
  Radio,
  RadioGroup,
  Text,
} from "@fluentui/react-components";
import { FolderOpen20Regular, PersonAdd20Regular, SignOut20Regular } from "@fluentui/react-icons";
import { ask, open } from "@tauri-apps/plugin-dialog";
import { Account, api, AppSettings, ConfigStatus } from "../api/tauri";
import { setSenderLogosEnabled, useSenderLogosEnabled } from "../components/SenderAvatar";
import { errorText, useNotify } from "../components/Notifications";
import { getAutostartEnabled, setAutostartEnabled } from "../autostart";

interface Props {
  accounts: Account[];
  settings: AppSettings;
  onSettingsChanged: (next: AppSettings) => void;
  onAccountsChanged: () => void;
}

const SYNC_INTERVAL_MIN = 15;
const SYNC_INTERVAL_MAX = 600;

type StatusKind = "info" | "error";

export function SettingsView({ accounts, settings, onSettingsChanged, onAccountsChanged }: Props) {
  const [config, setConfig] = useState<ConfigStatus | null>(null);
  const senderLogos = useSenderLogosEnabled();
  const notify = useNotify();
  // null until the real state is read from Windows (the Run registry entry).
  const [autostart, setAutostart] = useState<boolean | null>(null);
  const [autostartBusy, setAutostartBusy] = useState(false);
  useEffect(() => {
    getAutostartEnabled()
      .then(setAutostart)
      .catch(() => setAutostart(false));
  }, []);
  const [configError, setConfigError] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [statusKind, setStatusKind] = useState<StatusKind>("info");
  const [settingsError, setSettingsError] = useState("");
  const [intervalDraft, setIntervalDraft] = useState(String(settings.syncIntervalSeconds));

  // Keep the draft in sync when the saved value changes from outside.
  useEffect(() => {
    setIntervalDraft(String(settings.syncIntervalSeconds));
  }, [settings.syncIntervalSeconds]);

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

  const connectGoogle = async () => {
    setConnecting(true);
    showInfo("Browser für Google-Anmeldung wird geöffnet...");
    let connectedEmail: string | null = null;
    try {
      const acc = await api.connectGoogleAccount();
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
      `Möchtest du das Konto ${email} wirklich trennen? Die lokal gespeicherten E-Mails und weiteren Daten dieses Kontos werden von diesem Computer entfernt. In deinem Google-Konto bleibt alles erhalten, und du kannst das Konto später jederzeit wieder verbinden.`,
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

  const parsedInterval = intervalDraft.trim() === "" ? NaN : Number(intervalDraft);
  const intervalHint = !Number.isFinite(parsedInterval)
    ? "Bitte eine Zahl eingeben."
    : parsedInterval < SYNC_INTERVAL_MIN || parsedInterval > SYNC_INTERVAL_MAX
      ? `Erlaubt sind ${SYNC_INTERVAL_MIN}–${SYNC_INTERVAL_MAX} Sekunden. Der Wert wird beim Übernehmen angepasst.`
      : "";

  const commitInterval = () => {
    if (!Number.isFinite(parsedInterval)) {
      setIntervalDraft(String(settings.syncIntervalSeconds));
      return;
    }
    const n = Math.max(SYNC_INTERVAL_MIN, Math.min(SYNC_INTERVAL_MAX, Math.round(parsedInterval)));
    setIntervalDraft(String(n));
    if (n !== settings.syncIntervalSeconds) updateSettings({ syncIntervalSeconds: n });
  };

  return (
    <div style={{ flex: 1, overflowY: "auto", padding: 24 }}>
      <div style={{ maxWidth: 720, display: "flex", flexDirection: "column", gap: 16 }}>
        <Text size={600} weight="semibold">
          Konten &amp; Einstellungen
        </Text>

        <Card style={{ padding: 18 }}>
          <Text size={400} weight="semibold" block>
            1. Google Desktop OAuth-Client
          </Text>
          <Text size={200} style={{ opacity: 0.72, marginTop: 4 }} block>
            Aktiviere in der Google Cloud Console Gmail API, Calendar API &amp; People API und importiere deine Desktop-App OAuth-JSON.
          </Text>
          {config && (
            <Text size={200} style={{ opacity: 0.58, marginTop: 6 }} block>
              Pfad: {config.clientConfigPath}
            </Text>
          )}
          {configError && (
            <MessageBar intent="error" style={{ marginTop: 10 }}>
              <MessageBarBody>{configError}</MessageBarBody>
            </MessageBar>
          )}
          <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 12 }}>
            <Button icon={<FolderOpen20Regular />} onClick={importJson}>
              google-client.json importieren
            </Button>
            {config && (
              <Badge appearance="tint" color={config.hasClientConfig ? "success" : "danger"}>
                {config.hasClientConfig ? "Konfiguriert" : "Noch nicht importiert"}
              </Badge>
            )}
          </div>
        </Card>

        <Card style={{ padding: 18 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
            <Text size={400} weight="semibold">
              2. Verbundene Google-Konten
            </Text>
            <Button
              appearance="primary"
              icon={<PersonAdd20Regular />}
              disabled={connecting || !config?.hasClientConfig}
              onClick={connectGoogle}
            >
              {connecting ? "Verbinde..." : "Google-Konto verbinden"}
            </Button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {accounts.map((acc) => (
              <div
                key={acc.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 12,
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--colorNeutralStroke2)",
                }}
              >
                <Avatar
                  name={acc.displayName}
                  image={acc.avatarUrl ? { src: acc.avatarUrl } : undefined}
                  size={36}
                  color="colorful"
                />
                <div style={{ flex: 1 }}>
                  <Text weight="semibold" block>
                    {acc.displayName}
                  </Text>
                  <Text size={200} style={{ opacity: 0.7 }} block>
                    {acc.email}
                  </Text>
                </div>
                <Button
                  appearance="subtle"
                  icon={<SignOut20Regular />}
                  disabled={disconnectingId === acc.id}
                  onClick={() => disconnect(acc.id, acc.email)}
                >
                  {disconnectingId === acc.id ? "Trenne..." : "Trennen"}
                </Button>
              </div>
            ))}
          </div>

          {status &&
            (statusKind === "error" ? (
              <MessageBar intent="error" style={{ marginTop: 10 }}>
                <MessageBarBody>{status}</MessageBarBody>
              </MessageBar>
            ) : (
              <Text size={200} style={{ opacity: 0.8, marginTop: 10 }} block role="status">
                {status}
              </Text>
            ))}
        </Card>

        <Card style={{ padding: 18, display: "flex", flexDirection: "column", gap: 12 }}>
          <Text size={400} weight="semibold">
            3. Erscheinungsbild &amp; Verhalten
          </Text>

          <RadioGroup
            layout="horizontal"
            value={settings.theme}
            onChange={(_, d) => updateSettings({ theme: d.value as "dark" | "light" })}
          >
            <Radio value="dark" label="Dunkel" />
            <Radio value="light" label="Hell" />
          </RadioGroup>

          <Checkbox
            label="Externe Bilder in E-Mails automatisch laden"
            checked={settings.autoLoadRemoteImages}
            onChange={(_, d) => updateSettings({ autoLoadRemoteImages: Boolean(d.checked) })}
          />

          <Checkbox
            label="Absender-Logos anzeigen (lädt Firmenlogos über Google; Google sieht dabei die Domains deiner Absender)"
            checked={senderLogos}
            onChange={(_, d) => setSenderLogosEnabled(Boolean(d.checked))}
          />

          <Checkbox
            label="Mit Windows starten (unsichtbar im System-Tray, Sync &amp; Benachrichtigungen laufen sofort)"
            checked={autostart ?? false}
            disabled={autostart === null || autostartBusy}
            onChange={async (_, d) => {
              const on = Boolean(d.checked);
              setAutostartBusy(true);
              try {
                await setAutostartEnabled(on);
                setAutostart(await getAutostartEnabled());
              } catch (e) {
                notify({ intent: "error", title: "Autostart konnte nicht geändert werden", body: errorText(e) });
              } finally {
                setAutostartBusy(false);
              }
            }}
          />

          <Checkbox
            label="Beim Schließen in den System-Tray minimieren (Hintergrund-Sync &amp; Benachrichtigungen bleiben aktiv)"
            checked={settings.minimizeToTray}
            onChange={(_, d) => updateSettings({ minimizeToTray: Boolean(d.checked) })}
          />

          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <Text size={300}>Sync-Intervall (Sekunden):</Text>
              <Input
                aria-label="Sync-Intervall in Sekunden"
                type="number"
                min={SYNC_INTERVAL_MIN}
                max={SYNC_INTERVAL_MAX}
                value={intervalDraft}
                aria-invalid={intervalHint ? true : undefined}
                aria-describedby={intervalHint ? "xc-sync-interval-hint" : undefined}
                onChange={(_, d) => setIntervalDraft(d.value)}
                onBlur={commitInterval}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitInterval();
                  } else if (e.key === "Escape") {
                    setIntervalDraft(String(settings.syncIntervalSeconds));
                  }
                }}
                style={{ width: 96 }}
              />
            </div>
            {intervalHint && (
              <Text id="xc-sync-interval-hint" size={200} style={{ color: "var(--colorPaletteRedForeground1)" }}>
                {intervalHint}
              </Text>
            )}
          </div>

          {settingsError && (
            <MessageBar intent="error">
              <MessageBarBody>{settingsError}</MessageBarBody>
            </MessageBar>
          )}
        </Card>
      </div>
    </div>
  );
}
