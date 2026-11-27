import { useEffect, useMemo, useRef, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Spinner,
  Switch,
  Tab,
  TabList,
  Text,
} from "@fluentui/react-components";
import { Checkmark20Regular, Copy20Regular, Save20Regular } from "@fluentui/react-icons";
import { save } from "@tauri-apps/plugin-dialog";
import { api, formatFileSize, MailMessage, RawMessageResult } from "../api/tauri";
import { errorText, useNotify } from "./Notifications";

type SourceTab = "mime" | "html" | "text";

interface Props {
  message: MailMessage;
  onClose: () => void;
}

/**
 * "Original anzeigen": raw RFC 822 source, decoded HTML part and text part of a received
 * mail. Everything is shown as plain text — the source is untrusted and never rendered.
 */
export function RawSourceDialog({ message, onClose }: Props) {
  const notify = useNotify();
  const [tab, setTab] = useState<SourceTab>("mime");
  const [wrap, setWrap] = useState(false);
  const [raw, setRaw] = useState<RawMessageResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [copied, setCopied] = useState(false);
  const [saving, setSaving] = useState(false);
  const copiedTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError("");
    api
      .getRawMessage(message.accountId, message.id)
      .then((res) => {
        if (!cancelled) setRaw(res);
      })
      .catch((e) => {
        if (!cancelled) setLoadError(errorText(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [message.accountId, message.id, reloadTick]);

  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);

  const headers = useMemo(() => (raw ? summarizeHeaders(parseHeaderBlock(raw.source)) : []), [raw]);

  const activeText = tab === "mime" ? (raw?.source ?? "") : tab === "html" ? message.bodyHtml : message.bodyText;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(activeText);
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1500);
    } catch (e) {
      notify({ intent: "error", title: "Kopieren fehlgeschlagen", body: errorText(e) });
    }
  };

  const saveAsEml = async () => {
    try {
      const path = await save({
        title: "Als .eml speichern",
        defaultPath: `${safeFileName(message.subject)}.eml`,
        filters: [
          { name: "E-Mail-Datei (.eml)", extensions: ["eml"] },
          { name: "Textdatei (.txt)", extensions: ["txt"] },
        ],
      });
      if (!path) return;
      setSaving(true);
      await api.saveRawMessage(message.accountId, message.id, path);
      notify({ intent: "success", title: "Als .eml gespeichert", body: path });
    } catch (e) {
      notify({ intent: "error", title: "Speichern fehlgeschlagen", body: errorText(e) });
    } finally {
      setSaving(false);
    }
  };

  const subtitle = [message.subject || "(kein Betreff)", message.fromRaw || message.fromEmail]
    .filter(Boolean)
    .join(" · ");

  let body: React.ReactNode;
  if (tab === "mime") {
    if (loading) {
      body = (
        <div className="raw-source-status">
          <Spinner size="small" label="Quelltext wird geladen…" />
        </div>
      );
    } else if (loadError) {
      body = (
        <MessageBar intent="error">
          <MessageBarBody>Der Quelltext konnte nicht geladen werden: {loadError}</MessageBarBody>
          <MessageBarActions>
            <Button size="small" onClick={() => setReloadTick((t) => t + 1)}>
              Erneut versuchen
            </Button>
          </MessageBarActions>
        </MessageBar>
      );
    } else {
      body = <SourceText text={raw?.source ?? ""} wrap={wrap} label="Original (MIME)" />;
    }
  } else if (tab === "html") {
    body = message.bodyHtml ? (
      <SourceText text={message.bodyHtml} wrap={wrap} label="HTML-Teil" />
    ) : (
      <div className="raw-source-status">
        <Text>Diese E-Mail hat keinen HTML-Teil.</Text>
      </div>
    );
  } else {
    body = message.bodyText ? (
      <SourceText text={message.bodyText} wrap={wrap} label="Textteil" />
    ) : (
      <div className="raw-source-status">
        <Text>Diese E-Mail hat keinen Textteil.</Text>
      </div>
    );
  }

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className="raw-source-surface">
        <DialogBody className="raw-source-body">
          <DialogTitle>
            Original der E-Mail
            <Text as="span" block size={200} weight="regular" className="raw-source-subtitle" truncate wrap={false} title={subtitle}>
              {subtitle}
            </Text>
          </DialogTitle>

          <DialogContent className="raw-source-content">
            {headers.length > 0 && (
              <dl className="raw-source-headers" aria-label="Kopfzeilen">
                {headers.map(([name, value, full]) => (
                  <div key={name} className="raw-source-header-row">
                    <dt>{name}</dt>
                    <dd title={full}>{value}</dd>
                  </div>
                ))}
              </dl>
            )}

            {tab === "mime" && raw?.truncated && (
              <MessageBar intent="warning">
                <MessageBarBody>
                  Gekürzt: angezeigt werden die ersten 2 MB von {formatMegabytes(raw.totalBytes)} MB — zum
                  vollständigen Quelltext „Als .eml speichern“
                </MessageBarBody>
              </MessageBar>
            )}

            <div className="raw-source-toolbar">
              <TabList selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as SourceTab)} size="small">
                <Tab value="mime">Original (MIME)</Tab>
                <Tab value="html">HTML</Tab>
                <Tab value="text">Text</Tab>
              </TabList>
              <div className="raw-source-toolbar-end">
                {tab === "mime" && raw && (
                  <Text size={200} className="raw-source-size">
                    {formatFileSize(raw.totalBytes)}
                  </Text>
                )}
                <Switch label="Zeilen umbrechen" checked={wrap} onChange={(_, d) => setWrap(d.checked)} />
              </div>
            </div>

            {body}
          </DialogContent>

          <DialogActions>
            <Button
              appearance="secondary"
              icon={copied ? <Checkmark20Regular /> : <Copy20Regular />}
              disabled={!activeText}
              onClick={copy}
            >
              {copied ? "Kopiert" : "Kopieren"}
            </Button>
            <Button
              appearance="secondary"
              icon={saving ? <Spinner size="tiny" /> : <Save20Regular />}
              disabled={saving}
              onClick={saveAsEml}
            >
              Als .eml speichern
            </Button>
            <Button appearance="primary" onClick={onClose}>
              Schließen
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Untrusted text as text: React escapes it, nothing is parsed as HTML. */
function SourceText({ text, wrap, label }: { text: string; wrap: boolean; label: string }) {
  return (
    <pre className={`raw-source-pre${wrap ? " wrap" : ""}`} tabIndex={0} aria-label={label}>
      {text}
    </pre>
  );
}

