import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { Account, MailThreadSummary } from "../api/tauri";
import { ThreadRow } from "./ThreadRow";

const EST_HEADER_HEIGHT = 30;
const EST_ROW_HEIGHT = 88;
const OVERSCAN_PX = 420;

export interface ThreadGroup {
  label: string;
  items: MailThreadSummary[];
}

export interface VirtualThreadListHandle {
  scrollToKey: (key: string, focusRow?: boolean) => void;
}

interface Props {
  groups: ThreadGroup[];
  scrollRef: RefObject<HTMLDivElement | null>;
  selectedKey: string | null;
  tabbableKey: string | null;
  accounts: Account[];
  onSelect: (t: MailThreadSummary) => void;
  onOpenContextMenu: (at: { x: number; y: number }, t: MailThreadSummary) => void;
  onArchive: (t: MailThreadSummary) => void;
  onTrash: (t: MailThreadSummary) => void;
  onToggleUnread: (e: React.MouseEvent | null, t: MailThreadSummary) => void;
  onToggleStar: (e: React.MouseEvent | null, t: MailThreadSummary) => void;
}

type FlatItem =
  | { kind: "header"; key: string; label: string; headerIdx: number }
  | { kind: "thread"; key: string; thread: MailThreadSummary; groupLabel: string; headerIdx: number };

