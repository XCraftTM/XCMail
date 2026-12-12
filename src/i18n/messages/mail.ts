import { dateLocale, defineMessages, getLang, type Lang } from "..";

/**
 * Names of the standard folders the app names itself, keyed by folder id. Server folder
 * names (IMAP archive / custom folders) come from the backend and are not translated.
 */
export const folderText = defineMessages({
  de: {
    ALL_INBOXES: "Alle Posteingänge",
    INBOX: "Posteingang",
    PRIMARY: "Allgemein",
    CATEGORY_PROMOTIONS: "Werbung",
    CATEGORY_SOCIAL: "Soziale Netzwerke",
    CATEGORY_UPDATES: "Benachrichtigungen",
    STARRED: "Markiert",
    IMPORTANT: "Wichtig",
    SENT: "Gesendet",
    DRAFT: "Entwürfe",
    ALL: "Alle E-Mails",
    TRASH: "Papierkorb",
    SPAM: "Spam",
  },
  en: {
    ALL_INBOXES: "All inboxes",
    INBOX: "Inbox",
    PRIMARY: "Primary",
    CATEGORY_PROMOTIONS: "Promotions",
    CATEGORY_SOCIAL: "Social",
    CATEGORY_UPDATES: "Updates",
    STARRED: "Starred",
    IMPORTANT: "Important",
    SENT: "Sent",
    DRAFT: "Drafts",
    ALL: "All mail",
    TRASH: "Trash",
    SPAM: "Spam",
  },
});

export type StandardFolderId = keyof typeof folderText.tables.de;

/** The translated name of a standard folder id, or undefined for any other id. */
export function standardFolderName(folderId: string, names = folderText.get()): string | undefined {
  return Object.prototype.hasOwnProperty.call(names, folderId) ? names[folderId as StandardFolderId] : undefined;
}

