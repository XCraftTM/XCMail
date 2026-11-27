import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";

export type ContextMenuEntry =
  | {
      type?: "item";
      label: string;
      icon?: ReactNode;
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    }
  | {
      type: "separator";
    };

export interface ContextMenuState {
  x: number;
  y: number;
  items: ContextMenuEntry[];
}

// Tracks whether the last user input was keyboard, so a menu opened with the context-menu
// key / Shift+F10 shows its focus ring right away, while a right-click does not.
let lastInputWasKeyboard = false;
if (typeof window !== "undefined") {
  window.addEventListener("keydown", () => (lastInputWasKeyboard = true), true);
  window.addEventListener("mousedown", () => (lastInputWasKeyboard = false), true);
  window.addEventListener("pointerdown", () => (lastInputWasKeyboard = false), true);
}

interface Props {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export function ContextMenu({ menu, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  // Element that had focus before the menu opened; focus goes back there on close.
  const restoreFocusRef = useRef<HTMLElement | null>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });
  const [focusVisibleIdx, setFocusVisibleIdx] = useState<number | null>(null);

  const isOpen = Boolean(menu && menu.items.length > 0);

  useLayoutEffect(() => {
    if (!menu) return;
    const el = ref.current;
    const w = el?.offsetWidth ?? 220;
    const h = el?.offsetHeight ?? 260;
    const left = Math.min(menu.x, Math.max(8, window.innerWidth - w - 10));
    const top = Math.min(menu.y, Math.max(8, window.innerHeight - h - 10));
    setPos({ left, top });
  }, [menu]);

  // Remember the previously focused element when opening and restore it when closing.
  useLayoutEffect(() => {
    if (isOpen) {
      if (!restoreFocusRef.current) {
        const active = document.activeElement;
        if (active instanceof HTMLElement && active !== document.body && !ref.current?.contains(active)) {
          restoreFocusRef.current = active;
        }
      }
      return;
    }
    const target = restoreFocusRef.current;
    restoreFocusRef.current = null;
    if (!target || !target.isConnected) return;
    // Only restore when focus was lost together with the menu. If an action or an outside
    // click already moved focus somewhere else, leave it there.
    const active = document.activeElement;
    if (!active || active === document.body) {
      target.focus({ preventScroll: true });
    }
  }, [isOpen]);

  const enabledIndices = (): number[] => {
    if (!menu) return [];
    const out: number[] = [];
    menu.items.forEach((entry, idx) => {
      if (entry.type !== "separator" && !entry.disabled && itemRefs.current[idx]) out.push(idx);
    });
    return out;
  };

  const focusItem = (idx: number | undefined, fromKeyboard: boolean) => {
    if (idx === undefined) return;
    itemRefs.current[idx]?.focus({ preventScroll: true });
    if (fromKeyboard) setFocusVisibleIdx(idx);
  };

  // Focus the first enabled item when the menu opens.
  useEffect(() => {
    if (!menu || menu.items.length === 0) return;
    const first = enabledIndices()[0];
    setFocusVisibleIdx(lastInputWasKeyboard && first !== undefined ? first : null);
    if (first !== undefined) {
      itemRefs.current[first]?.focus({ preventScroll: true });
    } else {
      ref.current?.focus({ preventScroll: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && ref.current?.contains(e.target)) return;
      onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [menu, onClose]);

  if (!menu || menu.items.length === 0) return null;

  const activate = (idx: number) => {
    const entry = menu.items[idx];
    if (!entry || entry.type === "separator" || entry.disabled) return;
    onClose();
    entry.onClick();
  };

  const onMenuKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    // Keep keys inside the menu from reaching list/keyboard handlers of the surrounding view.
    e.stopPropagation();
    const enabled = enabledIndices();
    const currentIdx = itemRefs.current.findIndex((el) => el !== null && el === document.activeElement);
    const at = enabled.indexOf(currentIdx);

    switch (e.key) {
      case "ArrowDown": {
        e.preventDefault();
        if (enabled.length === 0) return;
        focusItem(enabled[at < 0 ? 0 : (at + 1) % enabled.length], true);
        return;
      }
      case "ArrowUp": {
        e.preventDefault();
        if (enabled.length === 0) return;
        focusItem(enabled[at < 0 ? enabled.length - 1 : (at - 1 + enabled.length) % enabled.length], true);
        return;
      }
      case "Home":
        e.preventDefault();
        focusItem(enabled[0], true);
        return;
      case "End":
        e.preventDefault();
        focusItem(enabled[enabled.length - 1], true);
        return;
      case "Enter":
      case " ":
        e.preventDefault();
        if (currentIdx >= 0) activate(currentIdx);
        return;
      case "Escape":
        e.preventDefault();
        onClose();
        return;
      case "Tab":
        e.preventDefault();
        onClose();
        return;
      default:
        return;
    }
  };

  return (
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      className="xc-context-menu"
      style={{ left: pos.left, top: pos.top, outline: "none" }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onMenuKeyDown}
    >
      {menu.items.map((entry, idx) => {
        if (entry.type === "separator") {
          return <div key={`sep-${idx}`} role="separator" className="xc-context-sep" />;
        }
        const showFocus = focusVisibleIdx === idx;
        return (
          <button
            key={`${entry.label}-${idx}`}
            ref={(el) => {
              itemRefs.current[idx] = el;
            }}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={entry.disabled || undefined}
            className={`xc-context-item ${entry.danger ? "danger" : ""}`}
            disabled={entry.disabled}
            style={
              showFocus
                ? {
                    background: "var(--colorNeutralBackground1Hover)",
                    outline: "2px solid var(--colorStrokeFocus2)",
                    outlineOffset: -2,
                  }
                : { outline: "none" }
            }
            onMouseEnter={() => {
              if (!entry.disabled) {
                itemRefs.current[idx]?.focus({ preventScroll: true });
                setFocusVisibleIdx(null);
              }
            }}
            onClick={() => activate(idx)}
          >
            <span className="xc-context-icon">{entry.icon}</span>
            <span>{entry.label}</span>
          </button>
        );
      })}
    </div>
  );
}
