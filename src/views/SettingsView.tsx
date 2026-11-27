import { useEffect, useState } from "react";
import {
  Avatar,
  Badge,
  Button,
  Card,
  Checkbox,
  Input,
  Radio,
  RadioGroup,
  Text,
} from "@fluentui/react-components";
import { FolderOpen20Regular, PersonAdd20Regular, SignOut20Regular } from "@fluentui/react-icons";
import { open } from "@tauri-apps/plugin-dialog";
import { Account, api, AppSettings, ConfigStatus } from "../api/tauri";

interface Props {
  accounts: Account[];
  settings: AppSettings;
  onSettingsChanged: (next: AppSettings) => void;
  onAccountsChanged: () => void;
}

export function SettingsView({ accounts, settings, onSettingsChanged, onAccountsChanged }: Props) {
  const [config, setConfig] = useState<ConfigStatus | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [status, setStatus] = useState("");

  const loadConfig = async () => {
    setConfig(await api.getConfigStatus());
  };

  useEffect(() => {
    loadConfig();
  }, []);

  const importJson = async () => {
    const selected = await open({
      multiple: false,
      title: "Google Desktop OAuth JSON auswählen",
      filters: [{ name: "JSON", extensions: ["json"] }],
    });
    if (!selected || Array.isArray(selected)) return;
    try {
      await api.importClientConfig(selected);
      await loadConfig();
      setStatus("google-client.json erfolgreich importiert.");
    } catch (e) {
      setStatus(String(e));
    }
  };

  const connectGoogle = async () => {
    setConnecting(true);
    setStatus("Browser für Google-Anmeldung wird geöffnet...");
    try {
      const acc = await api.connectGoogleAccount();
      setStatus(`Verbunden mit ${acc.email}. Synchronisiere Daten...`);
      onAccountsChanged();
      await api.syncAllAccounts();
      onAccountsChanged();
      setStatus(`Synchronisation für ${acc.email} abgeschlossen.`);
    } catch (e) {
      setStatus(String(e));
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = async (accountId: string, email: string) => {
    await api.disconnectGoogleAccount(accountId);
    setStatus(`Konto ${email} getrennt.`);
    onAccountsChanged();
  };

  const updateSettings = async (patch: Partial<AppSettings>) => {
    const next = { ...settings, ...patch };
    onSettingsChanged(next);
    await api.saveSettings(next);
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
                <Button appearance="subtle" icon={<SignOut20Regular />} onClick={() => disconnect(acc.id, acc.email)}>
                  Trennen
                </Button>
              </div>
            ))}
          </div>

          {status && (
            <Text size={200} style={{ opacity: 0.8, marginTop: 10 }} block>
              {status}
            </Text>
          )}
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
            label="Beim Schließen in den System-Tray minimieren (Hintergrund-Sync &amp; Benachrichtigungen bleiben aktiv)"
            checked={settings.minimizeToTray}
            onChange={(_, d) => updateSettings({ minimizeToTray: Boolean(d.checked) })}
          />

          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <Text size={300}>Sync-Intervall (Sekunden):</Text>
            <Input
              type="number"
              value={String(settings.syncIntervalSeconds)}
              onChange={(_, d) => {
                const n = Math.max(15, Math.min(600, Number(d.value) || 30));
                updateSettings({ syncIntervalSeconds: n });
              }}
              style={{ width: 96 }}
            />
          </div>
        </Card>
      </div>
    </div>
  );
}