export const mailText = defineMessages({
  de: {
    // Thread / message actions
    reply: "Antworten",
    replyAll: "Allen antworten",
    forward: "Weiterleiten",
    archive: "Archivieren",
    delete: "Löschen",
    archiveWithKey: "Archivieren (E)",
    deleteWithKey: "Löschen (Entf)",
    markRead: "Als gelesen markieren",
    markUnread: "Als ungelesen markieren",
    markReadWithKey: "Als gelesen markieren (U)",
    markUnreadWithKey: "Als ungelesen markieren (U)",
    addStar: "Mit Stern markieren",
    removeStar: "Stern entfernen",
    addStarWithKey: "Mit Stern markieren (S)",
    removeStarWithKey: "Stern entfernen (S)",
    move: "Verschieben",
    moveToFolder: (name: string) => `Nach ${name} verschieben`,
    copySenderEmail: "Absender-E-Mail kopieren",
    unreadPrefix: "Ungelesen, ",

    // Message card
    openImageInBrowser: "Bild im Browser öffnen",
    copyImageAddress: "Bildadresse kopieren",
    saveImageAs: "Bild speichern unter…",
    saveImageTitle: "Bild speichern",
    saveImageDefaultName: "bild.png",
    imageFilterName: "Bilder",
    openLinkInBrowser: "Link im Browser öffnen",
    copyLinkAddress: "Link-Adresse kopieren",
    copy: "Kopieren",
    selectAll: "Alles auswählen",
    lightMailView: "Helle E-Mail-Ansicht",
    lightMailViewOriginal: "Helle E-Mail-Ansicht (Original)",
    darkMailView: "Dunkle E-Mail-Ansicht",
    showOriginal: "Original anzeigen",
    toPrefix: "An:",
    ccPrefix: "Cc:",
    remoteImagesBlocked: "Externe Bilder wurden aus Datenschutzgründen blockiert.",
    loadImages: "Bilder laden",
    renderFailed: (error: string) => `Die E-Mail konnte nicht angezeigt werden: ${error}`,
    messageLoading: "E-Mail wird geladen",
    messageFrameTitle: (from: string, subject: string) => `E-Mail von ${from}: ${subject}`,

    // Reply / forward bodies
    originalMessageFrom: (from: string) => `--- Ursprüngliche Nachricht von ${from} ---`,
    forwardedHeader: (from: string, subject: string) =>
      `--- Weitergeleitete Nachricht ---\nVon: ${from}\nBetreff: ${subject}`,

    // Toasts
    alreadyIn: (name: string) => `Schon in „${name}“`,
    movedFromTo: (from: string, to: string) => `Von „${from}“ nach „${to}“ verschoben`,
    movedTo: (to: string) => `Nach „${to}“ verschoben`,
    moveFailed: "Verschieben fehlgeschlagen",
    noSubject: "(Kein Betreff)",
    starFailed: "Stern konnte nicht geändert werden",
    readStateFailed: "Lesestatus konnte nicht geändert werden",
    undo: "Rückgängig",
    undone: "Rückgängig gemacht",
    undoFailed: "Rückgängig fehlgeschlagen",
    archived: "Archiviert",
    archiveFailed: "Archivieren fehlgeschlagen",
    movedToTrash: "In den Papierkorb verschoben",
    deleteFailed: "Löschen fehlgeschlagen",
    onlyWithinAccount: "Nur innerhalb eines Kontos verschiebbar",

    // Folder pane
    compose: "Schreiben",
    favorites: "Favoriten",
    dragHereToPin: "Hierher ziehen zum Anheften",
    dragToReorder: "Ziehen zum Sortieren · Alt+↑/↓",
    addToFavorites: "Zu Favoriten hinzufügen",
    removeFromFavorites: "Aus Favoriten entfernen",
    moveUp: "Nach oben verschieben (Alt+↑)",
    moveDown: "Nach unten verschieben (Alt+↓)",
    resetFolderOrder: "Ordner-Reihenfolge zurücksetzen",

    // Thread list
    hideFolderPane: "Ordnerleiste ausblenden",
    showFolderPane: "Ordnerleiste einblenden",
    resultsFor: (query: string) => `Ergebnisse für „${query}“`,
    composeNew: "Neue E-Mail schreiben",
    searchResults: "Suchergebnisse",
    messagesIn: (folder: string) => `E-Mails in ${folder}`,
    listLoadFailed: (error: string) => `E-Mails konnten nicht geladen werden: ${error}`,
    retry: "Erneut versuchen",
    messagesLoading: "E-Mails werden geladen",
    noResultsFor: (query: string) => `Keine Treffer für „${query}“`,
    searchedSyncedOnly: "Gesucht wurde in den bereits synchronisierten E-Mails.",
    searchInGmail: "In Gmail suchen",
    emptyFolder: "Keine Nachrichten in diesem Ordner",
    loadOlder: "Ältere E-Mails laden",
    loadingOlder: "Ältere E-Mails werden geladen …",
    noOlder: "Keine älteren E-Mails",
    loadOlderFailed: (error: string) => `Ältere E-Mails konnten nicht geladen werden: ${error}`,

    // Reading pane
    readMessage: "E-Mail lesen",
    newMessage: "Neue Nachricht",
    composeTabTitle: (subject: string) => `${subject} (Mittelklick oder Strg+W zum Schließen)`,
    closeTab: "Tab schließen",
    conversationLoadFailed: (error: string) => `Die Unterhaltung konnte nicht geladen werden: ${error}`,
    loading: "Wird geladen...",
    selectMessage: "Wähle eine E-Mail zum Lesen aus",
    createEventFromMail: "Termin aus E-Mail erstellen",
    event: "Termin",
    moreActions: "Weitere Aktionen",
    shortcutsWithKey: "Tastenkürzel (?)",
    showMoreMessages: (count: number) =>
      count === 1 ? "1 weitere Nachricht anzeigen" : `${count} weitere Nachrichten anzeigen`,

    // Keyboard shortcuts dialog
    shortcutsTitle: "Tastenkürzel",
    close: "Schließen",
    keyDel: "Entf",
    keyCtrl: "Strg",
    scNext: "Nächste E-Mail",
    scPrevious: "Vorherige E-Mail",
    scStar: "Stern setzen / entfernen",
    scRead: "Gelesen / ungelesen",
    scNew: "Neue E-Mail",
    scSend: "Senden (beim Verfassen)",
    scSearch: "Suchen",
    scSync: "Synchronisieren",
    scHelp: "Diese Übersicht",

    // Account switcher
    chooseAccount: "Konto wählen",
    addAccount: "Weiteres Konto hinzufügen",
    manageAccounts: "Konten & Einstellungen verwalten",

    // Dates
    today: "Heute",
    yesterday: "Gestern",
    thisWeek: "Diese Woche",
    lastWeek: "Letzte Woche",
  },
  en: {
    reply: "Reply",
    replyAll: "Reply all",
    forward: "Forward",
    archive: "Archive",
    delete: "Delete",
    archiveWithKey: "Archive (E)",
    deleteWithKey: "Delete (Del)",
    markRead: "Mark as read",
    markUnread: "Mark as unread",
    markReadWithKey: "Mark as read (U)",
    markUnreadWithKey: "Mark as unread (U)",
    addStar: "Add star",
    removeStar: "Remove star",
    addStarWithKey: "Add star (S)",
    removeStarWithKey: "Remove star (S)",
    move: "Move",
    moveToFolder: (name: string) => `Move to ${name}`,
    copySenderEmail: "Copy sender address",
    unreadPrefix: "Unread, ",

    openImageInBrowser: "Open image in browser",
    copyImageAddress: "Copy image address",
    saveImageAs: "Save image as…",
    saveImageTitle: "Save image",
    saveImageDefaultName: "image.png",
    imageFilterName: "Images",
    openLinkInBrowser: "Open link in browser",
    copyLinkAddress: "Copy link address",
    copy: "Copy",
    selectAll: "Select all",
    lightMailView: "Light message view",
    lightMailViewOriginal: "Light message view (original)",
    darkMailView: "Dark message view",
    showOriginal: "Show original",
    toPrefix: "To:",
    ccPrefix: "Cc:",
    remoteImagesBlocked: "External images were blocked to protect your privacy.",
    loadImages: "Load images",
    renderFailed: (error: string) => `The message couldn't be displayed: ${error}`,
    messageLoading: "Loading message",
    messageFrameTitle: (from: string, subject: string) => `Message from ${from}: ${subject}`,

    originalMessageFrom: (from: string) => `--- Original message from ${from} ---`,
    forwardedHeader: (from: string, subject: string) =>
      `--- Forwarded message ---\nFrom: ${from}\nSubject: ${subject}`,

    alreadyIn: (name: string) => `Already in “${name}”`,
    movedFromTo: (from: string, to: string) => `Moved from “${from}” to “${to}”`,
    movedTo: (to: string) => `Moved to “${to}”`,
    moveFailed: "Couldn't move",
    noSubject: "(No subject)",
    starFailed: "Couldn't change the star",
    readStateFailed: "Couldn't change the read status",
    undo: "Undo",
    undone: "Undone",
    undoFailed: "Couldn't undo",
    archived: "Archived",
    archiveFailed: "Couldn't archive",
    movedToTrash: "Moved to Trash",
    deleteFailed: "Couldn't delete",
    onlyWithinAccount: "Messages can only be moved within one account",

    compose: "Compose",
    favorites: "Favorites",
    dragHereToPin: "Drag here to pin",
    dragToReorder: "Drag to reorder · Alt+↑/↓",
    addToFavorites: "Add to Favorites",
    removeFromFavorites: "Remove from Favorites",
    moveUp: "Move up (Alt+↑)",
    moveDown: "Move down (Alt+↓)",
    resetFolderOrder: "Reset folder order",

    hideFolderPane: "Hide folder pane",
    showFolderPane: "Show folder pane",
    resultsFor: (query: string) => `Results for “${query}”`,
    composeNew: "New message",
    searchResults: "Search results",
    messagesIn: (folder: string) => `Messages in ${folder}`,
    listLoadFailed: (error: string) => `Couldn't load messages: ${error}`,
    retry: "Try again",
    messagesLoading: "Loading messages",
    noResultsFor: (query: string) => `No results for “${query}”`,
    searchedSyncedOnly: "Only messages that are already synced were searched.",
    searchInGmail: "Search in Gmail",
    emptyFolder: "No messages in this folder",
    loadOlder: "Load older messages",
    loadingOlder: "Loading older messages …",
    noOlder: "No older messages",
    loadOlderFailed: (error: string) => `Older messages couldn't be loaded: ${error}`,

    readMessage: "Read message",
    newMessage: "New message",
    composeTabTitle: (subject: string) => `${subject} (middle-click or Ctrl+W to close)`,
    closeTab: "Close tab",
    conversationLoadFailed: (error: string) => `Couldn't load the conversation: ${error}`,
    loading: "Loading...",
    selectMessage: "Select a message to read",
    createEventFromMail: "Create event from message",
    event: "Event",
    moreActions: "More actions",
    shortcutsWithKey: "Keyboard shortcuts (?)",
    showMoreMessages: (count: number) =>
      count === 1 ? "Show 1 more message" : `Show ${count} more messages`,

    shortcutsTitle: "Keyboard shortcuts",
    close: "Close",
    keyDel: "Del",
    keyCtrl: "Ctrl",
    scNext: "Next message",
    scPrevious: "Previous message",
    scStar: "Add / remove star",
    scRead: "Read / unread",
    scNew: "New message",
    scSend: "Send (while composing)",
    scSearch: "Search",
    scSync: "Sync",
    scHelp: "This overview",

    chooseAccount: "Choose account",
    addAccount: "Add another account",
    manageAccounts: "Manage accounts & settings",

    today: "Today",
    yesterday: "Yesterday",
    thisWeek: "This week",
    lastWeek: "Last week",
  },
});

