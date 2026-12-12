import { useEffect, useRef } from "react";

interface Props {
  width: number;
  min: number;
  max: number;
  onChange: (nextWidth: number) => void;
}

export function ResizeHandle({ width, min, max, onChange }: Props) {
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    cleanupRef.current?.();
    activeDrags += 1;
    const startX = e.clientX;
    const startWidth = width;

    const onMove = (ev: MouseEvent) => {
      const next = Math.max(min, Math.min(max, startWidth + (ev.clientX - startX)));
      onChange(next);
    };

    const endDrag = () => {
      cleanupRef.current = null;
      activeDrags = Math.max(0, activeDrags - 1);
      if (activeDrags === 0) {
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        document.body.classList.remove("resizing-panes");
      }
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", endDrag);
      window.removeEventListener("blur", endDrag);
      // Widths saved during the drag are written once, now.
      flushPaneWidths();
    };

    cleanupRef.current = endDrag;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    document.body.classList.add("resizing-panes");
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", endDrag);
    window.addEventListener("blur", endDrag);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 12;
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      onChange(Math.max(min, width - step));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      onChange(Math.min(max, width + step));
    }
  };

  return (
    <div
      className="pane-resizer"
      role="separator"
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(width)}
      tabIndex={0}
      onMouseDown={handleMouseDown}
      onKeyDown={handleKeyDown}
    />
  );
}

const WIDTHS_KEY = "xcmail.paneWidths.v1";

/** Number of resize drags in progress; while > 0, savePaneWidth only remembers the value. */
let activeDrags = 0;
let pendingWidths: Record<string, number> = {};

export function loadPaneWidth(key: string, fallback: number, min: number, max: number): number {
  try {
    const raw = localStorage.getItem(WIDTHS_KEY);
    if (raw) {
      const obj = JSON.parse(raw) as Record<string, number>;
      if (typeof obj[key] === "number") {
        return Math.max(min, Math.min(max, obj[key]));
      }
    }
  } catch {}
  return fallback;
}

/**
 * Persists a pane width. Called from ResizeHandle's onChange on every mouse move; during a
 * drag the value is only kept in memory and written to localStorage on mouseup.
 */
export function savePaneWidth(key: string, value: number) {
  pendingWidths[key] = value;
  if (activeDrags === 0) flushPaneWidths();
}

function flushPaneWidths() {
  const pending = pendingWidths;
  pendingWidths = {};
  if (Object.keys(pending).length === 0) return;
  try {
    const raw = localStorage.getItem(WIDTHS_KEY);
    const obj = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    Object.assign(obj, pending);
    localStorage.setItem(WIDTHS_KEY, JSON.stringify(obj));
  } catch {}
}