/** Binary search: largest index i with offsets[i] <= target (clamped to [0, len-1]). */
function findIndexAtOffset(offsets: Float64Array, count: number, target: number): number {
  if (count <= 0) return 0;
  let lo = 0;
  let hi = count - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (offsets[mid] <= target) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/**
 * Windowed thread list with sticky date-group headers and measured variable row heights.
 * Keeps only the visible rows plus an overscan buffer in the DOM so 100 or 10,000 loaded
 * conversations scroll smoothly and keep DOM memory low.
 */
export const VirtualThreadList = forwardRef<VirtualThreadListHandle, Props>(function VirtualThreadList(
  {
    groups,
    scrollRef,
    selectedKey,
    tabbableKey,
    accounts,
    onSelect,
    onOpenContextMenu,
    onArchive,
    onTrash,
    onToggleUnread,
    onToggleStar,
  },
  ref
) {
  const flatItems = useMemo<FlatItem[]>(() => {
    const out: FlatItem[] = [];
    for (const g of groups) {
      const headerIdx = out.length;
      out.push({ kind: "header", key: `h:${g.label}`, label: g.label, headerIdx });
      for (const t of g.items) {
        out.push({
          kind: "thread",
          key: `${t.accountId}:${t.threadId}`,
          thread: t,
          groupLabel: g.label,
          headerIdx,
        });
      }
    }
    return out;
  }, [groups]);

  const indexByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < flatItems.length; i++) {
      if (flatItems[i].kind === "thread") map.set(flatItems[i].key, i);
    }
    return map;
  }, [flatItems]);

  const heightsRef = useRef<Map<string, number>>(new Map());
  const listHostRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(800);
  const [measureTick, setMeasureTick] = useState(0);
  const lastWidthRef = useRef(0);

  // Track scroll position (rAF-coalesced) and container dimensions.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        setScrollTop(el.scrollTop);
      });
    };
    const updateSize = () => {
      setViewportHeight(el.clientHeight || 800);
      const w = el.clientWidth;
      if (w > 0 && lastWidthRef.current > 0 && Math.abs(w - lastWidthRef.current) > 4) {
        // Snippet line wrapping depends on list width: re-measure visible rows.
        heightsRef.current.clear();
        setMeasureTick((n) => n + 1);
      }
      lastWidthRef.current = w;
    };
    setScrollTop(el.scrollTop);
    updateSize();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
    };
  }, [scrollRef]);

  // Prune stale measured entries when the map grows very large across folder switches.
  useEffect(() => {
    if (heightsRef.current.size > 4000) {
      const keep = new Set(flatItems.map((it) => it.key));
      for (const k of heightsRef.current.keys()) {
        if (!keep.has(k)) heightsRef.current.delete(k);
      }
    }
  }, [flatItems]);

  // Cumulative Y offsets for every item.
  const { offsets, totalHeight } = useMemo(() => {
    const n = flatItems.length;
    const arr = new Float64Array(n + 1);
    let y = 0;
    for (let i = 0; i < n; i++) {
      arr[i] = y;
      const item = flatItems[i];
      const measured = heightsRef.current.get(item.key);
      y += measured ?? (item.kind === "header" ? EST_HEADER_HEIGHT : EST_ROW_HEIGHT);
    }
    arr[n] = y;
    return { offsets: arr, totalHeight: y };
  }, [flatItems, measureTick]);

  const count = flatItems.length;
  const firstVisibleIdx = count > 0 ? findIndexAtOffset(offsets, count, Math.max(0, scrollTop)) : 0;
  const startIdx = count > 0 ? findIndexAtOffset(offsets, count, Math.max(0, scrollTop - OVERSCAN_PX)) : 0;
  const endIdx =
    count > 0
      ? Math.min(count - 1, findIndexAtOffset(offsets, count, scrollTop + viewportHeight + OVERSCAN_PX) + 1)
      : -1;

  // If the first rendered item starts mid-group, show a sticky date header for that group above
  // the top spacer so the user always sees which date group they are scrolling through.
  const firstRendered = count > 0 ? flatItems[startIdx] : null;
  const stickyHeaderItem =
    firstRendered && firstRendered.headerIdx < startIdx ? flatItems[firstRendered.headerIdx] : null;
  const stickyHeaderHeight = stickyHeaderItem
    ? heightsRef.current.get(stickyHeaderItem.key) ?? EST_HEADER_HEIGHT
    : 0;
  const topSpacer = count > 0 ? Math.max(0, offsets[startIdx] - stickyHeaderHeight) : 0;
  const bottomSpacer = count > 0 && endIdx >= 0 ? Math.max(0, totalHeight - offsets[endIdx + 1]) : 0;

  // Measure rendered rows synchronously after layout so heights match actual line wrapping.
  useLayoutEffect(() => {
    const host = listHostRef.current;
    if (!host || count === 0) return;
    let changed = false;
    let scrollDelta = 0;
    const children = host.querySelectorAll<HTMLElement>("[data-vkey]");
    for (const node of children) {
      const key = node.dataset.vkey!;
      const idx = Number(node.dataset.vidx);
      const h = node.offsetHeight;
      if (h <= 0) continue;
      const prev = heightsRef.current.get(key);
      const expected = prev ?? (flatItems[idx]?.kind === "header" ? EST_HEADER_HEIGHT : EST_ROW_HEIGHT);
      if (Math.abs(h - expected) >= 1) {
        heightsRef.current.set(key, h);
        changed = true;
        // Compensate scrollTop for newly measured items above the viewport so content doesn't jump.
        if (idx < firstVisibleIdx) scrollDelta += h - expected;
      }
    }
    if (scrollDelta !== 0 && scrollRef.current) {
      scrollRef.current.scrollTop += scrollDelta;
    }
    if (changed) setMeasureTick((n) => n + 1);
  }, [flatItems, startIdx, endIdx, firstVisibleIdx, measureTick, scrollRef]);

  useImperativeHandle(
    ref,
    () => ({
      scrollToKey(key: string, focusRow = false) {
        const el = scrollRef.current;
        const idx = indexByKey.get(key);
        if (!el || idx === undefined) return;
        const itemTop = offsets[idx];
        const itemBottom = offsets[idx + 1];
        const headerPad = EST_HEADER_HEIGHT;
        if (itemTop < el.scrollTop + headerPad) {
          el.scrollTop = Math.max(0, itemTop - headerPad);
          setScrollTop(el.scrollTop);
        } else if (itemBottom > el.scrollTop + el.clientHeight) {
          el.scrollTop = Math.max(0, itemBottom - el.clientHeight);
          setScrollTop(el.scrollTop);
        }
        if (focusRow) {
          requestAnimationFrame(() => {
            el.querySelector<HTMLElement>(`[data-thread-key="${CSS.escape(key)}"]`)?.focus();
          });
        }
      },
    }),
    [indexByKey, offsets, scrollRef]
  );

  if (count === 0) return null;

  // Ensure keyboard Tab always finds a focusable row even if the selected thread is scrolled away.
  let hasTabbableInSlice = false;
  if (tabbableKey) {
    const tIdx = indexByKey.get(tabbableKey);
    if (tIdx !== undefined && tIdx >= startIdx && tIdx <= endIdx) hasTabbableInSlice = true;
  }
  let fallbackTabbableKey: string | null = null;
  if (!hasTabbableInSlice) {
    for (let i = firstVisibleIdx; i <= endIdx; i++) {
      if (flatItems[i]?.kind === "thread") {
        fallbackTabbableKey = flatItems[i].key;
        break;
      }
    }
  }

  const slice: React.ReactNode[] = [];
  for (let i = startIdx; i <= endIdx; i++) {
    const item = flatItems[i];
    if (item.kind === "header") {
      slice.push(
        <div key={item.key} data-vkey={item.key} data-vidx={i} className="date-group-header" aria-hidden="true">
          {item.label}
        </div>
      );
    } else {
      const t = item.thread;
      slice.push(
        <div key={item.key} data-vkey={item.key} data-vidx={i}>
          <ThreadRow
            thread={t}
            isSelected={selectedKey === item.key}
            tabbable={hasTabbableInSlice ? tabbableKey === item.key : fallbackTabbableKey === item.key}
            accounts={accounts}
            onSelect={onSelect}
            onOpenContextMenu={onOpenContextMenu}
            onArchive={onArchive}
            onTrash={onTrash}
            onToggleUnread={onToggleUnread}
            onToggleStar={onToggleStar}
          />
        </div>
      );
    }
  }

  return (
    <div ref={listHostRef}>
      {stickyHeaderItem && stickyHeaderItem.kind === "header" && (
        <div className="date-group-header" aria-hidden="true">
          {stickyHeaderItem.label}
        </div>
      )}
      {topSpacer > 0 && <div style={{ height: topSpacer }} aria-hidden="true" />}
      {slice}
      {bottomSpacer > 0 && <div style={{ height: bottomSpacer }} aria-hidden="true" />}
    </div>
  );
});
