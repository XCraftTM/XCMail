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
  return (
    <Popover positioning="below-end">
      <PopoverTrigger disableButtonEnhancement>
        <button
          style={{
            background: "transparent",
            border: "none",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "4px 6px",
            borderRadius: 20,
          }}
          title={activeAccount ? `${activeAccount.displayName} (${activeAccount.email})` : t.chooseAccount}
        >
          <Avatar
            name={activeAccount?.displayName ?? "XCMail"}
            image={activeAccount?.avatarUrl ? { src: activeAccount.avatarUrl } : undefined}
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
              image={activeAccount.avatarUrl ? { src: activeAccount.avatarUrl } : undefined}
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
                onClick={() => onSelectAccount(acc)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 10px",
                  borderRadius: 10,
                  border: "none",
                  cursor: "pointer",
                  width: "100%",
                  textAlign: "left",
                  background: isActive ? "var(--colorBrandBackground2)" : "transparent",
                  color: "var(--colorNeutralForeground1)",
                }}
              >
                <Avatar
                  name={acc.displayName}
                  image={acc.avatarUrl ? { src: acc.avatarUrl } : undefined}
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
          <Button appearance="subtle" icon={<Add20Regular />} style={{ justifyContent: "flex-start" }} onClick={onAddAccount}>
            {t.addAccount}
          </Button>
          <Button appearance="subtle" icon={<Settings20Regular />} style={{ justifyContent: "flex-start" }} onClick={onOpenSettings}>
            {t.manageAccounts}
          </Button>
        </div>
      </PopoverSurface>
    </Popover>
  );
}
