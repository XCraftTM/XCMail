import { useEffect, useMemo, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Link,
  MessageBar,
  MessageBarBody,
  MessageBarTitle,
  Select,
  Spinner,
  Text,
} from "@fluentui/react-components";
import {
  ArrowLeft20Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  Eye20Regular,
  EyeOff20Regular,
  Mail20Regular,
  Open16Regular,
} from "@fluentui/react-icons";
import { Account, api, ImapAccountRequest, ImapTestResult, ServerConfig } from "../api/tauri";
import { OTHER_PROVIDER, PROVIDERS, providerForEmail, type ProviderPreset } from "../accounts/providers";
import { errorText } from "./Notifications";

interface Props {
  open: boolean;
  onClose: () => void;
  /** A plain mail account was added or updated. */
  onAdded: (account: Account) => void;
  /** The Google tile: sign in with Google (OAuth) as before. */
  onConnectGoogle: () => void;
  /** Edit an existing IMAP account (new password, other servers) instead of adding one. */
  editAccount?: Account | null;
}

type Step = "choose" | "form";

const GOOGLE_TILE = "google-oauth";

function ServerFields({
  label,
  value,
  onChange,
}: {
  label: string;
  value: ServerConfig;
  onChange: (next: ServerConfig) => void;
}) {
  return (
    <div className="xc-server-fields">
      <Field label={`${label}: Server`} style={{ flex: 1, minWidth: 0 }}>
        <Input value={value.host} onChange={(_, d) => onChange({ ...value, host: d.value })} placeholder="imap.example.com" />
      </Field>
      <Field label="Port" style={{ width: 88 }}>
        <Input
          type="number"
          value={String(value.port)}
          onChange={(_, d) => onChange({ ...value, port: Number(d.value) || 0 })}
        />
      </Field>
      <Field label="Verschlüsselung" style={{ width: 150 }}>
        <Select
          value={value.security}
          onChange={(_, d) => {
            const security = d.value as ServerConfig["security"];
            // Switch to the matching standard port when the user didn't pick another one.
            const standard: Record<string, number> = label.includes("IMAP")
              ? { tls: 993, startTls: 143 }
              : { tls: 465, startTls: 587 };
            const isStandard = Object.values(standard).includes(value.port);
            onChange({ ...value, security, port: isStandard ? standard[security] : value.port });
          }}
        >
          <option value="tls">SSL/TLS</option>
          <option value="startTls">STARTTLS</option>
        </Select>
      </Field>
    </div>
  );
}

