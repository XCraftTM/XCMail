import { defineMessages } from "../index";

/** Texts of the calendar view (src/views/CalendarView.tsx). */
export const calendarText = defineMessages({
  de: {
    // Toolbar / sidebar
    newEvent: "Neuer Termin",
    noCalendarsLoaded: "Keine Kalender geladen",
    showCalendar: (name: string) => `Kalender ${name} anzeigen`,
    hideSidebar: "Kalenderleiste ausblenden",
    showSidebar: "Kalenderleiste einblenden",
    today: "Heute",
    sync: "Sync",
    viewDay: "Tag",
    viewWeek: "Woche",
    viewMonth: "Monat",
    prevDay: "Vorheriger Tag",
    nextDay: "Nächster Tag",
    prevWeek: "Vorherige Woche",
    nextWeek: "Nächste Woche",
    prevMonth: "Vorheriger Monat",
    nextMonth: "Nächster Monat",
    updateCalendarAccess: "Kalender-Rechte aktualisieren",
    dismissMessage: "Meldung schließen",
    loading: "Kalender wird geladen…",

    // Errors
    loadErrorPrefix: "Kalender konnten nicht geladen werden: ",
    visibilityError: (name: string, err: string) =>
      `Sichtbarkeit von „${name}" konnte nicht geändert werden: ${err}`,
    deleteError: (title: string, err: string) => `Termin „${title}" konnte nicht gelöscht werden: ${err}`,
    titleRequired: "Bitte einen Titel eingeben.",
    accountRequired: "Kein Google-Konto verbunden.",
    dateRequired: "Bitte ein gültiges Datum eingeben.",
    endBeforeStart: "Das Ende darf nicht vor dem Beginn liegen.",
    endNotAfterStart: "Das Ende muss nach dem Beginn liegen.",

    // Prefill from a mail
    prefillDescription: (from: string, snippet: string) => `Aus E-Mail von ${from}:\n\n${snippet}`,

    // Context menu
    showDetails: "Details anzeigen",
    editEvent: "Termin bearbeiten",
    copyTitleAndTime: "Titel & Zeit kopieren",
    deleteEvent: "Termin löschen",

    // Grid
    monthCellHint: "Eingabetaste: neuer Termin an diesem Tag. Pfeiltasten: anderer Tag.",
    timeColumnHint: "Eingabetaste: neuer Termin an diesem Tag um 09:00.",
    editEventNamed: (title: string) => `${title} bearbeiten`,
    moreEvents: (n: number) => `+${n} weitere`,
    allDayRow: "Tag",
    eventCount: (n: number) => (n === 0 ? "keine Termine" : n === 1 ? "1 Termin" : `${n} Termine`),
    timedEventCount: (n: number) =>
      `${n === 0 ? "keine Termine" : n === 1 ? "1 Termin" : `${n} Termine`} mit Uhrzeit`,
    allDay: "Ganztägig",

    // Detail / editor dialogs
    delete: "Löschen",
    edit: "Bearbeiten",
    close: "Schließen",
    cancel: "Abbrechen",
    save: "Speichern",
    saving: "Speichere...",
    rsvpAccepted: "Zugesagt",
    rsvpDeclined: "Abgesagt",
    rsvpTentative: "Vielleicht",
    rsvpNeedsAction: "Ausstehend",
    primaryCalendar: "Primärer Kalender",
    titlePlaceholder: "Titel",
    start: "Beginn",
    startDate: "Startdatum",
    startTime: "Startzeit",
    end: "Ende",
    endDate: "Enddatum",
    endTime: "Endzeit",
    locationPlaceholder: "Ort / Meeting-Link",
    attendeesPlaceholder: "Teilnehmer (E-Mails, kommagetrennt)",
    repeatNone: "Einmalig",
    repeatDaily: "Täglich",
    repeatWeekly: "Wöchentlich",
    repeatMonthly: "Monatlich",
    repeatYearly: "Jährlich",
    descriptionPlaceholder: "Beschreibung",

    // Delete confirmation
    untitled: "(Ohne Titel)",
    confirmDeleteOccurrence: (name: string, when: string) =>
      `Soll dieses Vorkommen der Terminserie „${name}" (${when}) gelöscht werden?\n\n` +
      "Es wird auch in Google Kalender gelöscht. Die übrigen Termine der Serie bleiben erhalten.",
    confirmDeleteSeries: (name: string) =>
      `Soll die gesamte Terminserie „${name}" gelöscht werden?\n\n` +
      "Alle Termine der Serie werden auch in Google Kalender gelöscht.",
    confirmDeleteSingle: (name: string, when: string) =>
      `Soll der Termin „${name}" (${when}) gelöscht werden?\n\nEr wird auch in Google Kalender gelöscht.`,
  },
  en: {
    // Toolbar / sidebar
    newEvent: "New event",
    noCalendarsLoaded: "No calendars loaded",
    showCalendar: (name: string) => `Show calendar ${name}`,
    hideSidebar: "Hide calendar pane",
    showSidebar: "Show calendar pane",
    today: "Today",
    sync: "Sync",
    viewDay: "Day",
    viewWeek: "Week",
    viewMonth: "Month",
    prevDay: "Previous day",
    nextDay: "Next day",
    prevWeek: "Previous week",
    nextWeek: "Next week",
    prevMonth: "Previous month",
    nextMonth: "Next month",
    updateCalendarAccess: "Update calendar permissions",
    dismissMessage: "Dismiss message",
    loading: "Loading calendar…",

    // Errors
    loadErrorPrefix: "Couldn't load calendars: ",
    visibilityError: (name: string, err: string) => `Couldn't change the visibility of "${name}": ${err}`,
    deleteError: (title: string, err: string) => `Couldn't delete event "${title}": ${err}`,
    titleRequired: "Please enter a title.",
    accountRequired: "No Google account connected.",
    dateRequired: "Please enter a valid date.",
    endBeforeStart: "The end can't be before the start.",
    endNotAfterStart: "The end must be after the start.",

    // Prefill from a mail
    prefillDescription: (from: string, snippet: string) => `From email by ${from}:\n\n${snippet}`,

    // Context menu
    showDetails: "Show details",
    editEvent: "Edit event",
    copyTitleAndTime: "Copy title & time",
    deleteEvent: "Delete event",

    // Grid
    monthCellHint: "Enter: new event on this day. Arrow keys: another day.",
    timeColumnHint: "Enter: new event on this day at 09:00.",
    editEventNamed: (title: string) => `Edit ${title}`,
    moreEvents: (n: number) => `+${n} more`,
    allDayRow: "All day",
    eventCount: (n: number) => (n === 0 ? "no events" : n === 1 ? "1 event" : `${n} events`),
    timedEventCount: (n: number) => (n === 0 ? "no timed events" : n === 1 ? "1 timed event" : `${n} timed events`),
    allDay: "All day",

    // Detail / editor dialogs
    delete: "Delete",
    edit: "Edit",
    close: "Close",
    cancel: "Cancel",
    save: "Save",
    saving: "Saving...",
    rsvpAccepted: "Accepted",
    rsvpDeclined: "Declined",
    rsvpTentative: "Tentative",
    rsvpNeedsAction: "Pending",
    primaryCalendar: "Primary calendar",
    titlePlaceholder: "Title",
    start: "Start",
    startDate: "Start date",
    startTime: "Start time",
    end: "End",
    endDate: "End date",
    endTime: "End time",
    locationPlaceholder: "Location / meeting link",
    attendeesPlaceholder: "Guests (emails, comma-separated)",
    repeatNone: "Does not repeat",
    repeatDaily: "Daily",
    repeatWeekly: "Weekly",
    repeatMonthly: "Monthly",
    repeatYearly: "Yearly",
    descriptionPlaceholder: "Description",

    // Delete confirmation
    untitled: "(No title)",
    confirmDeleteOccurrence: (name: string, when: string) =>
      `Delete this occurrence of the series "${name}" (${when})?\n\n` +
      "It will also be deleted in Google Calendar. The other events in the series are kept.",
    confirmDeleteSeries: (name: string) =>
      `Delete the entire series "${name}"?\n\n` + "All events in the series will also be deleted in Google Calendar.",
    confirmDeleteSingle: (name: string, when: string) =>
      `Delete the event "${name}" (${when})?\n\nIt will also be deleted in Google Calendar.`,
  },
});
