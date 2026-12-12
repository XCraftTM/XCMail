import { defineMessages } from "..";

/** Texts of the app shell (App.tsx): top bar, banners, nav rail, close-draft dialog, toasts. */
export const appText = defineMessages({
  de: {
    // Toasts
    updateFailed: "Update fehlgeschlagen",
    gmailHits: (n: number) => `${n} Treffer aus Gmail geladen`,
    noMoreGmailHits: "Keine weiteren Treffer in Gmail",
    gmailSearchFailed: "Gmail-Suche fehlgeschlagen",
    draftSaved: "Entwurf gespeichert",
    draftSaveFailed: "Entwurf konnte nicht gespeichert werden",

    // Top bar
    clearSearch: "Suche löschen",
    clearSearchTitle: "Suche löschen (Esc)",
    searchAria: "In E-Mails suchen",
    searchPlaceholder: "In E-Mails suchen (Strg+F · Enter für Gmail-Suche)…",
    searchPlaceholderLocal: "In E-Mails suchen (Strg+F)…",
    syncTooltip: "Synchronisieren (F5)",

    // Update banner
    updateAvailable: (version: string) => `XCMail ${version} ist verfügbar`,
    updateBody: (current: string) =>
      `Du nutzt ${current}. Das Update wird heruntergeladen, geprüft und installiert; XCMail startet danach neu.`,
    downloading: "Update wird heruntergeladen…",
    downloadingPercent: (percent: number) => `Update wird heruntergeladen… ${percent} %`,
    installing: "Update wird installiert…",
    later: "Später",
    updateNow: "Jetzt aktualisieren",

    // Offline / sync banner
    offline: "Offline",
    syncFailed: "Synchronisierung fehlgeschlagen",
    offlineBody: "Keine Internetverbindung. Gespeicherte E-Mails bleiben lesbar; Änderungen sind erst wieder online möglich.",
    dismiss: "Hinweis schließen",
    retry: "Erneut versuchen",

    // Nav rail
    navMail: "E-Mail (erneut klicken: Sidebar ein-/ausblenden)",
    navCalendar: "Kalender (erneut klicken: Sidebar ein-/ausblenden)",
    navContacts: "Kontakte",
    navSettings: "Konten & Einstellungen",

    // Close-draft dialog
    unsentTitle: "Nachricht nicht gesendet",
    unsentBody:
      "Diese Nachricht wurde noch nicht gesendet oder gespeichert. Möchtest du sie als Entwurf speichern oder verwerfen?",
    cancel: "Abbrechen",
    discard: "Verwerfen",
    saving: "Speichere...",
    saveAsDraft: "Als Entwurf speichern",
  },
  en: {
    updateFailed: "Update failed",
    gmailHits: (n: number) => `Loaded ${n} ${n === 1 ? "result" : "results"} from Gmail`,
    noMoreGmailHits: "No more results in Gmail",
    gmailSearchFailed: "Gmail search failed",
    draftSaved: "Draft saved",
    draftSaveFailed: "Couldn't save the draft",

    clearSearch: "Clear search",
    clearSearchTitle: "Clear search (Esc)",
    searchAria: "Search emails",
    searchPlaceholder: "Search emails (Ctrl+F · Enter to search Gmail)…",
    searchPlaceholderLocal: "Search emails (Ctrl+F)…",
    syncTooltip: "Sync (F5)",

    updateAvailable: (version: string) => `XCMail ${version} is available`,
    updateBody: (current: string) =>
      `You're using ${current}. The update is downloaded, verified and installed; XCMail then restarts.`,
    downloading: "Downloading update…",
    downloadingPercent: (percent: number) => `Downloading update… ${percent}%`,
    installing: "Installing update…",
    later: "Later",
    updateNow: "Update now",

    offline: "Offline",
    syncFailed: "Sync failed",
    offlineBody: "No internet connection. Saved emails stay readable; changes are possible again once you're online.",
    dismiss: "Dismiss",
    retry: "Try again",

    navMail: "Mail (click again to show/hide the sidebar)",
    navCalendar: "Calendar (click again to show/hide the sidebar)",
    navContacts: "Contacts",
    navSettings: "Accounts & settings",

    unsentTitle: "Message not sent",
    unsentBody: "This message hasn't been sent or saved yet. Do you want to save it as a draft or discard it?",
    cancel: "Cancel",
    discard: "Discard",
    saving: "Saving...",
    saveAsDraft: "Save as draft",
  },
});