export type MailText = ReturnType<typeof mailText.get>;

/** Keyboard shortcut help: [keys, what they do]. */
export function mailShortcuts(t: MailText): [string, string][] {
  return [
    ["J / ↓", t.scNext],
    ["K / ↑", t.scPrevious],
    ["E", t.archive],
    [`${t.keyDel} / #`, t.delete],
    ["R", t.reply],
    ["A", t.replyAll],
    ["F", t.forward],
    ["S", t.scStar],
    ["U", t.scRead],
    [`${t.keyCtrl}+N`, t.scNew],
    [`${t.keyCtrl}+Enter`, t.scSend],
    [`${t.keyCtrl}+F`, t.scSearch],
    ["F5", t.scSync],
    ["?", t.scHelp],
  ];
}

/** Short date for lists: time today, "Gestern"/"Yesterday", day + month this year, else full date. */
export function formatMailDate(unixMs: number, lang: Lang = getLang()): string {
  const locale = dateLocale(lang);
  const d = new Date(unixMs);
  const now = new Date();
  const isToday = d.toDateString() === now.toDateString();
  if (isToday) {
    return d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) {
    return mailText.tables[lang].yesterday;
  }
  if (d.getFullYear() === now.getFullYear()) {
    return d.toLocaleDateString(locale, { day: "2-digit", month: "short" });
  }
  return d.toLocaleDateString(locale, { day: "2-digit", month: "2-digit", year: "numeric" });
}

