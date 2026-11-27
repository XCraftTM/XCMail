import { useEffect, useRef, useState } from "react";
import { Button, Dropdown, Input, Option, Text, Tooltip } from "@fluentui/react-components";
import {
  Attach20Regular,
  Delete20Regular,
  Dismiss16Regular,
  Save20Regular,
  Send20Regular,
  TextBold20Regular,
  TextBulletListLtr20Regular,
  TextItalic20Regular,
  TextUnderline20Regular,
} from "@fluentui/react-icons";
import { open } from "@tauri-apps/plugin-dialog";
import { Account, api } from "../api/tauri";
import { EmailChipInput } from "./EmailChipInput";

export interface ComposeDraftTab {
  id: string;
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  attachments: string[];
  inReplyTo?: string | null;
  references?: string | null;
  threadId?: string | null;
}

interface Props {
  tab: ComposeDraftTab;
  accounts: Account[];
  onChange: (updated: ComposeDraftTab) => void;
  onSent: (tabId: string) => void;
  onSavedDraft: (tabId: string) => void;
  onDiscard: (tabId: string) => void;
}

export function ComposePane({ tab, accounts, onChange, onSent, onSavedDraft, onDiscard }: Props) {
  const [showCcBcc, setShowCcBcc] = useState(tab.cc.length > 0 || tab.bcc.length > 0);
  const [sending, setSending] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [error, setError] = useState("");
  const [fmt, setFmt] = useState({ bold: false, italic: false, underline: false, list: false });
  const editorRef = useRef<HTMLDivElement>(null);
  const lastTabIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (lastTabIdRef.current !== tab.id && editorRef.current) {
      lastTabIdRef.current = tab.id;
      if (tab.bodyHtml) editorRef.current.innerHTML = tab.bodyHtml;
      else editorRef.current.innerText = tab.bodyText;
    }
  }, [tab.id]);

  const refreshFormatState = () => {
    const sel = document.getSelection();
    if (!sel || !editorRef.current || !editorRef.current.contains(sel.anchorNode)) return;
    try {
      setFmt({
        bold: document.queryCommandState("bold"),
        italic: document.queryCommandState("italic"),
        underline: document.queryCommandState("underline"),
        list: document.queryCommandState("insertUnorderedList"),
      });
    } catch {}
  };

  useEffect(() => {
    document.addEventListener("selectionchange", refreshFormatState);
    return () => document.removeEventListener("selectionchange", refreshFormatState);
  }, []);

  const syncBody = () => {
    if (!editorRef.current) return;
    onChange({
      ...tab,
      bodyText: editorRef.current.innerText,
      bodyHtml: editorRef.current.innerHTML,
    });
    refreshFormatState();
  };

  const pickAttachments = async () => {
    const selected = await open({ multiple: true, title: "Dateien anhängen" });
    if (!selected) return;
    const files = Array.isArray(selected) ? selected : [selected];
    onChange({
      ...tab,
      attachments: Array.from(new Set([...tab.attachments, ...files])),
    });
  };

  const execFmt = (cmd: string) => {
    editorRef.current?.focus();
    document.execCommand(cmd, false);
    syncBody();
    refreshFormatState();
  };

  const buildRequest = () => ({
    accountId: tab.accountId,
    to: tab.to.join(", "),
    cc: tab.cc.length > 0 ? tab.cc.join(", ") : null,
    bcc: tab.bcc.length > 0 ? tab.bcc.join(", ") : null,
    subject: tab.subject.trim(),
    bodyText: editorRef.current?.innerText ?? tab.bodyText,
    bodyHtml: editorRef.current?.innerHTML ?? tab.bodyHtml,
    attachmentPaths: tab.attachments,
    inReplyTo: tab.inReplyTo ?? null,
    references: tab.references ?? null,
    threadId: tab.threadId ?? null,
  });

  const handleSend = async () => {
    if (tab.to.length === 0 && tab.cc.length === 0 && tab.bcc.length === 0) {
      setError("Bitte mindestens einen Empfänger angeben.");
      return;
    }
    setSending(true);
    setError("");
    try {
      await api.sendMail(buildRequest());
      onSent(tab.id);
    } catch (e) {
      setError(String(e));
    } finally {
      setSending(false);
    }
  };

  const handleSaveDraft = async () => {
    setSavingDraft(true);
    setError("");
    try {
      await api.saveGmailDraft(buildRequest());
      onSavedDraft(tab.id);
    } catch (e) {
      setError(String(e));
    } finally {
      setSavingDraft(false);
    }
  };

  const activeAcc = accounts.find((a) => a.id === tab.accountId) ?? accounts[0];

  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", minHeight: 0, background: "var(--colorNeutralBackground1)" }}>
      {/* Top Compose Action Bar */}
      <div className="reading-toolbar" style={{ gap: 6 }}>
        <Button appearance="primary" icon={<Send20Regular />} disabled={sending} onClick={handleSend}>
          {sending ? "Sende..." : "Senden"}
        </Button>

        <Tooltip content="Als Entwurf in Gmail speichern" relationship="label">
          <Button appearance="subtle" icon={<Save20Regular />} disabled={savingDraft} onClick={handleSaveDraft}>
            {savingDraft ? "Speichere..." : "Entwurf"}
          </Button>
        </Tooltip>

        {accounts.length > 1 && (
          <Dropdown
            size="small"
            value={activeAcc ? `Von: ${activeAcc.email}` : ""}
            onOptionSelect={(_, d) => {
              if (d.optionValue) onChange({ ...tab, accountId: d.optionValue });
            }}
            style={{ minWidth: 200 }}
          >
            {accounts.map((a) => (
              <Option key={a.id} value={a.id}>
                {a.email}
              </Option>
            ))}
          </Dropdown>
        )}

        <div className="toolbar-divider" />

        <Tooltip content="Fett (Strg+B)" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            className={fmt.bold ? "fmt-btn-active" : undefined}
            icon={<TextBold20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFmt("bold")}
          />
        </Tooltip>
        <Tooltip content="Kursiv (Strg+I)" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            className={fmt.italic ? "fmt-btn-active" : undefined}
            icon={<TextItalic20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFmt("italic")}
          />
        </Tooltip>
        <Tooltip content="Unterstrichen (Strg+U)" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            className={fmt.underline ? "fmt-btn-active" : undefined}
            icon={<TextUnderline20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFmt("underline")}
          />
        </Tooltip>
        <Tooltip content="Aufzählungsliste" relationship="label">
          <Button
            appearance="subtle"
            size="small"
            className={fmt.list ? "fmt-btn-active" : undefined}
            icon={<TextBulletListLtr20Regular />}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => execFmt("insertUnorderedList")}
          />
        </Tooltip>
        <Button appearance="subtle" size="small" icon={<Attach20Regular />} onClick={pickAttachments}>
          Anhängen
        </Button>

        <div style={{ marginLeft: "auto" }}>
          <Button appearance="subtle" icon={<Delete20Regular />} onClick={() => onDiscard(tab.id)}>
            Verwerfen
          </Button>
        </div>
      </div>

      {/* Compose Fields */}
      <div style={{ padding: "14px 20px", display: "flex", flexDirection: "column", gap: 10, flex: 1, minHeight: 0, overflowY: "auto" }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
          <Text size={300} style={{ width: 42, paddingTop: 7, opacity: 0.72, flexShrink: 0 }}>
            An
          </Text>
          <EmailChipInput
            accountId={tab.accountId}
            values={tab.to}
            onChange={(to) => onChange({ ...tab, to })}
            placeholder="Empfänger eingeben (Space / Enter / Komma)..."
          />
          <Button appearance="subtle" size="small" onClick={() => setShowCcBcc((v) => !v)} style={{ marginTop: 3 }}>
            Cc/Bcc
          </Button>
        </div>

        {showCcBcc && (
          <>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <Text size={300} style={{ width: 42, paddingTop: 7, opacity: 0.72, flexShrink: 0 }}>
                Cc
              </Text>
              <EmailChipInput
                accountId={tab.accountId}
                values={tab.cc}
                onChange={(cc) => onChange({ ...tab, cc })}
                placeholder="Cc hinzufügen..."
              />
            </div>
            <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
              <Text size={300} style={{ width: 42, paddingTop: 7, opacity: 0.72, flexShrink: 0 }}>
                Bcc
              </Text>
              <EmailChipInput
                accountId={tab.accountId}
                values={tab.bcc}
                onChange={(bcc) => onChange({ ...tab, bcc })}
                placeholder="Bcc hinzufügen..."
              />
            </div>
          </>
        )}

        <Input
          placeholder="Betreff hinzufügen"
          value={tab.subject}
          onChange={(_, d) => onChange({ ...tab, subject: d.value })}
          appearance="underline"
          style={{ fontSize: 16, fontWeight: 600 }}
        />

        {tab.attachments.length > 0 && (
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {tab.attachments.map((p) => (
              <div
                key={p}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "4px 8px",
                  borderRadius: 6,
                  border: "1px solid var(--colorNeutralStroke2)",
                  fontSize: 12,
                }}
              >
                <span>{p.split(/[\\/]/).pop()}</span>
                <button
                  type="button"
                  onClick={() => onChange({ ...tab, attachments: tab.attachments.filter((x) => x !== p) })}
                  style={{ background: "transparent", border: "none", cursor: "pointer", color: "inherit", display: "flex" }}
                >
                  <Dismiss16Regular />
                </button>
              </div>
            ))}
          </div>
        )}

        {error && (
          <Text size={200} style={{ color: "var(--colorPaletteRedForeground1)" }}>
            {error}
          </Text>
        )}

        <div
          ref={editorRef}
          contentEditable
          onInput={syncBody}
          onKeyUp={refreshFormatState}
          onMouseUp={refreshFormatState}
          style={{
            flex: 1,
            minHeight: 280,
            padding: "12px 4px",
            outline: "none",
            lineHeight: 1.6,
            fontSize: 14,
          }}
        />
      </div>
    </div>
  );
}
