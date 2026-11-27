import { useEffect, useRef, useState } from "react";
import { Text } from "@fluentui/react-components";
import { Dismiss12Regular } from "@fluentui/react-icons";
import { api, Contact } from "../api/tauri";

interface Props {
  accountId: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}

export function EmailChipInput({ accountId, values, onChange, placeholder }: Props) {
  const [draft, setDraft] = useState("");
  const [insertIndex, setInsertIndex] = useState(values.length);
  const [suggestions, setSuggestions] = useState<Contact[]>([]);
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (insertIndex > values.length) setInsertIndex(values.length);
  }, [values.length]);

  const focusInput = (cursorAtEnd = true) => {
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (!el) return;
      el.focus();
      if (cursorAtEnd) {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  };

  const commitText = (raw: string, atIndex = insertIndex) => {
    const tokens = raw
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (tokens.length === 0) {
      setDraft("");
      setSuggestions([]);
      return;
    }
    const next = [...values];
    next.splice(atIndex, 0, ...tokens);
    onChange(next);
    setDraft("");
    setInsertIndex(atIndex + tokens.length);
    setSuggestions([]);
  };

  const handleInputChange = async (val: string) => {
    // Auto-commit if user pasted or typed a delimiter
    if (/[\s,;]$/.test(val) && val.trim().length > 0) {
      commitText(val);
      return;
    }
    setDraft(val);
    if (!accountId || val.trim().length < 2) {
      setSuggestions([]);
      return;
    }
    try {
      const hits = await api.searchContacts(accountId, val.trim(), 6);
      setSuggestions(hits.filter((c) => c.primaryEmail));
    } catch {
      setSuggestions([]);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const selStart = el.selectionStart ?? 0;
    const selEnd = el.selectionEnd ?? 0;

    if (e.key === "Enter" || e.key === "," || e.key === ";" || e.key === " " || e.key === "Tab") {
      if (draft.trim().length > 0) {
        e.preventDefault();
        commitText(draft);
      } else if (e.key === "Enter" || e.key === "," || e.key === ";") {
        e.preventDefault();
      }
      return;
    }

    if (e.key === "Backspace" && draft.length === 0 && insertIndex > 0) {
      e.preventDefault();
      const prevIdx = insertIndex - 1;
      const targetVal = values[prevIdx];
      const next = [...values];
      next.splice(prevIdx, 1);
      onChange(next);
      setInsertIndex(prevIdx);
      setDraft(targetVal);
      focusInput(true);
      return;
    }

    if (e.key === "ArrowLeft" && selStart === 0 && selEnd === 0 && insertIndex > 0) {
      e.preventDefault();
      if (draft.trim().length > 0) {
        const idx = insertIndex;
        commitText(draft, idx);
        setInsertIndex(idx);
      } else {
        setInsertIndex((i) => Math.max(0, i - 1));
      }
      focusInput(false);
      return;
    }

    if (e.key === "ArrowRight" && selStart === draft.length && selEnd === draft.length && insertIndex < values.length) {
      e.preventDefault();
      if (draft.trim().length > 0) {
        const idx = insertIndex;
        commitText(draft, idx);
        setInsertIndex(idx + 1);
      } else {
        setInsertIndex((i) => Math.min(values.length, i + 1));
      }
      focusInput(true);
    }
  };

  const editChipInPlace = (idx: number) => {
    let baseValues = [...values];
    let adjustedIdx = idx;

    if (draft.trim().length > 0) {
      const tokens = draft
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      baseValues.splice(insertIndex, 0, ...tokens);
      if (insertIndex <= idx) adjustedIdx += tokens.length;
    }

    const chipVal = baseValues[adjustedIdx];
    baseValues.splice(adjustedIdx, 1);
    onChange(baseValues);
    setInsertIndex(adjustedIdx);
    setDraft(chipVal);
    setSuggestions([]);
    focusInput(true);
  };

  const removeChip = (idx: number) => {
    const next = [...values];
    next.splice(idx, 1);
    onChange(next);
    if (insertIndex > idx) setInsertIndex(insertIndex - 1);
    focusInput(true);
  };

  const applySuggestion = (c: Contact) => {
    commitText(c.primaryEmail, insertIndex);
    focusInput(true);
  };

  const renderInput = () => (
    <input
      key="__chip-input__"
      ref={inputRef}
      className="chip-inline-input"
      value={draft}
      placeholder={values.length === 0 ? placeholder : ""}
      size={Math.max(draft.length + 2, values.length === 0 ? 22 : 2)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setTimeout(() => {
          setFocused(false);
          if (draft.trim().length > 0) commitText(draft);
          setSuggestions([]);
        }, 160);
      }}
      onChange={(e) => handleInputChange(e.target.value)}
      onKeyDown={handleKeyDown}
    />
  );

  const elements: React.ReactNode[] = [];
  for (let i = 0; i <= values.length; i++) {
    if (i === insertIndex) {
      elements.push(renderInput());
    }
    if (i < values.length) {
      const email = values[i];
      const idx = i;
      elements.push(
        <span
          key={`${email}-${idx}`}
          className="email-chip"
          title="Klicken zum Bearbeiten"
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => {
            e.stopPropagation();
            editChipInPlace(idx);
          }}
        >
          <span>{email}</span>
          <button
            type="button"
            className="email-chip-remove"
            title="Entfernen"
            onClick={(e) => {
              e.stopPropagation();
              removeChip(idx);
            }}
          >
            <Dismiss12Regular />
          </button>
        </span>
      );
    }
  }

  return (
    <div style={{ position: "relative", flex: 1, minWidth: 0 }}>
      <div
        className={`chip-input-box ${focused ? "focused" : ""}`}
        onClick={(e) => {
          if (e.target === e.currentTarget) {
            if (draft.trim().length > 0) {
              commitText(draft, insertIndex);
            } else {
              setInsertIndex(values.length);
            }
            focusInput(true);
          }
        }}
      >
        {elements}
      </div>

      {suggestions.length > 0 && (
        <div
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: "100%",
            marginTop: 4,
            zIndex: 50,
            border: "1px solid var(--colorNeutralStroke1)",
            borderRadius: 8,
            background: "var(--colorNeutralBackground1)",
            boxShadow: "0 8px 24px rgba(0,0,0,0.3)",
            overflow: "hidden",
          }}
        >
          {suggestions.map((c) => (
            <button
              key={c.resourceName}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applySuggestion(c);
              }}
              style={{
                display: "flex",
                justifyContent: "space-between",
                width: "100%",
                padding: "8px 12px",
                border: "none",
                background: "transparent",
                color: "var(--colorNeutralForeground1)",
                cursor: "pointer",
                textAlign: "left",
              }}
            >
              <Text weight="semibold" size={300}>
                {c.displayName}
              </Text>
              <Text size={200} style={{ opacity: 0.7 }}>
                {c.primaryEmail}
              </Text>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