/** Full date and time, for tooltips. */
export function formatMailDateLong(unixMs: number, lang: Lang = getLang()): string {
  return new Date(unixMs).toLocaleString(dateLocale(lang), { dateStyle: "full", timeStyle: "short" });
}

/**
 * Group label for the thread list: Today, Yesterday, This week (calendar week, Monday
 * first), Last week, then one group per month ("October", or "October 2025" for
 * earlier years).
 */
export function mailDateGroup(unixMs: number, lang: Lang = getLang()): string {
  const t = mailText.tables[lang];
  const d = new Date(unixMs);
  const now = new Date();
  const startOfDay = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate());
  const today = startOfDay(now);
  const day = startOfDay(d);
  const daysAgo = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (daysAgo <= 0) return t.today;
  if (daysAgo === 1) return t.yesterday;

  const thisWeekStart = new Date(today);
  thisWeekStart.setDate(today.getDate() - ((today.getDay() + 6) % 7)); // Monday
  if (day >= thisWeekStart) return t.thisWeek;
  const lastWeekStart = new Date(thisWeekStart);
  lastWeekStart.setDate(thisWeekStart.getDate() - 7);
  if (day >= lastWeekStart) return t.lastWeek;

  const month = d.toLocaleDateString(dateLocale(lang), { month: "long" });
  return d.getFullYear() === now.getFullYear() ? month : `${month} ${d.getFullYear()}`;
}
