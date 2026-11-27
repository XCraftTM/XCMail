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
import { Account, formatRelativeDate, MailThreadSummary } from "../api/tauri";
import { SenderAvatar } from "./SenderAvatar";

interface Props {
  thread: MailThreadSummary;
  isSelected: boolean;
  accounts: Account[];
  /** All handlers must have stable identities (see useStableCallback), or memo is useless. */
  onSelect: (t: MailThreadSummary) => void;
  onOpenContextMenu: (e: React.MouseEvent, t: MailThreadSummary) => void;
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
  accounts,
  onSelect,
  onOpenContextMenu,
  onArchive,
  onTrash,
  onToggleUnread,
  onToggleStar,
}: Props) {
  return (
    <div
      className={`thread-row ${isSelected ? "selected" : ""} ${t.isUnread ? "unread" : ""}`}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(
          "application/x-xcmail-thread",
          JSON.stringify({ accountId: t.accountId, threadId: t.threadId })
        );
        e.dataTransfer.effectAllowed = "move";
      }}
      onContextMenu={(e) => onOpenContextMenu(e, t)}
      onClick={() => onSelect(t)}
    >
      <SenderAvatar name={t.fromName} email={t.fromEmail} accounts={accounts} size={36} style={{ marginTop: 2 }} />

      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
            <span className="thread-sender" style={{ fontWeight: t.isUnread ? 600 : 400 }}>
              {t.fromName}
            </span>
            {t.messageCount > 1 && (
              <Badge appearance="tint" size="small">
                {t.messageCount}
              </Badge>
            )}
          </div>

          <Text className="thread-row-time" size={200} style={{ opacity: 0.65, flexShrink: 0 }}>
            {formatRelativeDate(t.latestDateUnixMs)}
          </Text>

          <div className="thread-row-actions">
            <Tooltip content="Archivieren" relationship="label">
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
            <Tooltip content={t.isUnread ? "Als gelesen markieren" : "Als ungelesen markieren"} relationship="label">
              <Button
                appearance="subtle"
                size="small"
                icon={t.isUnread ? <MailRead20Regular /> : <MailUnread20Regular />}
                onClick={(e) => onToggleUnread(e, t)}
              />
            </Tooltip>
            <Tooltip content="Löschen" relationship="label">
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
            title="Markieren"
          >
            {t.isStarred ? <Star20Filled /> : <Star20Regular />}
          </button>
        </div>
      </div>
    </div>
  );
});
