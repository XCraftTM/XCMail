import { useState } from "react";
import {
  Avatar,
  Badge,
  Button,
  Divider,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Text,
} from "@fluentui/react-components";
import { Add20Regular, Checkmark16Regular, Settings20Regular } from "@fluentui/react-icons";
import { Account } from "../api/tauri";
import { mailText } from "../i18n/messages/mail";

interface Props {
  accounts: Account[];
  activeAccount: Account | null;
  onSelectAccount: (account: Account) => void;
  onAddAccount: () => void;
  onOpenSettings: () => void;
}

export function AccountSwitcher({
  accounts,
  activeAccount,
  onSelectAccount,
  onAddAccount,
  onOpenSettings,
}: Props) {
  const t = mailText.use();
  const [open, setOpen] = useState(false);

  return (
    <Popover positioning="below-end" open={open} onOpenChange={(_, d) => setOpen(d.open)}>
      <PopoverTrigger disableButtonEnhancement>
        <button
          type="button"
          className="account-switcher-trigger"
          aria-label={activeAccount ? `${activeAccount.displayName} (${activeAccount.email})` : t.chooseAccount}
          title={activeAccount ? `${activeAccount.displayName} (${activeAccount.email})` : t.chooseAccount}
        >
          <Avatar
            name={activeAccount?.displayName ?? "XCMail"}
            image={activeAccount?.avatarUrl ? { src: activeAccount.avatarUrl, referrerPolicy: "no-referrer" } : undefined}
            size={32}
            color="colorful"
          />
        </button>
      </PopoverTrigger>

      <PopoverSurface style={{ width: 320, padding: 14, borderRadius: 14 }}>
        {activeAccount && (
          <div style={{ display: "flex", alignItems: "center", gap: 12, paddingBottom: 12 }}>
            <Avatar
              name={activeAccount.displayName}
              image={activeAccount.avatarUrl ? { src: activeAccount.avatarUrl, referrerPolicy: "no-referrer" } : undefined}
              size={48}
              color="colorful"
            />
            <div style={{ minWidth: 0, flex: 1 }}>
              <Text weight="semibold" size={400} block truncate>
                {activeAccount.displayName}
              </Text>
              <Text size={200} style={{ opacity: 0.72 }} block truncate>
                {activeAccount.email}
              </Text>
            </div>
          </div>
        )}

        <Divider />

        <div style={{ display: "flex", flexDirection: "column", gap: 4, margin: "10px 0" }}>
          {accounts.map((acc) => {
            const isActive = acc.id === activeAccount?.id;
            return (
              <button
                key={acc.id}
                type="button"
                className={`account-switcher-item ${isActive ? "active" : ""}`}
                onClick={() => {
                  onSelectAccount(acc);
                  setOpen(false);
                }}
              >
                <Avatar
                  name={acc.displayName}
                  image={acc.avatarUrl ? { src: acc.avatarUrl, referrerPolicy: "no-referrer" } : undefined}
                  size={32}
                  color="colorful"
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Text size={300} weight={isActive ? "semibold" : "regular"} block truncate>
                    {acc.displayName}
                  </Text>
                  <Text size={200} style={{ opacity: 0.68 }} block truncate>
                    {acc.email}
                  </Text>
                </div>
                {acc.unreadCount > 0 && (
                  <Badge appearance="tint" color="brand" size="small">
                    {acc.unreadCount}
                  </Badge>
                )}
                {isActive && <Checkmark16Regular />}
              </button>
            );
          })}
        </div>

        <Divider />

        <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 8 }}>
          <Button
            appearance="subtle"
            icon={<Add20Regular />}
            style={{ justifyContent: "flex-start" }}
            onClick={() => {
              setOpen(false);
              onAddAccount();
            }}
          >
            {t.addAccount}
          </Button>
          <Button
            appearance="subtle"
            icon={<Settings20Regular />}
            style={{ justifyContent: "flex-start" }}
            onClick={() => {
              setOpen(false);
              onOpenSettings();
            }}
          >
            {t.manageAccounts}
          </Button>
        </div>
      </PopoverSurface>
    </Popover>
  );
}
