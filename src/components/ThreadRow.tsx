import { memo } from "react";
import { Badge, Button, Text, Tooltip } from "@fluentui/react-components";
import {
  Archive20Regular,
  Attach16Regular,
  Delete20Regular,
  MailRead20Regular,
  MailUnread20Regular,
  Star20Filled,
  Star20Regular,
} from "@fluentui/react-icons";
import { Account, MailThreadSummary } from "../api/tauri";
import { useLang } from "../i18n";
import { formatMailDate, formatMailDateLong, mailText } from "../i18n/messages/mail";
import { SenderAvatar } from "./SenderAvatar";

interface Props {
  thread: MailThreadSummary;
  isSelected: boolean;
  /** The one row reachable with Tab (roving tabindex): the selected row, or the first. */
  tabbable: boolean;
  accounts: Account[];
  /** All handlers must have stable identities (see useStableCallback), or memo is useless. */
  onSelect: (t: MailThreadSummary) => void;
  /** Right-click, or the context-menu key / Shift+F10 on a focused row. */
  onOpenContextMenu: (at: { x: number; y: number }, t: MailThreadSummary) => void;
  onArchive: (t: MailThreadSummary) => void;
  onTrash: (t: MailThreadSummary) => void;
  onToggleUnread: (e: React.MouseEvent | null, t: MailThreadSummary) => void;
  onToggleStar: (e: React.MouseEvent | null, t: MailThreadSummary) => void;
}

/**
 * One row of the thread list. Memoized so that unrelated state changes in the parents
 * (compose keystrokes, reading pane, sidebar) don't re-render up to 100 rows.
 */
export const ThreadRow = memo(function ThreadRow({
  thread: t,
  isSelected,
  tabbable,
  accounts,
  onSelect,
  onOpenContextMenu,
  onArchive,
  onTrash,
  onToggleUnread,
  onToggleStar,
}: Props) {
  const txt = mailText.use();
  const lang = useLang();
  return (
    <div
      className={`thread-row ${isSelected ? "selected" : ""} ${t.isUnread ? "unread" : ""}`}
      data-thread-key={`${t.accountId}:${t.threadId}`}
      role="option"
      aria-selected={isSelected}
      aria-label={`${t.isUnread ? txt.unreadPrefix : ""}${t.fromName}: ${t.subject}, ${formatMailDate(t.latestDateUnixMs, lang)}`}
      tabIndex={tabbable ? 0 : -1}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect(t);
        } else if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          onOpenContextMenu({ x: r.left + 24, y: r.top + r.height / 2 }, t);
        }
      }}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(
          "application/x-xcmail-thread", // = DND_THREAD in MailView
          JSON.stringify({ accountId: t.accountId, threadId: t.threadId })
        );
        e.dataTransfer.effectAllowed = "move";
      }}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onOpenContextMenu({ x: e.clientX, y: e.clientY }, t);
      }}
      onClick={() => onSelect(t)}
    >
      <SenderAvatar name={t.fromName} email={t.fromEmail} accounts={accounts} size={36} style={{ marginTop: 2 }} />

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
            <span
              className="thread-sender"
              style={{ fontWeight: t.isUnread ? 600 : 400 }}
              title={t.fromEmail && t.fromEmail !== t.fromName ? `${t.fromName} <${t.fromEmail}>` : t.fromEmail}
            >
              {t.fromName}
            </span>
            {t.messageCount > 1 && (
              <Badge appearance="tint" size="small">
                {t.messageCount}
              </Badge>
            )}
          </div>

          <Text
            className="thread-row-time"
            size={200}
            style={{ opacity: 0.65, flexShrink: 0 }}
            title={formatMailDateLong(t.latestDateUnixMs, lang)}
          >
            {formatMailDate(t.latestDateUnixMs, lang)}
          </Text>

          <div className="thread-row-actions">
            <Tooltip content={txt.archive} relationship="label">
              <Button
                appearance="subtle"
                size="small"
                icon={<Archive20Regular />}
                onClick={(e) => {
                  e.stopPropagation();
                  onArchive(t);
                }}
              />
            </Tooltip>
            <Tooltip content={t.isUnread ? txt.markRead : txt.markUnread} relationship="label">
              <Button
                appearance="subtle"
                size="small"
                icon={t.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />}
                onClick={(e) => onToggleUnread(e, t)}
              />
            </Tooltip>
            <Tooltip content={txt.delete} relationship="label">
              <Button
                appearance="subtle"
                size="small"
                icon={<Delete20Regular />}
                onClick={(e) => {
                  e.stopPropagation();
                  onTrash(t);
                }}
              />
            </Tooltip>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginTop: 2 }}>
          <span className="thread-subject" style={{ fontWeight: t.isUnread ? 600 : 400 }}>
            {t.subject}
          </span>
          {t.hasAttachments && <Attach16Regular style={{ opacity: 0.65, flexShrink: 0 }} />}
        </div>

        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 6, marginTop: 2 }}>
          <span className="thread-snippet">{t.snippet}</span>
          <button
            type="button"
            tabIndex={-1}
            aria-label={t.isStarred ? txt.removeStar : txt.addStar}
            aria-pressed={t.isStarred}
            onClick={(e) => onToggleStar(e, t)}
            style={{
              background: "transparent",
              border: "none",
              cursor: "pointer",
              padding: 2,
              color: t.isStarred ? "#f5b400" : "var(--colorNeutralForeground3)",
              display: "flex",
              flexShrink: 0,
            }}
            title={t.isStarred ? txt.removeStarWithKey : txt.addStarWithKey}
          >
            {t.isStarred ? <Star20Filled /> : <Star20Regular />}
          </button>
        </div>
      </div>
    </div>
  );
});