export function AddAccountDialog({ open, onClose, onAdded, onConnectGoogle, editAccount }: Props) {
  const [step, setStep] = useState<Step>("choose");
  const [preset, setPreset] = useState<ProviderPreset>(OTHER_PROVIDER);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [username, setUsername] = useState("");
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [imap, setImap] = useState<ServerConfig>(OTHER_PROVIDER.imap);
  const [smtp, setSmtp] = useState<ServerConfig>(OTHER_PROVIDER.smtp);
  const [serversTouched, setServersTouched] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [busy, setBusy] = useState<"test" | "add" | null>(null);
  // The preset came from the address (or from DNS), not from a tile the user picked.
  const [autoPreset, setAutoPreset] = useState(false);
  const [discovery, setDiscovery] = useState<{ searching: boolean; text: string; ok: boolean } | null>(null);
  const [result, setResult] = useState<ImapTestResult | null>(null);
  const [error, setError] = useState("");

  // Fresh state every time the dialog opens; editing loads the stored settings.
  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError("");
    setDiscovery(null);
    setAutoPreset(false);
    setPassword("");
    setShowPassword(false);
    setBusy(null);
    if (editAccount) {
      setStep("form");
      setEmail(editAccount.email);
      setName(editAccount.displayName);
      setUsernameTouched(true);
      setServersTouched(true);
      api
        .getImapAccountSettings(editAccount.id)
        .then((cfg) => {
          if (!cfg) return;
          setUsername(cfg.username);
          setImap(cfg.imap);
          setSmtp(cfg.smtp);
          setPreset(PROVIDERS.find((p) => p.id === cfg.provider) ?? OTHER_PROVIDER);
          setAdvanced(!cfg.provider);
        })
        .catch(() => {});
    } else {
      setStep("choose");
      setEmail("");
      setName("");
      setUsername("");
      setUsernameTouched(false);
      setServersTouched(false);
      setAdvanced(false);
      setPreset(OTHER_PROVIDER);
    }
  }, [open, editAccount?.id]);

  const applyPreset = (p: ProviderPreset) => {
    setPreset(p);
    setImap(p.imap);
    setSmtp(p.smtp);
    setServersTouched(false);
    setAdvanced(p.id === OTHER_PROVIDER.id);
    setResult(null);
  };

  const choose = (p: ProviderPreset) => {
    applyPreset(p);
    setAutoPreset(false);
    setDiscovery(null);
    setStep("form");
  };

  // Typing the address picks the provider (or guesses servers for other domains).
  const onEmailChange = (value: string) => {
    setEmail(value);
    if (!usernameTouched) {
      setUsername(preset.usernameIsLocalPart ? value.split("@")[0] : value);
    }
    if (editAccount || serversTouched) return;
    const detected = providerForEmail(value);
    if (detected && detected.id !== preset.id) {
      applyPreset(detected);
      setAutoPreset(true);
      setDiscovery(null);
    } else if (!detected && autoPreset && preset.id !== OTHER_PROVIDER.id) {
      // The address no longer belongs to the detected provider: look its servers up again.
      applyPreset(OTHER_PROVIDER);
    }
  };

  // "Anderer Anbieter": look up the domain's mail servers (SRV / MX records, common names)
  // shortly after the user stops typing.
  const domain = email.trim().toLowerCase().split("@")[1] ?? "";
  useEffect(() => {
    if (!open || step !== "form" || editAccount || serversTouched || preset.id !== OTHER_PROVIDER.id) return;
    if (!domain.includes(".") || providerForEmail(email)) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setDiscovery({ searching: true, text: `Suche die Server von ${domain}…`, ok: true });
      try {
        const found = await api.discoverMailServers(email);
        if (cancelled) return;
        if (!found) {
          setAdvanced(true);
          setDiscovery({ searching: false, ok: false, text: `Für ${domain} wurden keine Server gefunden. Bitte unten eintragen (steht meist in der Hilfe deines Anbieters).` });
          return;
        }
        const provider = found.provider ? PROVIDERS.find((p) => p.id === found.provider) : undefined;
        if (provider) {
          applyPreset(provider);
          setAutoPreset(true);
          setDiscovery({ searching: false, ok: true, text: `${domain} läuft über ${provider.name} (${found.source}).` });
          return;
        }
        if (found.imap) setImap(found.imap);
        if (found.smtp) setSmtp(found.smtp);
        setAdvanced(true);
        const missing = !found.imap ? " Den Posteingangsserver bitte ergänzen." : !found.smtp ? " Den Postausgangsserver bitte ergänzen." : "";
        setDiscovery({ searching: false, ok: !missing, text: `Server gefunden über ${found.source}.${missing}` });
      } catch (e) {
        if (!cancelled) {
          setAdvanced(true);
          setDiscovery({ searching: false, ok: false, text: `Server konnten nicht gesucht werden: ${errorText(e)}` });
        }
      }
    }, 700);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [domain, open, step, editAccount?.id, serversTouched, preset.id]);

  const request = (): ImapAccountRequest => ({
    email: email.trim(),
    displayName: name.trim(),
    username: (username || email).trim(),
    password: preset.stripSpacesFromPassword ? password.replace(/\s+/g, "") : password,
    imap: { ...imap, host: imap.host.trim() },
    smtp: { ...smtp, host: smtp.host.trim() },
    provider: preset.id === OTHER_PROVIDER.id ? null : preset.id,
    serverSavesSent: preset.serverSavesSent ?? false,
  });

  const formReady = email.includes("@") && password.length > 0 && imap.host.trim() && smtp.host.trim();

  const test = async () => {
    setBusy("test");
    setError("");
    setResult(null);
    try {
      setResult(await api.testImapAccount(request()));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const add = async () => {
    setBusy("add");
    setError("");
    try {
      const account = await api.addImapAccount(request());
      onAdded(account);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setResult(null);
    } finally {
      setBusy(null);
    }
  };

  const tiles = useMemo(() => [...PROVIDERS.filter((p) => p.id !== "gmail"), OTHER_PROVIDER], []);
  const gmailPreset = PROVIDERS.find((p) => p.id === "gmail")!;
  const testOk = result && !result.imapError && !result.smtpError;

  return (
    <Dialog open={open} onOpenChange={(_, d) => !d.open && busy === null && onClose()}>
      <DialogSurface className="xc-add-account">
        <DialogBody>
          <DialogTitle>{editAccount ? `Konto bearbeiten: ${editAccount.email}` : "Konto hinzufügen"}</DialogTitle>
          <DialogContent>
            {step === "choose" && (
              <div className="xc-provider-choose">
                <button
                  className="xc-provider-tile google"
                  onClick={() => {
                    onClose();
                    onConnectGoogle();
                  }}
                  data-id={GOOGLE_TILE}
                >
                  <strong>Google</strong>
                  <span>Gmail, Kalender und Kontakte · Anmeldung über Google (empfohlen)</span>
                </button>
                <button className="xc-provider-tile" onClick={() => choose(gmailPreset)}>
                  <strong>Google mit App-Passwort</strong>
                  <span>Nur E-Mail, ohne Google-Anmeldung im Browser</span>
                </button>
                <Text weight="semibold" className="xc-provider-heading">
                  Andere Anbieter
                </Text>
                <div className="xc-provider-grid">
                  {tiles.map((p) => (
                    <button key={p.id} className="xc-provider-tile small" onClick={() => choose(p)}>
                      <strong>{p.name}</strong>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {step === "form" && (
              <div className="xc-account-form">
                {preset.unsupported ? (
                  <MessageBar intent="warning">
                    <MessageBarBody>
                      <MessageBarTitle>{preset.name} geht noch nicht</MessageBarTitle>
                      {preset.unsupported}
                    </MessageBarBody>
                  </MessageBar>
                ) : (
                  <>
                    {preset.guide && (
                      <div className={`xc-provider-guide ${preset.guide.required ? "required" : ""}`}>
                        <Text weight="semibold" block>
                          {preset.guide.title}
                        </Text>
                        <ol>
                          {preset.guide.steps.map((s) => (
                            <li key={s}>{s}</li>
                          ))}
                        </ol>
                        {preset.guide.link && (
                          <Link onClick={() => api.openExternalUrl(preset.guide!.link!.url)}>
                            {preset.guide.link.label} <Open16Regular style={{ verticalAlign: "middle" }} />
                          </Link>
                        )}
                      </div>
                    )}

                    <Field label="E-Mail-Adresse" required>
                      <Input
                        type="email"
                        value={email}
                        disabled={!!editAccount}
                        onChange={(_, d) => onEmailChange(d.value)}
                        placeholder="name@example.de"
                        contentBefore={<Mail20Regular />}
                        autoFocus={!editAccount}
                      />
                    </Field>
                    {discovery && (
                      <div className={`xc-discovery ${discovery.ok ? "" : "warn"}`} role="status">
                        {discovery.searching && <Spinner size="extra-tiny" />}
                        <Text size={200}>{discovery.text}</Text>
                      </div>
                    )}
                    <Field label="Dein Name" hint="So sehen Empfänger dich als Absender.">
                      <Input value={name} onChange={(_, d) => setName(d.value)} placeholder="Erika Mustermann" />
                    </Field>
                    <Field
                      label={preset.guide?.required && /App|app/.test(preset.guide.title) ? "App-Passwort" : "Passwort"}
                      required
                      hint={editAccount ? "Zum Speichern das Passwort erneut eingeben." : undefined}
                    >
                      <Input
                        type={showPassword ? "text" : "password"}
                        value={password}
                        onChange={(_, d) => setPassword(d.value)}
                        autoFocus={!!editAccount}
                        contentAfter={
                          <Button
                            appearance="transparent"
                            size="small"
                            icon={showPassword ? <EyeOff20Regular /> : <Eye20Regular />}
                            aria-label={showPassword ? "Passwort verbergen" : "Passwort anzeigen"}
                            onClick={() => setShowPassword((v) => !v)}
                          />
                        }
                      />
                    </Field>

                    <Button
                      appearance="transparent"
                      icon={advanced ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                      onClick={() => setAdvanced((v) => !v)}
                      style={{ alignSelf: "flex-start", paddingLeft: 0 }}
                    >
                      Servereinstellungen {preset.id !== OTHER_PROVIDER.id ? `(${preset.name})` : ""}
                    </Button>
                    {advanced && (
                      <div className="xc-advanced">
                        <Field label="Benutzername" hint="Meist die E-Mail-Adresse.">
                          <Input
                            value={username}
                            onChange={(_, d) => {
                              setUsername(d.value);
                              setUsernameTouched(true);
                            }}
                          />
                        </Field>
                        <ServerFields
                          label="Posteingang (IMAP)"
                          value={imap}
                          onChange={(v) => {
                            setImap(v);
                            setServersTouched(true);
                          }}
                        />
                        <ServerFields
                          label="Postausgang (SMTP)"
                          value={smtp}
                          onChange={(v) => {
                            setSmtp(v);
                            setServersTouched(true);
                          }}
                        />
                      </div>
                    )}

                    {result && (
                      <MessageBar intent={testOk ? "success" : "error"}>
                        <MessageBarBody>
                          <MessageBarTitle>{testOk ? "Verbindung klappt" : "Verbindung fehlgeschlagen"}</MessageBarTitle>
                          {testOk ? (
                            <>
                              Posteingang und Postausgang akzeptieren die Anmeldung.
                              {result.folders.sent ? "" : " Einen Gesendet-Ordner legt XCMail bei Bedarf an."}
                            </>
                          ) : (
                            <>
                              {result.imapError && <div>Posteingang: {result.imapError}</div>}
                              {result.smtpError && <div>Postausgang: {result.smtpError}</div>}
                            </>
                          )}
                        </MessageBarBody>
                      </MessageBar>
                    )}
                    {error && (
                      <MessageBar intent="error">
                        <MessageBarBody style={{ whiteSpace: "pre-line" }}>{error}</MessageBarBody>
                      </MessageBar>
                    )}
                    <Text size={200} className="xc-setting-desc">
                      Das Passwort wird verschlüsselt nur auf diesem PC gespeichert und nur an die Server deines
                      Anbieters gesendet.
                    </Text>
                  </>
                )}
              </div>
            )}
          </DialogContent>
          <DialogActions>
            {step === "form" && !editAccount && (
              <Button icon={<ArrowLeft20Regular />} onClick={() => setStep("choose")} disabled={busy !== null} style={{ marginRight: "auto" }}>
                Zurück
              </Button>
            )}
            <Button onClick={onClose} disabled={busy !== null}>
              Abbrechen
            </Button>
            {step === "form" && !preset.unsupported && (
              <>
                <Button onClick={test} disabled={!formReady || busy !== null}>
                  {busy === "test" ? <Spinner size="tiny" label="Teste…" /> : "Verbindung testen"}
                </Button>
                <Button appearance="primary" onClick={add} disabled={!formReady || busy !== null}>
                  {busy === "add" ? <Spinner size="tiny" label="Verbinde…" /> : editAccount ? "Speichern" : "Konto hinzufügen"}
                </Button>
              </>
            )}
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