function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toLocaleString("de-DE", { maximumFractionDigits: 1 });
}

/** Subject as a Windows file name for the save dialog. */
function safeFileName(subject: string): string {
  const cleaned = subject
    .replace(/[‎‏‪-‮⁦-⁩]/g, "")
    // eslint-disable-next-line no-control-regex
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 100)
    .replace(/[. ]+$/, "");
  if (!cleaned || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(cleaned)) return "E-Mail";
  return cleaned;
}

/**
 * The header block of a raw message: "Name: value" lines up to the first empty line, with
 * folded continuation lines (starting with space or tab) joined to their header.
 */
export function parseHeaderBlock(source: string): [string, string][] {
  const headers: [string, string][] = [];
  for (const line of source.split(/\r?\n/)) {
    if (line === "") break;
    if (/^[ \t]/.test(line)) {
      if (headers.length > 0) headers[headers.length - 1][1] += " " + line.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  return headers;
}

/** [label, shown value, full value for the tooltip] for the compact header table. */
function summarizeHeaders(headers: [string, string][]): [string, string, string][] {
  const first = (name: string) => headers.find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];
  const rows: [string, string, string][] = [];

  for (const [name, decode] of [
    ["From", true],
    ["To", true],
    ["Cc", true],
    ["Date", false],
    ["Subject", true],
    ["Message-ID", false],
    ["Return-Path", false],
  ] as const) {
    const value = first(name);
    if (value === undefined) continue;
    const shown = decode ? decodeEncodedWords(value) : value;
    rows.push([name, shown, value]);
  }

  const auth = first("Authentication-Results");
  if (auth === undefined) {
    rows.push(["Authentication-Results", "nicht vorhanden", ""]);
  } else {
    const results = [...auth.matchAll(/\b(spf|dkim|dmarc|arc)=([a-z]+)/gi)].map((m) => `${m[1]}=${m[2]}`);
    const unique = [...new Set(results.map((r) => r.toLowerCase()))];
    rows.push(["Authentication-Results", unique.length > 0 ? unique.join(", ") : auth, auth]);
  }

  const spf = first("Received-SPF");
  rows.push(["Received-SPF", spf ?? "nicht vorhanden", spf ?? ""]);

  const dkim = headers.filter(([n]) => n.toLowerCase() === "dkim-signature").map(([, v]) => v);
  if (dkim.length === 0) {
    rows.push(["DKIM-Signature", "nicht vorhanden", ""]);
  } else {
    const domains = dkim.map((v) => /(?:^|;)\s*d=([^;\s]+)/i.exec(v)?.[1]).filter(Boolean);
    const detail = domains.length > 0 ? ` (d=${[...new Set(domains)].join(", d=")})` : "";
    rows.push(["DKIM-Signature", `vorhanden${dkim.length > 1 ? ` (${dkim.length}×)` : ""}${detail}`, dkim.join("\n\n")]);
  }
  return rows;
}

/** Decodes RFC 2047 encoded words (=?charset?B|Q?…?=); undecodable words stay as they are. */
function decodeEncodedWords(value: string): string {
  // Whitespace between two adjacent encoded words is not part of the text.
  const joined = value.replace(/(\?=)\s+(=\?)/g, "$1$2");
  return joined.replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, (word, charset: string, enc: string, text: string) => {
    try {
      let bytes: Uint8Array;
      if (enc.toUpperCase() === "B") {
        const bin = atob(text);
        bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      } else {
        const out: number[] = [];
        const s = text.replace(/_/g, " ");
        for (let i = 0; i < s.length; i++) {
          if (s[i] === "=" && /^[0-9A-Fa-f]{2}$/.test(s.slice(i + 1, i + 3))) {
            out.push(parseInt(s.slice(i + 1, i + 3), 16));
            i += 2;
          } else {
            out.push(s.charCodeAt(i) & 0xff);
          }
        }
        bytes = Uint8Array.from(out);
      }
      // RFC 2231 language suffix: "utf-8*de".
      return new TextDecoder(charset.split("*")[0]).decode(bytes);
    } catch {
      return word;
    }
  });
}
