import { useEffect, useMemo, useState } from "react";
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

interface Props {
  accounts: Account[];
  activeAccount: Account | null;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  refreshTick: number;
  prefillMail: MailMessage | null;
  onConsumePrefill: () => void;
}

type ViewMode = "month" | "week" | "day";
const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
const START_HOUR = 6;
const END_HOUR = 22;
const HOUR_HEIGHT = 54;
const HOURS = Array.from({ length: END_HOUR - START_HOUR }, (_, i) => START_HOUR + i);

export function CalendarView({ accounts, activeAccount, sidebarOpen, onToggleSidebar, refreshTick, prefillMail, onConsumePrefill }: Props) {
  const [viewMode, setViewMode] = useState<ViewMode>("month");
  const [anchorDate, setAnchorDate] = useState(() => new Date());
  const [calendars, setCalendars] = useState<CalendarInfo[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [sidebarWidth, setSidebarWidth] = useState(() => loadPaneWidth("cal.sidebar", 235, 180, 360));

  // Detail modal
  const [detailEvent, setDetailEvent] = useState<CalendarEvent | null>(null);

  // Create / Edit modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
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
    setDescription(`Aus E-Mail von ${prefillMail.fromRaw}:\n\n${prefillMail.snippet}`);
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
        headerLabel: d.toLocaleDateString("de-DE", { month: "long", year: "numeric" }),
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
        headerLabel: `${wDays[0].toLocaleDateString("de-DE", { day: "2-digit", month: "short" })} – ${wDays[6].toLocaleDateString("de-DE", { day: "2-digit", month: "short", year: "numeric" })}`,
        monthDays: mDays,
        weekDays: wDays,
      };
    }

    const dayEnd = new Date(d);
    dayEnd.setHours(23, 59, 59, 999);
    return {
      rangeStart: d,
      rangeEnd: dayEnd,
      headerLabel: d.toLocaleDateString("de-DE", { weekday: "long", day: "2-digit", month: "long", year: "numeric" }),
      monthDays: mDays,
      weekDays: [d],
    };
  }, [anchorDate, viewMode]);

  const loadLocal = async () => {
    if (accounts.length === 0) {
      setCalendars([]);
      setEvents([]);
      return;
    }
    const [cals, evs] = await Promise.all([
      api.listCalendars(null),
      api.listCalendarEvents(null, rangeStart.getTime() - 86_400_000, rangeEnd.getTime() + 86_400_000),
    ]);
    setCalendars(cals);
    setEvents(evs);
  };

  const syncAllCalendars = async () => {
    if (accounts.length === 0) return;
    setSyncing(true);
    setSyncError("");
    try {
      await api.syncCalendarNow(null);
      await loadLocal();
    } catch (e) {
      setSyncError(String(e));
      await loadLocal();
    } finally {
      setSyncing(false);
    }
  };

  const reconnectForCalendarScope = async () => {
    setSyncing(true);
    setSyncError("");
    try {
      await api.connectGoogleAccount();
      await api.syncCalendarNow(null);
      await loadLocal();
    } catch (e) {
      setSyncError(String(e));
    } finally {
      setSyncing(false);
    }
  };

  const toggleCalendar = async (cal: CalendarInfo) => {
    await api.setCalendarVisibility(cal.accountId, cal.id, !cal.isVisible);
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
    const accId = accountId ?? activeAccount?.id ?? accounts[0]?.id ?? "";
    const primary = calendars.find((c) => c.accountId === accId && c.isPrimary);
    setDetailEvent(null);
    setEditingId(null);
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
    const next = new Date(anchorDate);
    if (viewMode === "day") next.setDate(next.getDate() + dir);
    else if (viewMode === "week") next.setDate(next.getDate() + dir * 7);
    else next.setMonth(next.getMonth() + dir);
    setAnchorDate(next);
  };

  const saveEvent = async () => {
    if (!editingAccountId || !title.trim()) {
      setEditorError("Bitte einen Titel eingeben.");
      return;
    }
    let startIso: string;
    let endIso: string;
    if (isAllDay) {
      if (endDateStr < dateStr) {
        setEditorError("Das Ende darf nicht vor dem Beginn liegen.");
        return;
      }
      // Google expects the day after the last day (exclusive end).
      const exclusiveEnd = new Date(`${endDateStr}T00:00:00`);
      exclusiveEnd.setDate(exclusiveEnd.getDate() + 1);
      startIso = dateStr;
      endIso = toDateInput(exclusiveEnd);
    } else {
      const start = new Date(`${dateStr}T${startTime}:00`);
      const end = new Date(`${endDateStr}T${endTime}:00`);
      if (!(end > start)) {
        setEditorError("Das Ende muss nach dem Beginn liegen.");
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

  const deleteEventById = async (ev: CalendarEvent) => {
    try {
      await api.deleteCalendarEvent(ev.accountId, ev.id, ev.calendarId);
      if (detailEvent?.id === ev.id) setDetailEvent(null);
      if (editingId === ev.id) setEditorOpen(false);
      await loadLocal();
    } catch (e) {
      setSyncError(String(e));
    }
  };

  const openEventContextMenu = (e: React.MouseEvent, ev: CalendarEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: "Details anzeigen", icon: <CalendarLtr20Regular />, onClick: () => setDetailEvent(ev) },
        { label: "Termin bearbeiten", icon: <Edit20Regular />, onClick: () => openEditModal(ev) },
        {
          label: "Titel & Zeit kopieren",
          icon: <Copy20Regular />,
          onClick: () =>
            navigator.clipboard.writeText(`${ev.title} (${formatEventRange(ev)})`),
        },
        { type: "separator" },
        { label: "Termin löschen", icon: <Delete20Regular />, danger: true, onClick: () => deleteEventById(ev) },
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
      const localEnd = localStart + 86_400_000 - 1;
      map.set(
        dayKey,
        prepared
          .filter(({ ev, startKey, endKey }) =>
            ev.isAllDay
              ? dayKey >= startKey && dayKey < endKey
              : ev.endUnixMs > localStart && ev.startUnixMs <= localEnd
          )
          .map(({ ev }) => ev)
      );
    }
    return map;
  }, [events, monthDays, weekDays]);

  const eventsForDay = (day: Date): CalendarEvent[] => eventsByDay.get(toDateInput(day)) ?? [];

  const getEventColor = (ev: CalendarEvent) =>
    calendarMetaMap.get(`${ev.accountId}:${ev.calendarId}`)?.colorHex ?? "#0f6cbd";

  const todayStr = new Date().toDateString();
  const now = new Date();
  const nowMinutes = (now.getHours() - START_HOUR) * 60 + now.getMinutes();
  const nowTopPx = (nowMinutes / 60) * HOUR_HEIGHT;
  const needsScopeUpgrade = syncError.includes("SCOPE_UPGRADE_REQUIRED") || syncError.includes("403");
  const editorCalendars = calendars.filter((c) => c.accountId === editingAccountId);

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
              Neuer Termin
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
                      Keine Kalender geladen
                    </Text>
                  )}

                  {accCals.map((cal) => (
                    <div
                      key={`${cal.accountId}:${cal.id}`}
                      onClick={() => toggleCalendar(cal)}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "4px 6px",
                        borderRadius: 8,
                        cursor: "pointer",
                      }}
                    >
                      <Checkbox checked={cal.isVisible} onChange={() => {}} style={{ pointerEvents: "none" }} />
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
      <div className="cal-main">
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
              title={sidebarOpen ? "Kalenderleiste ausblenden" : "Kalenderleiste einblenden"}
              onClick={onToggleSidebar}
            />
            {!sidebarOpen && (
              <Button appearance="primary" size="small" icon={<Add20Regular />} onClick={() => openCreateModal()}>
                Neuer Termin
              </Button>
            )}
            <Button appearance="subtle" icon={<ChevronLeft20Regular />} onClick={() => step(-1)} />
            <Button appearance="subtle" onClick={() => setAnchorDate(new Date())}>
              Heute
            </Button>
            <Button appearance="subtle" icon={<ChevronRight20Regular />} onClick={() => step(1)} />
            <Text size={400} weight="semibold" style={{ marginLeft: 8, textTransform: "capitalize" }}>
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
              Sync
            </Button>
            <Button appearance={viewMode === "day" ? "primary" : "subtle"} size="small" onClick={() => setViewMode("day")}>
              Tag
            </Button>
            <Button appearance={viewMode === "week" ? "primary" : "subtle"} size="small" onClick={() => setViewMode("week")}>
              Woche
            </Button>
            <Button appearance={viewMode === "month" ? "primary" : "subtle"} size="small" onClick={() => setViewMode("month")}>
              Monat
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
                Kalender-Rechte aktualisieren
              </Button>
            )}
          </div>
        )}

        {/* MONTH GRID */}
        {viewMode === "month" && (
          <>
            <div className="cal-month-header">
              {WEEKDAYS.map((w) => (
                <div key={w} className="cal-month-header-cell">
                  {w}
                </div>
              ))}
            </div>
            <div className="cal-month-grid">
              {monthDays.map((day) => {
                const isToday = day.toDateString() === todayStr;
                const isOtherMonth = day.getMonth() !== anchorDate.getMonth();
                const dayEvents = eventsForDay(day);
                return (
                  <div
                    key={day.toISOString()}
                    className={`cal-day-cell ${isOtherMonth ? "other-month" : ""}`}
                    onClick={() => openCreateModal(day)}
                  >
                    <div className={`cal-day-num ${isToday ? "today" : ""}`}>{day.getDate()}</div>
                    {dayEvents.slice(0, 4).map((ev) => {
                      const color = getEventColor(ev);
                      return (
                        <div
                          key={`${ev.accountId}:${ev.calendarId}:${ev.id}`}
                          className="cal-event-pill"
                          style={{ borderLeftColor: color, background: `${color}2b`, color: "var(--colorNeutralForeground1)" }}
                          onClick={(e) => {
                            e.stopPropagation();
                            setDetailEvent(ev);
                          }}
                          onContextMenu={(e) => openEventContextMenu(e, ev)}
                          title={ev.title}
                        >
                          <span className="cal-event-pill-text">
                            {!ev.isAllDay && (
                              <span style={{ opacity: 0.78, marginRight: 4 }}>
                                {new Date(ev.startUnixMs).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}
                              </span>
                            )}
                            {ev.title}
                          </span>
                          <button
                            className="cal-event-edit-btn"
                            title="Termin bearbeiten"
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
                      <Text size={100} style={{ opacity: 0.65, paddingLeft: 4 }}>
                        +{dayEvents.length - 4} weitere
                      </Text>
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
                      {day.toLocaleDateString("de-DE", { weekday: "short" })}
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
              <div style={{ fontSize: 10.5, opacity: 0.55, padding: "6px 6px 0", textAlign: "right" }}>Tag</div>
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
                          onClick={() => setDetailEvent(ev)}
                          onContextMenu={(e) => openEventContextMenu(e, ev)}
                        >
                          <span className="cal-event-pill-text">{ev.title}</span>
                          <button
                            className="cal-event-edit-btn"
                            title="Termin bearbeiten"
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
                      {String(h).padStart(2, "0")}:00
                    </div>
                  ))}
                </div>

                {weekDays.map((day) => {
                  const isToday = day.toDateString() === todayStr;
                  const timedEvents = eventsForDay(day).filter((ev) => !ev.isAllDay);
                  return (
                    <div key={`col-${day.toISOString()}`} className="cal-time-col">
                      {HOURS.map((h) => (
                        <div key={h} className="cal-hour-slot" onClick={() => openCreateModal(day, h)} />
                      ))}

                      {isToday && nowTopPx >= 0 && nowTopPx <= HOURS.length * HOUR_HEIGHT && (
                        <div className="cal-now-line" style={{ top: nowTopPx }} />
                      )}

                      {timedEvents.map((ev) => {
                        const s = new Date(ev.startUnixMs);
                        const e = new Date(ev.endUnixMs);
                        const startMin = (s.getHours() - START_HOUR) * 60 + s.getMinutes();
                        const durMin = Math.max(30, (e.getTime() - s.getTime()) / 60_000);
                        const top = Math.max(0, (startMin / 60) * HOUR_HEIGHT);
                        const height = Math.max(26, (durMin / 60) * HOUR_HEIGHT - 2);
                        const color = getEventColor(ev);
                        return (
                          <div
                            key={`${ev.accountId}:${ev.calendarId}:${ev.id}`}
                            className="cal-time-event"
                            style={{
                              top,
                              height,
                              borderLeftColor: color,
                              background: `${color}30`,
                              color: "var(--colorNeutralForeground1)",
                            }}
                            onClick={(clickEv) => {
                              clickEv.stopPropagation();
                              setDetailEvent(ev);
                            }}
                            onContextMenu={(ctxEv) => openEventContextMenu(ctxEv, ev)}
                          >
                            <div style={{ display: "flex", alignItems: "center", gap: 4 }}>
                              <div style={{ fontWeight: 600, flex: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                                {ev.title}
                              </div>
                              <button
                                className="cal-event-edit-btn"
                                title="Termin bearbeiten"
                                onClick={(btnEv) => {
                                  btnEv.stopPropagation();
                                  openEditModal(ev);
                                }}
                              >
                                <Edit16Regular />
                              </button>
                            </div>
                            <div style={{ fontSize: 11, opacity: 0.78 }}>
                              {s.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })} –{" "}
                              {e.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}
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
      <Dialog open={Boolean(detailEvent)} onOpenChange={(_, d) => !d.open && setDetailEvent(null)}>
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
                    {detailEvent.location.startsWith("http") ? (
                      <Button
                        appearance="transparent"
                        style={{ padding: 0, minWidth: 0, height: "auto" }}
                        onClick={() => api.openExternalUrl(detailEvent.location)}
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
                    <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                      {detailEvent.attendees.map((a) => (
                        <Text key={a.email} size={200}>
                          {a.displayName ? `${a.displayName} (${a.email})` : a.email}
                        </Text>
                      ))}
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
              </DialogContent>
              <DialogActions>
                <Button
                  appearance="subtle"
                  icon={<Delete20Regular />}
                  onClick={() => deleteEventById(detailEvent)}
                >
                  Löschen
                </Button>
                <Button
                  appearance="primary"
                  icon={<Edit20Regular />}
                  onClick={() => openEditModal(detailEvent)}
                >
                  Bearbeiten
                </Button>
              </DialogActions>
            </DialogBody>
          )}
        </DialogSurface>
      </Dialog>

      {/* CREATE / EDIT EVENT MODAL */}
      <Dialog open={editorOpen} onOpenChange={(_, d) => !d.open && setEditorOpen(false)}>
        <DialogSurface style={{ maxWidth: 520, width: "92vw" }}>
          <DialogBody>
            <DialogTitle>{editingId ? "Termin bearbeiten" : "Neuer Termin"}</DialogTitle>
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
                  value={editorCalendars.find((c) => c.id === editingCalendarId)?.summary ?? "Primärer Kalender"}
                  onOptionSelect={(_, d) => setEditingCalendarId(d.optionValue ?? "primary")}
                >
                  {editorCalendars.map((c) => (
                    <Option key={c.id} value={c.id}>
                      {c.summary}
                    </Option>
                  ))}
                </Dropdown>
              )}

              <Input placeholder="Titel" value={title} onChange={(_, d) => setTitle(d.value)} />
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Text size={200} style={{ width: 48 }}>Beginn</Text>
                <Input
                  type="date"
                  aria-label="Startdatum"
                  value={dateStr}
                  onChange={(_, d) => changeStartDate(d.value)}
                  style={{ flex: 1 }}
                />
                {!isAllDay && (
                  <Input
                    type="time"
                    aria-label="Startzeit"
                    value={startTime}
                    onChange={(_, d) => setStartTime(d.value)}
                    style={{ flex: 1 }}
                  />
                )}
              </div>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Text size={200} style={{ width: 48 }}>Ende</Text>
                <Input
                  type="date"
                  aria-label="Enddatum"
                  value={endDateStr}
                  min={dateStr}
                  onChange={(_, d) => setEndDateStr(d.value)}
                  style={{ flex: 1 }}
                />
                {!isAllDay && (
                  <Input
                    type="time"
                    aria-label="Endzeit"
                    value={endTime}
                    onChange={(_, d) => setEndTime(d.value)}
                    style={{ flex: 1 }}
                  />
                )}
              </div>
              <Checkbox label="Ganztägig" checked={isAllDay} onChange={(_, d) => setIsAllDay(Boolean(d.checked))} />

              <Input placeholder="Ort / Meeting-Link" value={location} onChange={(_, d) => setLocation(d.value)} />
              <Input placeholder="Teilnehmer (E-Mails, kommagetrennt)" value={attendees} onChange={(_, d) => setAttendees(d.value)} />

              <Dropdown
                value={
                  recurrence === "DAILY"
                    ? "Täglich"
                    : recurrence === "WEEKLY"
                      ? "Wöchentlich"
                      : recurrence === "MONTHLY"
                        ? "Monatlich"
                        : "Einmalig"
                }
                onOptionSelect={(_, d) => setRecurrence(d.optionValue ?? "NONE")}
              >
                <Option value="NONE">Einmalig</Option>
                <Option value="DAILY">Täglich</Option>
                <Option value="WEEKLY">Wöchentlich</Option>
                <Option value="MONTHLY">Monatlich</Option>
              </Dropdown>

              <Textarea placeholder="Beschreibung" value={description} onChange={(_, d) => setDescription(d.value)} rows={4} />

              {editorError && (
                <Text size={200} style={{ color: "var(--colorPaletteRedForeground1)" }}>
                  {editorError}
                </Text>
              )}
            </DialogContent>
            <DialogActions>
              <Button appearance="secondary" onClick={() => setEditorOpen(false)}>
                Abbrechen
              </Button>
              <Button appearance="primary" icon={<Save20Regular />} disabled={saving} onClick={saveEvent}>
                {saving ? "Speichere..." : "Speichern"}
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
  if (ev.isAllDay) {
    const startKey = new Date(ev.startUnixMs).toISOString().slice(0, 10);
    const [y, m, d] = startKey.split("-").map(Number);
    const localDate = new Date(y, m - 1, d);
    return `${localDate.toLocaleDateString("de-DE", { weekday: "long", day: "2-digit", month: "long", year: "numeric" })} · Ganztägig`;
  }
  const s = new Date(ev.startUnixMs);
  const e = new Date(ev.endUnixMs);
  return `${s.toLocaleDateString("de-DE", { weekday: "long", day: "2-digit", month: "long", year: "numeric" })}, ${s.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })} – ${e.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" })}`;
}
