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
    const startX = e.clientX;
    const startWidth = width;

    const onMove = (ev: MouseEvent) => {
      if (!dragging.current) return;
      const next = Math.max(min, Math.min(max, startWidth + (ev.clientX - startX)));
      onChange(next);
    };

    const onUp = () => {
      dragging.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  };

  return <div className="pane-resizer" onMouseDown={handleMouseDown} />;
}

const WIDTHS_KEY = "xcmail.paneWidths.v1";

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

export function savePaneWidth(key: string, value: number) {
  try {
    const raw = localStorage.getItem(WIDTHS_KEY);
    const obj = raw ? (JSON.parse(raw) as Record<string, number>) : {};
    obj[key] = value;
    localStorage.setItem(WIDTHS_KEY, JSON.stringify(obj));
  } catch {}
}
