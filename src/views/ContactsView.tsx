import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import {
  Avatar,
  Button,
  Input,
  MessageBar,
  MessageBarBody,
  Spinner,
  Text,
  Textarea,
} from "@fluentui/react-components";
import { Copy20Regular, Delete20Regular, Mail20Regular, PersonAdd20Regular, Save20Regular } from "@fluentui/react-icons";
import { ask } from "@tauri-apps/plugin-dialog";
import { Account, api, Contact } from "../api/tauri";
import { ContextMenu, type ContextMenuState } from "../components/ContextMenu";
import { loadPaneWidth, ResizeHandle, savePaneWidth } from "../components/ResizeHandle";
import { contactsText } from "../i18n/messages/contacts";

interface Props {
  activeAccount: Account | null;
  refreshTick: number;
  onMailToContact: (email: string) => void;
}

type StatusKind = "info" | "error";

const SEARCH_DEBOUNCE_MS = 200;

export function ContactsView({ activeAccount, refreshTick, onMailToContact }: Props) {
  const t = contactsText.use();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<Contact | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [organization, setOrganization] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [status, setStatus] = useState("");
  const [statusKind, setStatusKind] = useState<StatusKind>("info");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [listWidth, setListWidth] = useState(() => loadPaneWidth("contacts.list", 360, 260, 520));
  const [focusVisibleKey, setFocusVisibleKey] = useState<string | null>(null);

  // Each load gets a sequence number; only the newest one may write its result.
  const loadSeqRef = useRef(0);
  const debouncedQueryRef = useRef("");
  debouncedQueryRef.current = debouncedQuery;
  const accountIdRef = useRef<string | null>(activeAccount?.id ?? null);
  accountIdRef.current = activeAccount?.id ?? null;

  const showInfo = (text: string) => {
    setStatusKind("info");
    setStatus(text);
  };
  const showError = (text: string) => {
    setStatusKind("error");
    setStatus(text);
  };

  const loadContacts = async () => {
    const seq = ++loadSeqRef.current;
    const accountId = accountIdRef.current;
    if (!accountId) {
      setContacts([]);
      setLoading(false);
      setLoadError("");
      setLoadedOnce(true);
      return;
    }
    setLoading(true);
    try {
      const list = await api.searchContacts(accountId, debouncedQueryRef.current.trim() || null, 300);
      if (seq !== loadSeqRef.current) return;
      setContacts(list);
      setLoadError("");
    } catch (e) {
      if (seq !== loadSeqRef.current) return;
      setLoadError(contactsText.get().loadError(String(e)));
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
        setLoadedOnce(true);
      }
    }
  };

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(t);
  }, [query]);

  // Switching accounts: drop the old list (and the form, which belongs to the old account)
  // so the first-load spinner shows instead of stale contacts.
  useEffect(() => {
    setContacts([]);
    setLoadedOnce(false);
    setLoadError("");
    resetForm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccount?.id]);

  useEffect(() => {
    loadContacts();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeAccount?.id, debouncedQuery, refreshTick]);

  const selectContact = (c: Contact) => {
    setSelected(c);
    setDisplayName(c.displayName);
    setEmail(c.primaryEmail);
    setPhone(c.phones[0] ?? "");
    setOrganization(c.organization);
    setNotes(c.notes);
    setStatus("");
  };

  function resetForm() {
    setSelected(null);
    setDisplayName("");
    setEmail("");
    setPhone("");
    setOrganization("");
    setNotes("");
    setStatus("");
  }

  const saveContact = async () => {
    if (!activeAccount || saving || deleting) return;
    if (!displayName.trim() && !email.trim()) {
      showError(t.nameOrEmailRequired);
      return;
    }
    setSaving(true);
    try {
      const saved = await api.upsertContact({
        accountId: activeAccount.id,
        resourceName: selected?.resourceName ?? null,
        etag: selected?.etag ?? null,
        displayName: displayName.trim(),
        email: email.trim(),
        phone: phone.trim(),
        organization: organization.trim(),
        notes: notes.trim(),
      });
      selectContact(saved);
      showInfo(t.saved);
      await loadContacts();
    } catch (e) {
      showError(t.saveError(String(e)));
    } finally {
      setSaving(false);
    }
  };

  const deleteContactWithConfirm = async (c: Contact) => {
    if (!activeAccount || deleting || saving) return;
    const name = c.displayName.trim() || c.primaryEmail.trim();
    const confirmed = await ask(t.confirmDelete(name), {
      title: t.deleteContact,
      kind: "warning",
      okLabel: t.delete,
      cancelLabel: t.cancel,
    });
    if (!confirmed) return;
    setDeleting(true);
    try {
      await api.deleteContact(activeAccount.id, c.resourceName);
      if (selected?.resourceName === c.resourceName) resetForm();
      showInfo(t.deleted);
      await loadContacts();
    } catch (e) {
      showError(t.deleteError(String(e)));
    } finally {
      setDeleting(false);
    }
  };

  const openRowContextMenu = (e: ReactMouseEvent<HTMLDivElement>, c: Contact) => {
    e.preventDefault();
    e.stopPropagation();
    let { clientX: x, clientY: y } = e;
    // Opened via keyboard (context-menu key / Shift+F10): anchor at the row instead of 0/0.
    if (x === 0 && y === 0) {
      const rect = e.currentTarget.getBoundingClientRect();
      x = rect.left + 24;
      y = rect.top + rect.height / 2;
    }
    setContextMenu({
      x,
      y,
      items: [
        ...(c.primaryEmail
          ? [
              {
                label: t.sendEmail,
                icon: <Mail20Regular />,
                onClick: () => onMailToContact(c.primaryEmail),
              },
              {
                label: t.copyEmail,
                icon: <Copy20Regular />,
                onClick: () => {
                  navigator.clipboard
                    .writeText(c.primaryEmail)
                    .catch((err) => showError(t.copyError(String(err))));
                },
              },
              { type: "separator" as const },
            ]
          : []),
        {
          label: t.deleteContact,
          icon: <Delete20Regular />,
          danger: true,
          onClick: () => {
            deleteContactWithConfirm(c);
          },
        },
      ],
    });
  };

  const trimmedSearch = debouncedQuery.trim();
  const showInitialSpinner = loading && !loadedOnce;
  const showEmpty = loadedOnce && !loading && !loadError && contacts.length === 0;

  return (
    <div style={{ display: "flex", flex: 1, minWidth: 0, height: "100%" }}>
      <section
        style={{
          width: listWidth,
          background: "var(--colorNeutralBackground1)",
          display: "flex",
          flexDirection: "column",
          flexShrink: 0,
        }}
      >
        <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <Text size={500} weight="semibold">
              {t.title}
            </Text>
            <Button appearance="primary" size="small" icon={<PersonAdd20Regular />} onClick={resetForm} disabled={!activeAccount || saving || deleting}>
              {t.new}
            </Button>
          </div>
          <Input
            placeholder={t.searchPlaceholder}
            aria-label={t.searchLabel}
            value={query}
            onChange={(_, d) => setQuery(d.value)}
            contentAfter={loading && loadedOnce ? <Spinner size="extra-tiny" aria-label={t.searching} /> : undefined}
          />
          {loadError && (
            <MessageBar intent="error">
              <MessageBarBody>{loadError}</MessageBarBody>
            </MessageBar>
          )}
        </div>

        <div style={{ flex: 1, overflowY: "auto" }}>
          {showInitialSpinner && (
            <div style={{ padding: 24, display: "flex", justifyContent: "center" }}>
              <Spinner size="small" label={t.loading} />
            </div>
          )}

          {showEmpty &&
            (trimmedSearch ? (
              <div style={{ padding: "24px 14px", textAlign: "center" }}>
                <Text size={300} block>
                  {t.noResults(trimmedSearch)}
                </Text>
                <Text size={200} style={{ opacity: 0.68, marginTop: 4 }} block>
                  {t.noResultsHint}
                </Text>
              </div>
            ) : (
              <div style={{ padding: "24px 14px", textAlign: "center" }}>
                <Text size={300} weight="semibold" block>
                  {t.noContacts}
                </Text>
                <Text size={200} style={{ opacity: 0.68, marginTop: 4 }} block>
                  {activeAccount
                    ? t.noContactsHint
                    : t.noAccountHint}
                </Text>
              </div>
            ))}

          {contacts.map((c) => {
            const isSelected = selected?.resourceName === c.resourceName;
            const showFocus = focusVisibleKey === c.resourceName;
            return (
              <div
                key={c.resourceName}
                role="button"
                tabIndex={0}
                aria-pressed={isSelected}
                onClick={() => selectContact(c)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    selectContact(c);
                  }
                }}
                onFocus={(e) => {
                  if (e.target !== e.currentTarget) return;
                  let visible = true;
                  try {
                    visible = e.currentTarget.matches(":focus-visible");
                  } catch {
                    // :focus-visible unsupported - always show the ring.
                  }
                  setFocusVisibleKey(visible ? c.resourceName : null);
                }}
                onBlur={() => setFocusVisibleKey((k) => (k === c.resourceName ? null : k))}
                onContextMenu={(e) => openRowContextMenu(e, c)}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "10px 14px",
                  cursor: "pointer",
                  background: isSelected ? "var(--colorBrandBackground2)" : "transparent",
                  borderBottom: "1px solid var(--colorNeutralStroke3)",
                  outline: showFocus ? "2px solid var(--colorStrokeFocus2)" : "none",
                  outlineOffset: -2,
                }}
              >
                <Avatar name={c.displayName} size={36} color="colorful" />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <Text weight="semibold" size={300} block truncate>
                    {c.displayName}
                  </Text>
                  <Text size={200} style={{ opacity: 0.68 }} block truncate>
                    {c.primaryEmail || c.phones[0] || c.organization}
                  </Text>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <ResizeHandle
        width={listWidth}
        min={260}
        max={520}
        onChange={(w) => {
          setListWidth(w);
          savePaneWidth("contacts.list", w);
        }}
      />

      <main style={{ flex: 1, padding: 24, overflowY: "auto" }}>
        {!activeAccount ? (
          <div style={{ maxWidth: 480, paddingTop: 24 }}>
            <Text size={500} weight="semibold" block>
              {t.title}
            </Text>
            <Text size={300} style={{ opacity: 0.7, marginTop: 8 }} block>
              {t.noAccountHint}
            </Text>
          </div>
        ) : (
        <div style={{ maxWidth: 480, display: "flex", flexDirection: "column", gap: 12 }}>
          <Text size={500} weight="semibold">
            {selected ? t.editContact : t.newContact}
          </Text>
          <Input placeholder={t.name} aria-label={t.name} value={displayName} onChange={(_, d) => setDisplayName(d.value)} />
          <Input placeholder={t.email} aria-label={t.email} value={email} onChange={(_, d) => setEmail(d.value)} />
          <Input placeholder={t.phone} aria-label={t.phone} value={phone} onChange={(_, d) => setPhone(d.value)} />
          <Input
            placeholder={t.organization}
            aria-label={t.organization}
            value={organization}
            onChange={(_, d) => setOrganization(d.value)}
          />
          <Textarea placeholder={t.notes} aria-label={t.notes} value={notes} onChange={(_, d) => setNotes(d.value)} rows={4} />

          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            <Button
              appearance="primary"
              icon={saving ? <Spinner size="tiny" /> : <Save20Regular />}
              disabled={saving || deleting}
              onClick={saveContact}
            >
              {saving ? t.saving : t.save}
            </Button>
            {email && (
              <Button appearance="secondary" icon={<Mail20Regular />} disabled={saving || deleting} onClick={() => onMailToContact(email)}>
                {t.sendEmail}
              </Button>
            )}
            {selected && (
              <Button
                appearance="subtle"
                icon={deleting ? <Spinner size="tiny" /> : <Delete20Regular />}
                disabled={saving || deleting}
                onClick={() => deleteContactWithConfirm(selected)}
              >
                {deleting ? t.deleting : t.delete}
              </Button>
            )}
          </div>

          {status &&
            (statusKind === "error" ? (
              <MessageBar intent="error">
                <MessageBarBody>{status}</MessageBarBody>
              </MessageBar>
            ) : (
              <Text size={200} style={{ opacity: 0.75 }} role="status">
                {status}
              </Text>
            ))}
        </div>
        )}
      </main>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
