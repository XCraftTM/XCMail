import { useState } from "react";
import {
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Dropdown,
  Field,
  Input,
  Option,
  Textarea,
} from "@fluentui/react-components";
import { CODE_LANGUAGES } from "../compose/snippets";

const LAST_LANG_KEY = "xcmail.codeLanguage.v1";

/** Code block: language (for syntax highlighting) and the code itself. */
export function CodeBlockDialog({
  initialCode,
  onInsert,
  onClose,
}: {
  initialCode: string;
  onInsert: (code: string, language: string) => void;
  onClose: () => void;
}) {
  const [code, setCode] = useState(initialCode);
  const [language, setLanguage] = useState(() => {
    try {
      return localStorage.getItem(LAST_LANG_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const label = CODE_LANGUAGES.find(([id]) => id === language)?.[1] ?? language;

  const submit = () => {
    try {
      localStorage.setItem(LAST_LANG_KEY, language);
    } catch {}
    onInsert(code, language);
  };

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 720, width: "90vw" }}>
        <DialogBody>
          <DialogTitle>Code-Block einfügen</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Field label="Sprache (für die Syntax-Hervorhebung)">
              <Dropdown
                value={label}
                selectedOptions={[language]}
                onOptionSelect={(_, d) => setLanguage(d.optionValue ?? "")}
              >
                {CODE_LANGUAGES.map(([id, name]) => (
                  <Option key={id || "none"} value={id}>
                    {name}
                  </Option>
                ))}
              </Dropdown>
            </Field>
            <Field label="Code">
              <Textarea
                value={code}
                onChange={(_, d) => setCode(d.value)}
                resize="vertical"
                textarea={{
                  style: { fontFamily: "Consolas, 'Cascadia Mono', monospace", fontSize: 13, minHeight: 220, tabSize: 2 },
                  spellCheck: false,
                  onKeyDown: (e) => {
                    if (e.key === "Tab" && !e.shiftKey) {
                      e.preventDefault();
                      document.execCommand("insertText", false, "  ");
                    } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      e.stopPropagation();
                      if (code.trim()) submit();
                    }
                  },
                }}
                autoFocus
              />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Abbrechen</Button>
            <Button appearance="primary" disabled={!code.trim()} onClick={submit}>
              Einfügen
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

/** Link or "button" (a styled link that works in mail clients). */
export function LinkDialog({
  initialText,
  asButtonDefault,
  onInsert,
  onClose,
}: {
  initialText: string;
  asButtonDefault: boolean;
  onInsert: (text: string, url: string, asButton: boolean) => void;
  onClose: () => void;
}) {
  const looksLikeUrl = /^(https?:\/\/|mailto:)/i.test(initialText.trim());
  const [text, setText] = useState(looksLikeUrl ? "" : initialText);
  const [url, setUrl] = useState(looksLikeUrl ? initialText.trim() : "https://");
  const [asButton, setAsButton] = useState(asButtonDefault);
  const validUrl = /^(https?:\/\/[^\s]+|mailto:[^\s]+)$/i.test(url.trim());

  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface style={{ maxWidth: 480 }}>
        <DialogBody>
          <DialogTitle>{asButton ? "Button einfügen" : "Link einfügen"}</DialogTitle>
          <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Field label="Text">
              <Input value={text} onChange={(_, d) => setText(d.value)} placeholder="z. B. Zum Angebot" autoFocus={!looksLikeUrl} />
            </Field>
            <Field
              label="Adresse"
              validationState={url.trim() && url !== "https://" && !validUrl ? "error" : "none"}
              validationMessage={url.trim() && url !== "https://" && !validUrl ? "Bitte eine http(s)- oder mailto-Adresse angeben." : undefined}
            >
              <Input value={url} onChange={(_, d) => setUrl(d.value)} />
            </Field>
            <Checkbox label="Als Button darstellen" checked={asButton} onChange={(_, d) => setAsButton(Boolean(d.checked))} />
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>Abbrechen</Button>
            <Button appearance="primary" disabled={!validUrl} onClick={() => onInsert(text, url.trim(), asButton)}>
              Einfügen
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}
