import { useEffect, useId, useRef, useState } from "react";
import { Text } from "@fluentui/react-components";
import { Dismiss12Regular } from "@fluentui/react-icons";
import { api, Contact } from "../api/tauri";
import { composeText } from "../i18n/messages/compose";

interface Props {
  accountId: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder?: string;
}

/**
 * Splits a recipient string into individual addresses while keeping `"Display Name" <a@b.de>`
 * and `Max Mustermann <a@b.de>` intact. Bare whitespace-separated emails still split on space.
 */
function splitRecipientTokens(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const hasQuotedOrAngle = trimmed.includes("<") || trimmed.includes('"');
  if (!hasQuotedOrAngle) {
    return trimmed
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const out: string[] = [];
  let start = 0;
  let inQuotes = false;
  let escaped = false;
  let angle = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inQuotes) {
      escaped = true;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === "<" && !inQuotes) {
      angle += 1;
    } else if (ch === ">" && !inQuotes) {
      angle = Math.max(0, angle - 1);
    } else if ((ch === "," || ch === ";") && !inQuotes && angle === 0) {
      const part = trimmed.slice(start, i).trim();
      if (part) out.push(part);
      start = i + 1;
    }
  }
  const tail = trimmed.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

export function EmailChipInput({ accountId, values, onChange, placeholder }: Props) {
  const t = composeText.use();
  const [draft, setDraft] = useState("");
  const [insertIndex, setInsertIndex] = useState(values.length);
  const [suggestions, setSuggestions] = useState<Contact[]>([]);
  const [focused, setFocused] = useState(false);
  // Highlighted suggestion for keyboard selection (-1 = none).
  const [activeSuggestion, setActiveSuggestion] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();
  // Contact search is debounced, and every new keystroke / commit invalidates older
  // requests, so a slow earlier result can't overwrite newer ones or reopen the list.
  const searchSeqRef = useRef(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelSearch = () => {
    searchSeqRef.current += 1;
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchTimerRef.current = null;
  };

  const closeSuggestions = () => {
    cancelSearch();
    setSuggestions([]);
    setActiveSuggestion(-1);
  };

  useEffect(() => () => cancelSearch(), []);

  useEffect(() => {
    closeSuggestions();
  }, [accountId]);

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
    const tokens = splitRecipientTokens(raw);
    if (tokens.length === 0) {
      setDraft("");
      closeSuggestions();
      return 0;
    }
    const next = [...values];
    next.splice(atIndex, 0, ...tokens);
    onChange(next);
    setDraft("");
    setInsertIndex(atIndex + tokens.length);
    closeSuggestions();
    return tokens.length;
  };

  const handleInputChange = (val: string) => {
    const trimmed = val.trim();
    // Auto-commit on `,` / `;` outside quotes/angle brackets, or on trailing space after a bare address.
    const endsCommaOrSemi = /[,;]$/.test(val) && !val.includes('"') && !val.includes("<");
    const endsSpaceAfterEmail = /\s$/.test(val) && trimmed.includes("@") && !trimmed.includes("<") && !trimmed.includes('"');
    if (trimmed.length > 0 && (endsCommaOrSemi || endsSpaceAfterEmail)) {
      commitText(val);
      return;
    }
    setDraft(val);
    cancelSearch();
    const query = trimmed;
    if (!accountId || query.length < 2) {
      setSuggestions([]);
      setActiveSuggestion(-1);
      return;
    }
    const seq = searchSeqRef.current;
    searchTimerRef.current = setTimeout(async () => {
      try {
        const hits = await api.searchContacts(accountId, query, 6);
        if (seq !== searchSeqRef.current) return;
        setSuggestions(hits.filter((c) => c.primaryEmail));
        setActiveSuggestion(-1);
      } catch {
        if (seq === searchSeqRef.current) setSuggestions([]);
      }
    }, 180);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const selStart = el.selectionStart ?? 0;
    const selEnd = el.selectionEnd ?? 0;

    // Keyboard navigation in the contact suggestions.
    if (suggestions.length > 0) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const delta = e.key === "ArrowDown" ? 1 : -1;
        setActiveSuggestion((i) => {
          if (i < 0) return delta > 0 ? 0 : suggestions.length - 1;
          return (i + delta + suggestions.length) % suggestions.length;
        });
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        closeSuggestions();
        return;
      }
      if ((e.key === "Enter" || e.key === "Tab") && activeSuggestion >= 0 && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        applySuggestion(suggestions[activeSuggestion]);
        return;
      }
    }

    // Ctrl+Enter sends from ComposePane: commit any typed recipient right away (unless it's
    // just a partial search while suggestions are highlighted) and let Ctrl+Enter bubble.
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      if (draft.trim().length > 0) {
        if (activeSuggestion >= 0 && suggestions[activeSuggestion]) {
          applySuggestion(suggestions[activeSuggestion]);
        } else {
          commitText(draft);
        }
      }
      return;
    }

    const isSpaceAfterAddress =
      e.key === " " && draft.trim().includes("@") && !draft.includes("<") && !draft.includes('"');
    if (e.key === "Enter" || e.key === "," || e.key === ";" || isSpaceAfterAddress || e.key === "Tab") {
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
        setInsertIndex(Math.max(0, idx - 1));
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
        const added = commitText(draft, idx);
        setInsertIndex(Math.min(values.length + added, idx + added + 1));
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
      const tokens = splitRecipientTokens(draft);
      baseValues.splice(insertIndex, 0, ...tokens);
      if (insertIndex <= idx) adjustedIdx += tokens.length;
    }

    const chipVal = baseValues[adjustedIdx];
    baseValues.splice(adjustedIdx, 1);
    onChange(baseValues);
    setInsertIndex(adjustedIdx);
    setDraft(chipVal);
    closeSuggestions();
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
      className={`chip-inline-input ${insertIndex >= values.length ? "at-end" : ""}`}
      value={draft}
      placeholder={values.length === 0 ? placeholder : ""}
      title={values.length === 0 ? placeholder : undefined}
      // Minimum width only; CSS lets the input grow over the rest of the row, so the
      // placeholder is not cut off and clicks next to it land in the input.
      size={Math.max(draft.length + 2, 4)}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        // Suggestion and chip clicks call preventDefault on mousedown so they never blur the
        // input; committing synchronously here ensures clicking Send never drops a typed address.
        setFocused(false);
        if (draft.trim().length > 0) commitText(draft);
        closeSuggestions();
      }}
      onChange={(e) => handleInputChange(e.target.value)}
      onKeyDown={handleKeyDown}
      role="combobox"
      aria-expanded={suggestions.length > 0}
      aria-autocomplete="list"
      aria-activedescendant={activeSuggestion >= 0 ? `${listboxId}-opt-${activeSuggestion}` : undefined}
      aria-controls={suggestions.length > 0 ? listboxId : undefined}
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
          title={t.chipEdit}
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
            aria-label={`${t.chipRemove}: ${email}`}
            title={t.chipRemove}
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
        onMouseDown={(e) => {
          // Clicking the empty area of the box (not a chip, not the input): put the cursor
          // in the input at the end. preventDefault stops the browser from starting a text
          // selection here, which used to highlight the placeholder text.
          if (e.target !== e.currentTarget) return;
          e.preventDefault();
          if (draft.trim().length > 0) {
            commitText(draft, insertIndex);
          } else {
            setInsertIndex(values.length);
          }
          focusInput(true);
        }}
      >
        {elements}
      </div>

      {suggestions.length > 0 && (
        <div
          id={listboxId}
          role="listbox"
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
          {suggestions.map((c, i) => (
            <button
              key={c.resourceName}
              id={`${listboxId}-opt-${i}`}
              role="option"
              aria-selected={i === activeSuggestion}
              tabIndex={-1}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                applySuggestion(c);
              }}
              onMouseEnter={() => setActiveSuggestion(i)}
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 12,
                width: "100%",
                padding: "8px 12px",
                border: "none",
                background: i === activeSuggestion ? "var(--colorNeutralBackground1Hover)" : "transparent",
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
