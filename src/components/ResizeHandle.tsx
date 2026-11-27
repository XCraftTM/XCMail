import { useRef } from "react";

interface Props {
  width: number;
  min: number;
  max: number;
  onChange: (nextWidth: number) => void;
}

export function ResizeHandle({ width, min, max, onChange }: Props) {
  const dragging = useRef(false);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    dragging.current = true;
    activeDrags += 1;
    const startX = e.clientX;
    const startWidth = width;

    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      const next = Math.max(min, Math.min(max, startWidth + (ev.clientX - startX)));
      onChange(next);
    };

    const onUp = () => {
      dragging.current = false;
      activeDrags = Math.max(0, activeDrags - 1);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
      // Widths saved during the drag are written once, now.
      flushPaneWidths();
    };

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return <div className="pane-resizer" onMouseDown={handleMouseDown} />;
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
