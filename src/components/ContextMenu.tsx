import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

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

interface Props {
  menu: ContextMenuState | null;
  onClose: () => void;
}

export function ContextMenu({ menu, onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!menu) return;
    const el = ref.current;
    const w = el?.offsetWidth ?? 220;
    const h = el?.offsetHeight ?? 260;
    const left = Math.min(menu.x, Math.max(8, window.innerWidth - w - 10));
    const top = Math.min(menu.y, Math.max(8, window.innerHeight - h - 10));
    setPos({ left, top });
  }, [menu]);

  useEffect(() => {
    if (!menu) return;
    const close = () => onClose();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", close);
    };
  }, [menu, onClose]);

  if (!menu || menu.items.length === 0) return null;

  return (
    <div
      ref={ref}
      className="xc-context-menu"
      style={{ left: pos.left, top: pos.top }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((entry, idx) => {
        if (entry.type === "separator") {
          return <div key={`sep-${idx}`} className="xc-context-sep" />;
        }
        return (
          <button
            key={`${entry.label}-${idx}`}
            className={`xc-context-item ${entry.danger ? "danger" : ""}`}
            disabled={entry.disabled}
            onClick={() => {
              onClose();
              entry.onClick();
            }}
          >
            <span className="xc-context-icon">{entry.icon}</span>
            <span>{entry.label}</span>
          </button>
        );
      })}
    </div>
  );
}
