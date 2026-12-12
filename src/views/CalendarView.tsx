import { useEffect, useMemo, useRef, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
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
  Input,
  Option,
  Spinner,
  Text,
  Textarea,
} from "@fluentui/react-components";
import {
  Add20Regular,
  ArrowSync20Regular,
  CalendarLtr20Regular,
  ChevronLeft20Regular,
  ChevronRight20Regular,
  Clock20Regular,
  Copy20Regular,
  Delete20Regular,
  Dismiss20Regular,
  Edit16Regular,
  Edit20Regular,
  Location20Regular,
  PanelLeft20Regular,
  People20Regular,
  PersonAdd20Regular,
  Save20Regular,
} from "@fluentui/react-icons";
import { Account, api, CalendarEvent, CalendarInfo, MailMessage } from "../api/tauri";
import { ContextMenu, type ContextMenuState } from "../components/ContextMenu";
import { loadPaneWidth, ResizeHandle, savePaneWidth } from "../components/ResizeHandle";
import { dateLocale, useLang, type Lang } from "../i18n";
import { calendarText } from "../i18n/messages/calendar";

interface Props {
  accounts: Account[];
  activeAccount: Account | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  refreshTick: number;
  prefillMail: MailMessage | null;
  onConsumePrefill: () => void;
  onAccountsChanged?: () => void;
}

type ViewMode = "month" | "week" | "day";
const START_HOUR = 6;
const END_HOUR = 22;
const HOUR_HEIGHT = 54;
const HOURS = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i);
const GRID_HEIGHT = HOURS.length * HOUR_HEIGHT;
const MIN_EVENT_HEIGHT = 26;
const HOUR_MS = 3_600_000;

/** A timed event as drawn in one day column of the week/day grid. */
interface TimedLayoutItem {
  ev: CalendarEvent;
  top: number;
  height: number;
  /** Column inside its overlap cluster (0-based) and the cluster's column count. */
  col: number;
  cols: number;
  /** The event continues above / below the visible hours of this day (or into another day). */
  cutTop: boolean;
  cutBottom: boolean;
}

export function CalendarView({
  accounts,
  activeAccount,
  sidebarOpen,
  onToggleSidebar,
  refreshTick,
  prefillMail,
  onConsumePrefill,
  onAccountsChanged,
}: Props) {
  const t = calendarText.use();
  const lang = useLang();
  const weekdays = useMemo(() => weekdayNames(lang), [lang]);
  const [viewMode, setViewMode] = useState<ViewMode>("month");
  const [anchorDate, setAnchorDate] = useState(() => new Date());
  const [calendars, setCalendars] = useState<CalendarInfo[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState("");
  // Errors from loading, toggling visibility and deleting outside a dialog.
  const [actionError, setActionError] = useState("");
  // Initial loading indicator: until the first local load finished (and, if the local
  // cache is still empty, until the first sync finished).
  const [localLoaded, setLocalLoaded] = useState(false);
  const [initialSyncDone, setInitialSyncDone] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => loadPaneWidth("cal.sidebar", 235, 180, 360));
  // Roving tab stop of the month grid (one focusable day cell, arrow keys move it).
  const [focusDayKey, setFocusDayKey] = useState(() => toDateInput(new Date()));
  const monthGridRef = useRef<HTMLDivElement>(null);

  // Detail modal
  const [detailEvent, setDetailEvent] = useState<CalendarEvent | null>(null);
  const [detailError, setDetailError] = useState("");

  // Create / Edit modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingEvent, setEditingEvent] = useState<CalendarEvent | null>(null);
  const [editingAccountId, setEditingAccountId] = useState<string>("");
  const [editingCalendarId, setEditingCalendarId] = useState<string>("primary");
  const [title, setTitle] = useState("");
  const [dateStr, setDateStr] = useState(() => toDateInput(new Date()));
  // Last day of the event (inclusive), so multi-day and overnight events keep their length.
  const [endDateStr, setEndDateStr] = useState(() => toDateInput(new Date()));
  const [startTime, setStartTime] = useState("09:00");
  const [endTime, setEndTime] = useState("10:00");
  const [isAllDay, setIsAllDay] = useState(false);
  const [location, setLocation] = useState("");
  const [attendees, setAttendees] = useState("");
  const [recurrence, setRecurrence] = useState("NONE");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const [editorError, setEditorError] = useState("");

  useEffect(() => {
    if (!prefillMail) return;
    openCreateModal(new Date(), undefined, prefillMail.accountId);
    setTitle(prefillMail.subject);
    setAttendees(prefillMail.fromEmail);
    setDescription(t.prefillDescription(prefillMail.fromRaw, prefillMail.snippet));
    onConsumePrefill();
  }, [prefillMail]);

  const calendarMetaMap = useMemo(() => {
    const map = new Map<string, CalendarInfo>();
    for (const c of calendars) map.set(`${c.accountId}:${c.id}`, c);
    return map;
  }, [calendars]);

  const accountEmailMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of accounts) map.set(a.id, a.email);
    return map;
  }, [accounts]);

  const calendarsByAccount = useMemo(() => {
    return accounts.map((acc) => ({
      account: acc,
      calendars: calendars.filter((c) => c.accountId === acc.id),
    }));
  }, [accounts, calendars]);

  const { rangeStart, rangeEnd, headerLabel, monthDays, weekDays } = useMemo(() => {
    const d = new Date(anchorDate.getFullYear(), anchorDate.getMonth(), anchorDate.getDate());

    const firstOfMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    const firstOffset = (firstOfMonth.getDay() + 6) % 7;
    const gridStart = new Date(firstOfMonth);
    gridStart.setDate(firstOfMonth.getDate() - firstOffset);
    const mDays = Array.from({ length: 42 }, (_, i) => {
      const day = new Date(gridStart);
      day.setDate(gridStart.getDate() + i);
      return day;
    });

    const monOffset = (d.getDay() + 6) % 7;
    const mon = new Date(d);
    mon.setDate(d.getDate() - monOffset);
    const wDays = Array.from({ length: 7 }, (_, i) => {
      const day = new Date(mon);
      day.setDate(mon.getDate() + i);
      return day;
    });

    if (viewMode === "month") {
      const end = new Date(mDays[41]);
      end.setHours(23, 59, 59, 999);
      return {
        rangeStart: mDays[0],
        rangeEnd: end,
        headerLabel: d.toLocaleDateString(dateLocale(lang), { month: "long", year: "numeric" }),
        monthDays: mDays,
        weekDays: wDays,
      };
    }

    if (viewMode === "week") {
      const end = new Date(wDays[6]);
      end.setHours(23, 59, 59, 999);
      return {
        rangeStart: wDays[0],
        rangeEnd: end,
        headerLabel: `${wDays[0].toLocaleDateString(dateLocale(lang), { day: "2-digit", month: "short" })} – ${wDays[6].toLocaleDateString(dateLocale(lang), { day: "2-digit", month: "short", year: "numeric" })}`,
        monthDays: mDays,
        weekDays: wDays,
      };
    }

    const dayEnd = new Date(d);
    dayEnd.setHours(23, 59, 59, 999);
    return {
      rangeStart: d,
      rangeEnd: dayEnd,
      headerLabel: d.toLocaleDateString(dateLocale(lang), { weekday: "long", day: "2-digit", month: "long", year: "numeric" }),
      monthDays: mDays,
      weekDays: [d],
    };
  }, [anchorDate, viewMode, lang]);

  // The visible range as of the latest render. loadLocal reads it from here, so a load that
  // runs after a long sync (whose closure is from an older render) still loads what is on
  // screen now instead of the range that was visible when the sync started.
  const loadParamsRef = useRef({ hasAccounts: accounts.length > 0, startMs: 0, endMs: 0 });
  loadParamsRef.current = {
    hasAccounts: accounts.length > 0,
    startMs: rangeStart.getTime() - 86_400_000,
    endMs: rangeEnd.getTime() + 86_400_000,
  };
  // Request counter: only the most recently started load may write its result, so a slow
  // response for a previous month/week can't overwrite the one for the current page.
  const loadSeqRef = useRef(0);

  /** Loads calendars + events of the visible range from the local DB. Never throws. */
  const loadLocal = async () => {
    const seq = ++loadSeqRef.current;
    const { hasAccounts, startMs, endMs } = loadParamsRef.current;
    if (!hasAccounts) {
      setCalendars([]);
      setEvents([]);
      setLocalLoaded(true);
      return;
    }
    try {
      const [cals, evs] = await Promise.all([api.listCalendars(null), api.listCalendarEvents(null, startMs, endMs)]);
      if (seq !== loadSeqRef.current) return;
      setCalendars(cals);
      setEvents(evs);
      setActionError((prev) => (isLoadError(prev) ? "" : prev));
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setActionError(`${calendarText.get().loadErrorPrefix}${String(e)}`);
    } finally {
      if (seq === loadSeqRef.current) setLocalLoaded(true);
    }
  };

  const syncAllCalendars = async () => {
    if (accounts.length === 0) return;
    setSyncing(true);
    setSyncError("");
    try {
      await api.syncCalendarNow(null);
    } catch (e) {
      setSyncError(String(e));
    } finally {
      // Show whatever is cached locally, also when the sync failed.
      await loadLocal();
      setSyncing(false);
      setInitialSyncDone(true);
    }
  };

  // Live clock so the red "now" indicator and "Today" highlight stay accurate without interaction.
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  const reconnectForCalendarScope = async () => {
    setSyncing(true);
    setSyncError("");
    try {
      await api.connectGoogleAccount(activeAccount?.email);
      onAccountsChanged?.();
      await api.syncCalendarNow(null);
      await loadLocal();
    } catch (e) {
      setSyncError(String(e));
    } finally {
      setSyncing(false);
    }
  };

  const toggleCalendar = async (cal: CalendarInfo) => {
    try {
      await api.setCalendarVisibility(cal.accountId, cal.id, !cal.isVisible);
    } catch (e) {
      setActionError(t.visibilityError(cal.summary, String(e)));
      return;
    }
    await loadLocal();
  };

  useEffect(() => {
    loadLocal();
  }, [accounts.length, rangeStart.getTime(), rangeEnd.getTime(), refreshTick]);

  useEffect(() => {
    if (accounts.length > 0) {
      syncAllCalendars();
    }
  }, [accounts.length]);

  const openCreateModal = (forDate?: Date, hour?: number, accountId?: string) => {
    const accId =
      (accountId && accounts.some((a) => a.id === accountId) ? accountId : undefined) ??
      activeAccount?.id ??
      accounts[0]?.id ??
      "";
    const primary = calendars.find((c) => c.accountId === accId && c.isPrimary);
    setDetailEvent(null);
    setEditingId(null);
    setEditingEvent(null);
    setEditingAccountId(accId);
    setEditingCalendarId(primary?.id ?? "primary");
    setTitle("");
    setDateStr(toDateInput(forDate ?? anchorDate));
    setEndDateStr(toDateInput(forDate ?? anchorDate));
    if (hour !== undefined) {
      setStartTime(`${String(hour).padStart(2, "0")}:00`);
      setEndTime(`${String(Math.min(23, hour + 1)).padStart(2, "0")}:00`);
    } else {
      setStartTime("09:00");
      setEndTime("10:00");
    }
    setIsAllDay(false);
    setLocation("");
    setAttendees("");
    setRecurrence("NONE");
    setDescription("");
    setEditorError("");
    setEditorOpen(true);
  };

  const openEditModal = (ev: CalendarEvent) => {
    setDetailEvent(null);
    setEditingId(ev.id);
    setEditingEvent(ev);
    setEditingAccountId(ev.accountId);
    setEditingCalendarId(ev.calendarId || "primary");
    setTitle(ev.title);
    if (ev.isAllDay) {
      // All-day events are stored as UTC midnights with an exclusive end day.
      const start = new Date(ev.startUnixMs).toISOString().slice(0, 10);
      const lastDay = new Date(ev.endUnixMs - 86_400_000).toISOString().slice(0, 10);
      setDateStr(start);
      setEndDateStr(lastDay < start ? start : lastDay);
      setStartTime("09:00");
      setEndTime("10:00");
    } else {
      const s = new Date(ev.startUnixMs);
      const e = new Date(ev.endUnixMs);
      setDateStr(toDateInput(s));
      setEndDateStr(toDateInput(e));
      setStartTime(s.toTimeString().slice(0, 5));
      setEndTime(e.toTimeString().slice(0, 5));
    }
    setIsAllDay(ev.isAllDay);
    setLocation(ev.location);
    setAttendees(ev.attendees.map((a) => a.email).join(", "));
    setDescription(ev.description);
    setRecurrence(
      ev.recurrenceRule?.includes("DAILY")
        ? "DAILY"
        : ev.recurrenceRule?.includes("WEEKLY")
          ? "WEEKLY"
          : ev.recurrenceRule?.includes("MONTHLY")
            ? "MONTHLY"
            : ev.recurrenceRule?.includes("YEARLY")
              ? "YEARLY"
              : "NONE"
    );
    setEditorError("");
    setEditorOpen(true);
  };

  /** Moving the start date moves the end date by the same number of days (keeps the length). */
  const changeStartDate = (next: string) => {
    if (next && dateStr && endDateStr) {
      const shiftDays = Math.round(
        (new Date(`${next}T00:00:00`).getTime() - new Date(`${dateStr}T00:00:00`).getTime()) / 86_400_000
      );
      const end = new Date(`${endDateStr}T00:00:00`);
      end.setDate(end.getDate() + shiftDays);
      setEndDateStr(toDateInput(end));
    }
    setDateStr(next);
  };

  const step = (dir: number) => {
    const next =
      viewMode === "month"
        ? new Date(anchorDate.getFullYear(), anchorDate.getMonth() + dir, 1)
        : new Date(anchorDate);
    if (viewMode === "day") next.setDate(next.getDate() + dir);
    else if (viewMode === "week") next.setDate(next.getDate() + dir * 7);
    setAnchorDate(next);
  };

  const saveEvent = async () => {
    if (!editingAccountId) {
      setEditorError(t.accountRequired);
      return;
    }
    if (!title.trim()) {
      setEditorError(t.titleRequired);
      return;
    }
    let startIso: string;
    let endIso: string;
    if (isAllDay) {
      const parsedStart = new Date(`${dateStr}T00:00:00`);
      const parsedEnd = new Date(`${endDateStr}T00:00:00`);
      if (!dateStr || !endDateStr || Number.isNaN(parsedStart.getTime()) || Number.isNaN(parsedEnd.getTime())) {
        setEditorError(t.dateRequired);
        return;
      }
      if (endDateStr < dateStr) {
        setEditorError(t.endBeforeStart);
        return;
      }
      // Google expects the day after the last day (exclusive end).
      const exclusiveEnd = new Date(parsedEnd);
      exclusiveEnd.setDate(exclusiveEnd.getDate() + 1);
      startIso = dateStr;
      endIso = toDateInput(exclusiveEnd);
    } else {
      const start = new Date(`${dateStr}T${startTime}:00`);
      const end = new Date(`${endDateStr}T${endTime}:00`);
      if (!dateStr || !endDateStr || !startTime || !endTime || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
        setEditorError(t.dateRequired);
        return;
      }
      if (!(end > start)) {
        setEditorError(t.endNotAfterStart);
        return;
      }
      startIso = start.toISOString();
      endIso = end.toISOString();
    }

    setSaving(true);
    setEditorError("");
    try {
      await api.upsertCalendarEvent({
        accountId: editingAccountId,
        calendarId: editingCalendarId,
        eventId: editingId,
        title: title.trim(),
        description,
        location,
        startIso,
        endIso,
        isAllDay,
        attendeeEmails: attendees
          .split(/[,;]/)
          .map((s) => s.trim())
          .filter((s) => s.includes("@")),
        recurrence,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      setEditorOpen(false);
      await loadLocal();
    } catch (e) {
      setEditorError(String(e));
    } finally {
      setSaving(false);
    }
  };

  const openDetail = (ev: CalendarEvent) => {
    setDetailError("");
    setDetailEvent(ev);
  };

  /**
   * Asks before deleting and then deletes the event (locally and in Google Kalender).
   * Errors go to `onError` (the open dialog) or, without a dialog, to the banner.
   */
  const deleteEventById = async (ev: CalendarEvent, onError: (msg: string) => void = setActionError) => {
    if (deleting) return;
    if (!(await confirmDeleteEvent(ev))) return;
    setDeleting(true);
    onError("");
    try {
      await api.deleteCalendarEvent(ev.accountId, ev.id, ev.calendarId);
      setDetailEvent((cur) => (cur?.id === ev.id ? null : cur));
      if (editingId === ev.id) setEditorOpen(false);
      await loadLocal();
    } catch (e) {
      onError(t.deleteError(ev.title, String(e)));
    } finally {
      setDeleting(false);
    }
  };

  const openEventContextMenu = (e: React.MouseEvent, ev: CalendarEvent) => {
    e.preventDefault();
    e.stopPropagation();
    openEventContextMenuAt(e.clientX, e.clientY, ev);
  };

  /** Keyboard on an event chip: Enter/Space = Details, Entf = Löschen, Kontextmenü/Umschalt+F10 = Menü. */
  const onEventKeyDown = (e: React.KeyboardEvent<HTMLElement>, ev: CalendarEvent) => {
    if (e.target !== e.currentTarget) return; // keys on the edit button inside the chip
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      openDetail(ev);
    } else if (e.key === "Delete") {
      e.preventDefault();
      e.stopPropagation();
      void deleteEventById(ev);
    } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      e.stopPropagation();
      const rect = e.currentTarget.getBoundingClientRect();
      openEventContextMenuAt(rect.left + 12, rect.bottom, ev);
    }
  };

  const openEventContextMenuAt = (x: number, y: number, ev: CalendarEvent) => {
    setContextMenu({
      x,
      y,
      items: [
        { label: t.showDetails, icon: <CalendarLtr20Regular />, onClick: () => openDetail(ev) },
        { label: t.editEvent, icon: <Edit20Regular />, onClick: () => openEditModal(ev) },
        {
          label: t.copyTitleAndTime,
          icon: <Copy20Regular />,
          onClick: () => {
            navigator.clipboard.writeText(`${ev.title} (${formatEventRange(ev)})`).catch(() => {});
          },
        },
        { type: "separator" },
        { label: t.deleteEvent, icon: <Delete20Regular />, danger: true, onClick: () => void deleteEventById(ev) },
      ],
    });
  };

  // Events per visible day, computed once per events/range change instead of filtering all
  // events for every cell on every render.
  const eventsByDay = useMemo(() => {
    const prepared = events.map((ev) => ({
      ev,
      // Google stores all-day start/end as UTC midnight dates with exclusive end date
      startKey: ev.isAllDay ? new Date(ev.startUnixMs).toISOString().slice(0, 10) : "",
      endKey: ev.isAllDay ? new Date(ev.endUnixMs).toISOString().slice(0, 10) : "",
    }));
    const map = new Map<string, CalendarEvent[]>();
    for (const day of [...monthDays, ...weekDays]) {
      const dayKey = toDateInput(day);
      if (map.has(dayKey)) continue;
      const localStart = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
      const nextMidnight = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
      map.set(
        dayKey,
        prepared
          .filter(({ ev, startKey, endKey }) =>
            ev.isAllDay
              ? dayKey >= startKey && dayKey < endKey
              : ev.startUnixMs === ev.endUnixMs
                ? ev.startUnixMs >= localStart && ev.startUnixMs < nextMidnight
                : ev.endUnixMs > localStart && ev.startUnixMs < nextMidnight
          )
          .map(({ ev }) => ev)
      );
    }
    return map;
  }, [events, monthDays, weekDays]);

  const eventsForDay = (day: Date): CalendarEvent[] => eventsByDay.get(toDateInput(day)) ?? [];

  // Positions of the timed events per visible day of the week/day grid (clipped to the day
  // and the visible hours, overlapping events side by side). Only recomputed when the
  // events or the visible days change.
  const timedLayoutByDay = useMemo(() => {
    const map = new Map<string, TimedLayoutItem[]>();
    if (viewMode === "month") return map;
    for (const day of weekDays) {
      const key = toDateInput(day);
      map.set(key, layoutTimedDay(day, (eventsByDay.get(key) ?? []).filter((ev) => !ev.isAllDay)));
    }
    return map;
  }, [eventsByDay, weekDays, viewMode]);

  /** Arrow keys / Home / End move the roving focus between the month day cells. */
  const onMonthCellKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, index: number, day: Date) => {
    if (e.target !== e.currentTarget) return; // keys on an event chip inside the cell
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openCreateModal(day);
      return;
    }
    let next = index;
    if (e.key === "ArrowLeft") next = index - 1;
    else if (e.key === "ArrowRight") next = index + 1;
    else if (e.key === "ArrowUp") next = index - 7;
    else if (e.key === "ArrowDown") next = index + 7;
    else if (e.key === "Home") next = index - (index % 7);
    else if (e.key === "End") next = index - (index % 7) + 6;
    else return;
    e.preventDefault();
    if (next < 0 || next >= monthDays.length) return;
    const key = toDateInput(monthDays[next]);
    setFocusDayKey(key);
    monthGridRef.current?.querySelector<HTMLElement>(`[data-day="${key}"]`)?.focus();
  };

  const getEventColor = (ev: CalendarEvent) =>
    calendarMetaMap.get(`${ev.accountId}:${ev.calendarId}`)?.colorHex ?? "#0f6cbd";

  const todayStr = now.toDateString();
  const nowMinutes = (now.getHours() - START_HOUR) * 60 + now.getMinutes();
  const nowTopPx = (nowMinutes / 60) * HOUR_HEIGHT;
  const needsScopeUpgrade =
    syncError.includes("SCOPE_UPGRADE_REQUIRED") || /insufficient.*scope/i.test(syncError);
  const editorCalendars = calendars.filter((c) => c.accountId === editingAccountId);
  const initialLoading =
    accounts.length > 0 &&
    (!localLoaded || (!initialSyncDone && syncing && calendars.length === 0 && events.length === 0));
  // The month cell that is the grid's tab stop: the last focused day if it is visible,
  // otherwise today (if visible) or the first day of the shown month.
  const monthTabKey = (() => {
    const keys = monthDays.map(toDateInput);
    if (keys.includes(focusDayKey)) return focusDayKey;
    const today = toDateInput(now);
    if (keys.includes(today)) return today;
    return toDateInput(new Date(anchorDate.getFullYear(), anchorDate.getMonth(), 1));
  })();
  const stepLabel = (dir: -1 | 1) =>
    viewMode === "day"
      ? dir < 0 ? t.prevDay : t.nextDay
      : viewMode === "week"
        ? dir < 0 ? t.prevWeek : t.nextWeek
        : dir < 0 ? t.prevMonth : t.nextMonth;

  return (
    <div className="cal-shell">
      {/* Left Sidebar: All Calendars grouped by Google Account */}
      {sidebarOpen && (
        <>
          <aside
            style={{
              width: sidebarWidth,
              background: "var(--colorNeutralBackground2)",
              padding: "14px 10px",
              display: "flex",
              flexDirection: "column",
              gap: 10,
              overflow: "hidden",
              flexShrink: 0,
            }}
          >
            <Button
              appearance="primary"
              icon={<Add20Regular />}
              style={{ borderRadius: 10, justifyContent: "center", flexShrink: 0 }}
              onClick={() => openCreateModal()}
            >
              {t.newEvent}
            </Button>

            <div className="folder-scroll" style={{ gap: 10 }}>
              {calendarsByAccount.map(({ account, calendars: accCals }) => (
                <div key={account.id} style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                  <Text
                    size={200}
                    weight="semibold"
                    truncate
                    style={{ opacity: 0.65, padding: "6px 6px 2px", display: "block" }}
                    title={account.email}
                  >
                    {account.email}
                  </Text>

                  {accCals.length === 0 && !syncing && (
                    <Text size={100} style={{ opacity: 0.55, padding: "2px 6px" }}>
                      {t.noCalendarsLoaded}
                    </Text>
                  )}

                  {accCals.map((cal) => (
                    <div
                      key={`${cal.accountId}:${cal.id}`}
                      className="cal-calendar-toggle"
                      role="checkbox"
                      aria-checked={cal.isVisible}
                      aria-label={t.showCalendar(cal.summary)}
                      tabIndex={0}
                      onClick={() => toggleCalendar(cal)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          void toggleCalendar(cal);
                        }
                      }}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "4px 6px",
                        borderRadius: 8,
                        cursor: "pointer",
                      }}
                    >
                      {/* Visual only: the row is the checkbox (role, focus, keys). */}
                      <Checkbox
                        checked={cal.isVisible}
                        onChange={() => {}}
                        aria-hidden
                        input={{ tabIndex: -1 }}
                        style={{ pointerEvents: "none" }}
                      />
                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: "50%",
                          background: cal.colorHex,
                          flexShrink: 0,
                        }}
                      />
                      <Text size={200} truncate style={{ flex: 1 }}>
                        {cal.summary}
                      </Text>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </aside>
          <ResizeHandle
            width={sidebarWidth}
            min={180}
            max={360}
            onChange={(w) => {
              setSidebarWidth(w);
              savePaneWidth("cal.sidebar", w);
            }}
          />
        </>
      )}

      {/* Full-Width Calendar Grid */}
      <div className="cal-main" style={{ position: "relative" }} aria-busy={initialLoading}>
        <div
          style={{
            height: 52,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "0 16px",
            borderBottom: "1px solid var(--colorNeutralStroke2)",
            background: "var(--colorNeutralBackground2)",
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Button
              appearance="subtle"
              icon={<PanelLeft20Regular />}
              title={sidebarOpen ? t.hideSidebar : t.showSidebar}
              aria-label={sidebarOpen ? t.hideSidebar : t.showSidebar}
              aria-expanded={sidebarOpen}
              onClick={onToggleSidebar}
            />
            {!sidebarOpen && (
              <Button appearance="primary" size="small" icon={<Add20Regular />} onClick={() => openCreateModal()}>
                {t.newEvent}
              </Button>
            )}
            <Button
              appearance="subtle"
              icon={<ChevronLeft20Regular />}
              title={stepLabel(-1)}
              aria-label={stepLabel(-1)}
              onClick={() => step(-1)}
            />
            <Button appearance="subtle" onClick={() => setAnchorDate(new Date())}>
              {t.today}
            </Button>
            <Button
              appearance="subtle"
              icon={<ChevronRight20Regular />}
              title={stepLabel(1)}
              aria-label={stepLabel(1)}
              onClick={() => step(1)}
            />
            <Text
              size={400}
              weight="semibold"
              aria-live="polite"
              style={{ marginLeft: 8, textTransform: "capitalize" }}
            >
              {headerLabel}
            </Text>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
            <Button
              appearance="subtle"
              size="small"
              icon={syncing ? <Spinner size="tiny" /> : <ArrowSync20Regular />}
              onClick={syncAllCalendars}
              disabled={syncing}
            >
              {t.sync}
            </Button>
            <Button
              appearance={viewMode === "day" ? "primary" : "subtle"}
              size="small"
              aria-pressed={viewMode === "day"}
              onClick={() => setViewMode("day")}
            >
              {t.viewDay}
            </Button>
            <Button
              appearance={viewMode === "week" ? "primary" : "subtle"}
              size="small"
              aria-pressed={viewMode === "week"}
              onClick={() => setViewMode("week")}
            >
              {t.viewWeek}
            </Button>
            <Button
              appearance={viewMode === "month" ? "primary" : "subtle"}
              size="small"
              aria-pressed={viewMode === "month"}
              onClick={() => setViewMode("month")}
            >
              {t.viewMonth}
            </Button>
          </div>
        </div>

        {syncError && (
          <div
            style={{
              padding: "10px 16px",
              background: "var(--colorNeutralBackground3)",
              borderBottom: "1px solid var(--colorNeutralStroke2)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <Text size={200} style={{ color: "var(--colorPaletteRedForeground1)" }}>
              {syncError.replace("SCOPE_UPGRADE_REQUIRED: ", "")}
            </Text>
            {needsScopeUpgrade && (
              <Button
                appearance="primary"
                size="small"
                icon={<PersonAdd20Regular />}
                onClick={reconnectForCalendarScope}
              >
                {t.updateCalendarAccess}
              </Button>
            )}
          </div>
        )}

        {actionError && (
          <div
            role="alert"
            style={{
              padding: "10px 16px",
              background: "var(--colorNeutralBackground3)",
              borderBottom: "1px solid var(--colorNeutralStroke2)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
            }}
          >
            <Text size={200} style={{ color: "var(--colorPaletteRedForeground1)" }}>
              {actionError}
            </Text>
            <Button
              appearance="subtle"
              size="small"
              icon={<Dismiss20Regular />}
              title={t.dismissMessage}
              aria-label={t.dismissMessage}
              onClick={() => setActionError("")}
            />
          </div>
        )}

        {initialLoading && (
          <div className="cal-loading" role="status">
            <Spinner size="tiny" />
            <Text size={200}>{t.loading}</Text>
          </div>
        )}

        {/* MONTH GRID */}
        {viewMode === "month" && (
          <>
            <div className="cal-month-header">
              {weekdays.map((w) => (
                <div key={w} className="cal-month-header-cell">
                  {w}
                </div>
              ))}
            </div>
            <div className="cal-month-grid" ref={monthGridRef}>
              {monthDays.map((day, index) => {
                const isToday = day.toDateString() === todayStr;
                const isOtherMonth = day.getMonth() !== anchorDate.getMonth();
                const dayEvents = eventsForDay(day);
                const dayKey = toDateInput(day);
                return (
                  <div
                    key={day.toISOString()}
                    className={`cal-day-cell ${isOtherMonth ? "other-month" : ""}`}
                    data-day={dayKey}
                    role="group"
                    aria-label={`${day.toLocaleDateString(dateLocale(lang), { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, ${t.eventCount(dayEvents.length)}`}
                    aria-description={t.monthCellHint}
                    aria-current={isToday ? "date" : undefined}
                    tabIndex={dayKey === monthTabKey ? 0 : -1}
                    onFocus={() => setFocusDayKey(dayKey)}
                    onKeyDown={(e) => onMonthCellKeyDown(e, index, day)}
                    onClick={() => openCreateModal(day)}
                  >
                    <div className={`cal-day-num ${isToday ? "today" : ""}`} aria-hidden>
                      {day.getDate()}
                    </div>
                    {dayEvents.slice(0, 4).map((ev) => {
                      const color = getEventColor(ev);
                      return (
                        <div
                          key={`${ev.accountId}:${ev.calendarId}:${ev.id}`}
                          className="cal-event-pill"
                          style={{ borderLeftColor: color, background: `${color}2b`, color: "var(--colorNeutralForeground1)" }}
                          role="button"
                          tabIndex={0}
                          aria-label={eventAriaLabel(ev)}
                          onClick={(e) => {
                            e.stopPropagation();
                            openDetail(ev);
                          }}
                          onKeyDown={(e) => onEventKeyDown(e, ev)}
                          onContextMenu={(e) => openEventContextMenu(e, ev)}
                          title={ev.title}
                        >
                          <span className="cal-event-pill-text">
                            {!ev.isAllDay && (
                              <span style={{ opacity: 0.78, marginRight: 4 }}>
                                {new Date(ev.startUnixMs).toLocaleTimeString(dateLocale(lang), { hour: "2-digit", minute: "2-digit" })}
                              </span>
                            )}
                            {ev.title}
                          </span>
                          <button
                            className="cal-event-edit-btn"
                            title={t.editEvent}
                            aria-label={t.editEventNamed(ev.title)}
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditModal(ev);
                            }}
                          >
                            <Edit16Regular />
                          </button>
                        </div>
                      );
                    })}
                    {dayEvents.length > 4 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setAnchorDate(day);
                          setViewMode("day");
                        }}
                        style={{
                          background: "transparent",
                          border: "none",
                          padding: "1px 4px",
                          textAlign: "left",
                          cursor: "pointer",
                          color: "var(--colorBrandForeground1)",
                          fontSize: 11,
                          fontWeight: 600,
                        }}
                      >
                        {t.moreEvents(dayEvents.length - 4)}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}

        {/* WEEK / DAY TIME GRID */}
        {(viewMode === "week" || viewMode === "day") && (
          <>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: `56px repeat(${weekDays.length}, 1fr)`,
                borderBottom: "1px solid var(--colorNeutralStroke2)",
                background: "var(--colorNeutralBackground2)",
                flexShrink: 0,
              }}
            >
              <div />
              {weekDays.map((day) => {
                const isToday = day.toDateString() === todayStr;
                return (
                  <div
                    key={day.toISOString()}
                    style={{
                      padding: "8px 6px",
                      textAlign: "center",
                      borderLeft: "1px solid var(--colorNeutralStroke3)",
                    }}
                  >
                    <div style={{ fontSize: 11.5, opacity: 0.7 }}>
                      {day.toLocaleDateString(dateLocale(lang), { weekday: "short" })}
                    </div>
                    <div className={`cal-day-num ${isToday ? "today" : ""}`} style={{ margin: "2px auto 0" }}>
                      {day.getDate()}
                    </div>
                  </div>
                );
              })}
            </div>

            <div
              style={{
                display: "grid",
                gridTemplateColumns: `56px repeat(${weekDays.length}, 1fr)`,
                borderBottom: "1px solid var(--colorNeutralStroke2)",
                background: "var(--colorNeutralBackground1)",
                minHeight: 28,
                flexShrink: 0,
              }}
            >
              <div style={{ fontSize: 10.5, opacity: 0.55, padding: "6px 6px 0", textAlign: "right" }}>{t.allDayRow}</div>
              {weekDays.map((day) => {
                const allDayEvs = eventsForDay(day).filter((ev) => ev.isAllDay);
                return (
                  <div
                    key={`ad-${day.toISOString()}`}
                    style={{
                      borderLeft: "1px solid var(--colorNeutralStroke3)",
                      padding: 3,
                      display: "flex",
                      flexDirection: "column",
                      gap: 2,
                    }}
                  >
                    {allDayEvs.map((ev) => {
                      const color = getEventColor(ev);
                      return (
                        <div
                          key={`${ev.accountId}:${ev.calendarId}:${ev.id}`}
                          className="cal-event-pill"
                          style={{ borderLeftColor: color, background: `${color}2b`, color: "var(--colorNeutralForeground1)" }}
                          role="button"
                          tabIndex={0}
                          aria-label={eventAriaLabel(ev)}
                          title={ev.title}
                          onClick={() => openDetail(ev)}
                          onKeyDown={(e) => onEventKeyDown(e, ev)}
                          onContextMenu={(e) => openEventContextMenu(e, ev)}
                        >
                          <span className="cal-event-pill-text">{ev.title}</span>
                          <button
                            className="cal-event-edit-btn"
                            title={t.editEvent}
                            aria-label={t.editEventNamed(ev.title)}
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditModal(ev);
                            }}
                          >
                            <Edit16Regular />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            <div className="cal-time-scroll">
              <div className="cal-time-grid" style={{ gridTemplateColumns: `56px repeat(${weekDays.length}, 1fr)` }}>
                <div>
                  {HOURS.map((h) => (
                    <div key={h} className="cal-hour-label">
                      {formatHourLabel(h, lang)}
                    </div>
                  ))}
                </div>

                {weekDays.map((day) => {
                  const isToday = day.toDateString() === todayStr;
                  const timedLayout = timedLayoutByDay.get(toDateInput(day)) ?? [];
                  return (
                    // Keyboard: the day column is one tab stop (instead of 16 hour slots per
                    // day); Enter creates an event on that day at the default time 09:00.
                    <div
                      key={`col-${day.toISOString()}`}
                      className="cal-time-col"
                      role="group"
                      tabIndex={0}
                      aria-label={`${day.toLocaleDateString(dateLocale(lang), { weekday: "long", day: "numeric", month: "long", year: "numeric" })}, ${t.timedEventCount(timedLayout.length)}`}
                      aria-description={t.timeColumnHint}
                      aria-current={isToday ? "date" : undefined}
                      onKeyDown={(e) => {
                        if (e.target !== e.currentTarget) return;
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          openCreateModal(day);
                        }
                      }}
                    >
                      {HOURS.map((h) => (
                        <div key={h} className="cal-hour-slot" onClick={() => openCreateModal(day, h)} />
                      ))}

                      {isToday && nowTopPx >= 0 && nowTopPx <= GRID_HEIGHT && (
                        <div className="cal-now-line" style={{ top: nowTopPx }} />
                      )}

                      {timedLayout.map(({ ev, top, height, col, cols, cutTop, cutBottom }) => {
                        const color = getEventColor(ev);
                        const widthPct = 100 / cols;
                        const padLeft = col === 0 ? 3 : 1;
                        const padRight = col === cols - 1 ? 3 : 1;
                        return (
                          <div
                            key={`${ev.accountId}:${ev.calendarId}:${ev.id}`}
                            className="cal-time-event"
                            role="button"
                            tabIndex={0}
                            aria-label={eventAriaLabel(ev)}
                            title={`${ev.title} (${formatEventRange(ev)})`}
                            style={{
                              top,
                              height,
                              left: `calc(${col * widthPct}% + ${padLeft}px)`,
                              width: `calc(${widthPct}% - ${padLeft + padRight}px)`,
                              right: "auto",
                              borderLeftColor: color,
                              background: `${color}30`,
                              color: "var(--colorNeutralForeground1)",
                              // Flat, dashed edge where the event continues outside the visible hours.
                              ...(cutTop && {
                                borderTopLeftRadius: 0,
                                borderTopRightRadius: 0,
                                borderTop: `1px dashed ${color}`,
                              }),
                              ...(cutBottom && {
                                borderBottomLeftRadius: 0,
                                borderBottomRightRadius: 0,
                                borderBottom: `1px dashed ${color}`,
                              }),
                            }}
                            onClick={(clickEv) => {
                              clickEv.stopPropagation();
                              openDetail(ev);
                            }}
                            onKeyDown={(keyEv) => onEventKeyDown(keyEv, ev)}
                            onContextMenu={(ctxEv) => openEventContextMenu(ctxEv, ev)}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                              <div style={{ fontWeight: 600, flex: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                {ev.title}
                              </div>
                              <button
                                className="cal-event-edit-btn"
                                title={t.editEvent}
                                aria-label={t.editEventNamed(ev.title)}
                                onClick={(btnEv) => {
                                  btnEv.stopPropagation();
                                  openEditModal(ev);
                                }}
                              >
                                <Edit16Regular />
                              </button>
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                opacity: 0.78,
                                whiteSpace: "nowrap",
                                overflow: "hidden",
                                textOverflow: "ellipsis",
                              }}
                            >
                              {cutTop && <span aria-hidden>↑ </span>}
                              {formatTimeSpan(ev)}
                              {cutBottom && <span aria-hidden> ↓</span>}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>

      {/* EVENT DETAILS MODAL */}
      <Dialog open={Boolean(detailEvent)} onOpenChange={(_, d) => !d.open && !deleting && setDetailEvent(null)}>
        <DialogSurface style={{ maxWidth: 480, width: "92vw" }}>
          {detailEvent && (
            <DialogBody>
              <DialogTitle>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span
                    style={{
                      width: 12,
                      height: 12,
                      borderRadius: "50%",
                      background: getEventColor(detailEvent),
                      flexShrink: 0,
                    }}
                  />
                  <span>{detailEvent.title}</span>
                </div>
              </DialogTitle>
              <DialogContent style={{ display: "flex", flexDirection: "column", gap: 12, paddingTop: 6 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <Clock20Regular style={{ opacity: 0.75, flexShrink: 0 }} />
                  <Text size={300}>{formatEventRange(detailEvent)}</Text>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <CalendarLtr20Regular style={{ opacity: 0.75, flexShrink: 0 }} />
                  <Text size={200} style={{ opacity: 0.8 }}>
                    {calendarMetaMap.get(`${detailEvent.accountId}:${detailEvent.calendarId}`)?.summary ??
                      detailEvent.calendarId}
                    {accountEmailMap.get(detailEvent.accountId)
                      ? ` · ${accountEmailMap.get(detailEvent.accountId)}`
                      : ""}
                  </Text>
                </div>

                {detailEvent.location && (
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <Location20Regular style={{ opacity: 0.75, flexShrink: 0 }} />
                    {/^https?:\/\//i.test(detailEvent.location.trim()) ? (
                      <Button
                        appearance="transparent"
                        style={{ padding: 0, minWidth: 0, height: "auto" }}
                        onClick={() => {
                          api.openExternalUrl(detailEvent.location.trim()).catch(() => {});
                        }}
                      >
                        {detailEvent.location}
                      </Button>
                    ) : (
                      <Text size={300}>{detailEvent.location}</Text>
                    )}
                  </div>
                )}

                {detailEvent.attendees.length > 0 && (
                  <div style={{ display: "flex", alignItems: "flex-start", gap: 10 }}>
                    <People20Regular style={{ opacity: 0.75, flexShrink: 0, marginTop: 2 }} />
                    <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                      {detailEvent.attendees.map((a) => {
                        const rsvp = formatRsvpStatus(a.responseStatus, t);
                        return (
                          <div key={a.email} style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                            <Text size={200}>
                              {a.displayName ? `${a.displayName} (${a.email})` : a.email}
                            </Text>
                            {rsvp && (
                              <Text size={100} style={{ opacity: 0.72, color: rsvp.color }}>
                                · {rsvp.label}
                              </Text>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {detailEvent.description && (
                  <div
                    style={{
                      padding: 12,
                      borderRadius: 8,
                      background: "var(--colorNeutralBackground2)",
                      whiteSpace: "pre-wrap",
                      fontSize: 13,
                      lineHeight: 1.5,
                      maxHeight: 220,
                      overflowY: "auto",
                    }}
                  >
                    {detailEvent.description}
                  </div>
                )}

                {detailError && (
                  <Text role="alert" size={200} style={{ color: "var(--colorPaletteRedForeground1)" }}>
                    {detailError}
                  </Text>
                )}
              </DialogContent>
              <DialogActions>
                <Button
                  appearance="subtle"
                  icon={deleting ? <Spinner size="tiny" /> : <Delete20Regular />}
                  disabled={deleting}
                  style={{ marginRight: "auto" }}
                  onClick={() => void deleteEventById(detailEvent, setDetailError)}
                >
                  {t.delete}
                </Button>
                <Button appearance="secondary" disabled={deleting} onClick={() => setDetailEvent(null)}>
                  {t.close}
                </Button>
                <Button
                  appearance="primary"
                  icon={<Edit20Regular />}
                  disabled={deleting}
                  onClick={() => openEditModal(detailEvent)}
                >
                  {t.edit}
                </Button>
              </DialogActions>
            </DialogBody>
          )}
        </DialogSurface>
      </Dialog>

      {/* CREATE / EDIT EVENT MODAL */}
      <Dialog open={editorOpen} onOpenChange={(_, d) => !d.open && !saving && !deleting && setEditorOpen(false)}>
        <DialogSurface style={{ maxWidth: 520, width: "92vw" }}>
          <DialogBody>
            <DialogTitle>{editingId ? t.editEvent : t.newEvent}</DialogTitle>
            <DialogContent style={{ display: "flex", flexDirection: "column", gap: 10, paddingTop: 4 }}>
              {accounts.length > 1 && !editingId && (
                <Dropdown
                  value={accountEmailMap.get(editingAccountId) ?? ""}
                  onOptionSelect={(_, d) => {
                    const nextAcc = d.optionValue ?? editingAccountId;
                    setEditingAccountId(nextAcc);
                    const prim = calendars.find((c) => c.accountId === nextAcc && c.isPrimary);
                    setEditingCalendarId(prim?.id ?? "primary");
                  }}
                >
                  {accounts.map((a) => (
                    <Option key={a.id} value={a.id}>
                      {a.email}
                    </Option>
                  ))}
                </Dropdown>
              )}

              {editorCalendars.length > 0 && (
                <Dropdown
                  disabled={Boolean(editingId)}
                  value={editorCalendars.find((c) => c.id === editingCalendarId)?.summary ?? t.primaryCalendar}
                  onOptionSelect={(_, d) => setEditingCalendarId(d.optionValue ?? "primary")}
                >
                  {editorCalendars.map((c) => (
                    <Option key={c.id} value={c.id}>
                      {c.summary}
                    </Option>
                  ))}
                </Dropdown>
              )}

              <Input placeholder={t.titlePlaceholder} value={title} onChange={(_, d) => setTitle(d.value)} />
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Text size={200} style={{ width: 48 }}>{t.start}</Text>
                <Input
                  type="date"
                  aria-label={t.startDate}
                  value={dateStr}
                  onChange={(_, d) => changeStartDate(d.value)}
                  style={{ flex: 1 }}
                />
                {!isAllDay && (
                  <Input
                    type="time"
                    aria-label={t.startTime}
                    value={startTime}
                    onChange={(_, d) => setStartTime(d.value)}
                    style={{ flex: 1 }}
                  />
                )}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Text size={200} style={{ width: 48 }}>{t.end}</Text>
                <Input
                  type="date"
                  aria-label={t.endDate}
                  value={endDateStr}
                  min={dateStr}
                  onChange={(_, d) => setEndDateStr(d.value)}
                  style={{ flex: 1 }}
                />
                {!isAllDay && (
                  <Input
                    type="time"
                    aria-label={t.endTime}
                    value={endTime}
                    onChange={(_, d) => setEndTime(d.value)}
                    style={{ flex: 1 }}
                  />
                )}
              </div>
              <Checkbox label={t.allDay} checked={isAllDay} onChange={(_, d) => setIsAllDay(Boolean(d.checked))} />

              <Input placeholder={t.locationPlaceholder} value={location} onChange={(_, d) => setLocation(d.value)} />
              <Input placeholder={t.attendeesPlaceholder} value={attendees} onChange={(_, d) => setAttendees(d.value)} />

              <Dropdown
                value={
                  recurrence === "DAILY"
                    ? t.repeatDaily
                    : recurrence === "WEEKLY"
                      ? t.repeatWeekly
                      : recurrence === "MONTHLY"
                        ? t.repeatMonthly
                        : recurrence === "YEARLY"
                          ? t.repeatYearly
                          : t.repeatNone
                }
                onOptionSelect={(_, d) => setRecurrence(d.optionValue ?? "NONE")}
              >
                <Option value="NONE">{t.repeatNone}</Option>
                <Option value="DAILY">{t.repeatDaily}</Option>
                <Option value="WEEKLY">{t.repeatWeekly}</Option>
                <Option value="MONTHLY">{t.repeatMonthly}</Option>
                <Option value="YEARLY">{t.repeatYearly}</Option>
              </Dropdown>

              <Textarea placeholder={t.descriptionPlaceholder} value={description} onChange={(_, d) => setDescription(d.value)} rows={4} />

              {editorError && (
                <Text role="alert" size={200} style={{ color: "var(--colorPaletteRedForeground1)" }}>
                  {editorError}
                </Text>
              )}
            </DialogContent>
            <DialogActions>
              {editingEvent && (
                <Button
                  appearance="subtle"
                  icon={deleting ? <Spinner size="tiny" /> : <Delete20Regular />}
                  disabled={deleting || saving}
                  style={{ marginRight: "auto" }}
                  onClick={() => void deleteEventById(editingEvent, setEditorError)}
                >
                  {t.delete}
                </Button>
              )}
              <Button appearance="secondary" disabled={saving || deleting} onClick={() => setEditorOpen(false)}>
                {t.cancel}
              </Button>
              <Button appearance="primary" icon={<Save20Regular />} disabled={saving || deleting} onClick={saveEvent}>
                {saving ? t.saving : t.save}
              </Button>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}

function toDateInput(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatEventRange(ev: CalendarEvent): string {
  const longDate: Intl.DateTimeFormatOptions = { weekday: "long", day: "2-digit", month: "long", year: "numeric" };
  if (ev.isAllDay) {
    const startKey = new Date(ev.startUnixMs).toISOString().slice(0, 10);
    const lastKey = new Date(ev.endUnixMs - 86_400_000).toISOString().slice(0, 10);
    const parseLocal = (key: string) => {
      const [y, m, d] = key.split("-").map(Number);
      return new Date(y, m - 1, d);
    };
    const startFmt = parseLocal(startKey).toLocaleDateString(dateLocale(), longDate);
    if (lastKey > startKey) {
      const endFmt = parseLocal(lastKey).toLocaleDateString(dateLocale(), longDate);
      return `${startFmt} – ${endFmt} · ${calendarText.get().allDay}`;
    }
    return `${startFmt} · ${calendarText.get().allDay}`;
  }
  const s = new Date(ev.startUnixMs);
  const e = new Date(ev.endUnixMs);
  if (s.toDateString() !== e.toDateString()) {
    // Overnight / multi-day timed event: name both days.
    return `${s.toLocaleDateString(dateLocale(), longDate)}, ${formatTime(s)} – ${e.toLocaleDateString(dateLocale(), longDate)}, ${formatTime(e)}`;
  }
  return `${s.toLocaleDateString(dateLocale(), longDate)}, ${formatTime(s)} – ${formatTime(e)}`;
}

function formatHourLabel(hour: number, lang: Lang): string {
  if (lang === "de") return `${String(hour).padStart(2, "0")}:00`;
  return new Date(2024, 0, 1, hour, 0).toLocaleTimeString(dateLocale(lang), { hour: "numeric" });
}

function formatRsvpStatus(
  status: string,
  t: ReturnType<typeof calendarText.get>
): { label: string; color?: string } | null {
  switch (status) {
    case "accepted":
      return { label: t.rsvpAccepted, color: "var(--colorPaletteGreenForeground1)" };
    case "declined":
      return { label: t.rsvpDeclined, color: "var(--colorPaletteRedForeground1)" };
    case "tentative":
      return { label: t.rsvpTentative, color: "var(--colorPaletteDarkOrangeForeground1)" };
    case "needsAction":
      return { label: t.rsvpNeedsAction };
    default:
      return null;
  }
}

function formatTime(d: Date): string {
  return d.toLocaleTimeString(dateLocale(), { hour: "2-digit", minute: "2-digit" });
}

/** Short time range for a chip: "09:00 – 10:00", or with dates when it spans midnight. */
function formatTimeSpan(ev: CalendarEvent): string {
  const s = new Date(ev.startUnixMs);
  const e = new Date(ev.endUnixMs);
  if (s.toDateString() === e.toDateString()) return `${formatTime(s)} – ${formatTime(e)}`;
  const shortDate = (d: Date) => d.toLocaleDateString(dateLocale(), { day: "2-digit", month: "2-digit" });
  return `${shortDate(s)} ${formatTime(s)} – ${shortDate(e)} ${formatTime(e)}`;
}

/** Short weekday names, Monday first (German without the trailing dot: "Mo", "Di", …). */
function weekdayNames(lang: Lang): string[] {
  const fmt = new Intl.DateTimeFormat(dateLocale(lang), { weekday: "short" });
  // 1 January 2024 was a Monday.
  return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2024, 0, 1 + i)).replace(/\.$/, ""));
}

/** Whether a banner message is a load error (in either language; it may have changed since). */
function isLoadError(msg: string): boolean {
  return Object.values(calendarText.tables).some((tb) => msg.startsWith(tb.loadErrorPrefix));
}

function eventAriaLabel(ev: CalendarEvent): string {
  return `${ev.title}, ${formatEventRange(ev)}${ev.location ? `, ${ev.location}` : ""}`;
}

/**
 * Whether the event is one occurrence of a recurring series. The sync expands series with
 * `singleEvents=true` and does not store `recurringEventId`, but Google gives occurrences the
 * id `<seriesId>_<originalStart>` (e.g. `abc123_20261127T090000Z`, all-day `abc123_20261127`);
 * Google event ids themselves only use the characters a–v and 0–9, so the suffix is unambiguous.
 */
function isRecurringOccurrence(ev: CalendarEvent): boolean {
  return /_\d{8}(T\d{6}Z?)?$/.test(ev.id);
}

/** Confirmation before deleting an event; the deletion also happens in Google Kalender. */
async function confirmDeleteEvent(ev: CalendarEvent): Promise<boolean> {
  const t = calendarText.get();
  const name = ev.title.trim() || t.untitled;
  let text: string;
  if (isRecurringOccurrence(ev)) {
    text = t.confirmDeleteOccurrence(name, formatEventRange(ev));
  } else if (ev.recurrenceRule) {
    text = t.confirmDeleteSeries(name);
  } else {
    text = t.confirmDeleteSingle(name, formatEventRange(ev));
  }
  return ask(text, { title: t.deleteEvent, kind: "warning", okLabel: t.delete, cancelLabel: t.cancel });
}

/**
 * Lays out the timed events of one day column:
 * - clips each event to this day (continuation days start at 00:00, the first day ends at
 *   midnight) and then to the visible hours START_HOUR–END_HOUR; `cutTop`/`cutBottom` mark
 *   the clipped edges. Events completely outside the visible hours are pinned as a minimum
 *   height chip to the top or bottom edge so they stay reachable.
 * - places overlapping events side by side: sorted by top, split into clusters of
 *   transitively overlapping events, each event goes into the first free column of its
 *   cluster, and all events of a cluster share its column count (width = 1/columns).
 *   Sorting dominates: O(n log n) plus O(n · columns).
 * Overlap is decided on the drawn pixel boxes, so short events stretched to the minimum
 * height don't cover each other either.
 */
function layoutTimedDay(day: Date, evs: CalendarEvent[]): TimedLayoutItem[] {
  const y = day.getFullYear();
  const m = day.getMonth();
  const d = day.getDate();
  const dayStart = new Date(y, m, d).getTime();
  const dayEnd = new Date(y, m, d + 1).getTime(); // DST-safe next midnight
  const visStart = new Date(y, m, d, START_HOUR).getTime();
  const visEnd = new Date(y, m, d, END_HOUR).getTime();
  const clamp = (v: number) => Math.min(visEnd, Math.max(visStart, v));

  const items: TimedLayoutItem[] = evs.map((ev) => {
    const segStart = Math.max(ev.startUnixMs, dayStart);
    const segEnd = Math.min(Math.max(ev.endUnixMs, ev.startUnixMs), dayEnd);
    const vs = clamp(segStart);
    const ve = clamp(segEnd);
    const height = Math.max(MIN_EVENT_HEIGHT, ((ve - vs) / HOUR_MS) * HOUR_HEIGHT - 2);
    let top = ((vs - visStart) / HOUR_MS) * HOUR_HEIGHT;
    if (top + height > GRID_HEIGHT) top = Math.max(0, GRID_HEIGHT - height);
    return { ev, top, height, col: 0, cols: 1, cutTop: segStart < visStart, cutBottom: segEnd > visEnd };
  });

  items.sort((a, b) => a.top - b.top || b.top + b.height - (a.top + a.height));

  let cluster: TimedLayoutItem[] = [];
  let columnEnds: number[] = [];
  let clusterEnd = -Infinity;
  const closeCluster = () => {
    for (const it of cluster) it.cols = columnEnds.length;
    cluster = [];
    columnEnds = [];
    clusterEnd = -Infinity;
  };
  for (const it of items) {
    const bottom = it.top + it.height;
    if (cluster.length > 0 && it.top >= clusterEnd) closeCluster();
    let col = columnEnds.findIndex((end) => end <= it.top);
    if (col === -1) {
      col = columnEnds.length;
      columnEnds.push(bottom);
    } else {
      columnEnds[col] = bottom;
    }
    it.col = col;
    cluster.push(it);
    clusterEnd = Math.max(clusterEnd, bottom);
  }
  closeCluster();
  return items;
}
