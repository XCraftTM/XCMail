import { useEffect, useState } from "react";
import { Avatar, Button, Input, Text, Textarea } from "@fluentui/react-components";
import { Copy20Regular, Delete20Regular, Mail20Regular, PersonAdd20Regular, Save20Regular } from "@fluentui/react-icons";
import { Account, api, Contact } from "../api/tauri";
import { ContextMenu, type ContextMenuState } from "../components/ContextMenu";
import { loadPaneWidth, ResizeHandle, savePaneWidth } from "../components/ResizeHandle";

interface Props {
  activeAccount: Account | null;
  refreshTick: number;
  onMailToContact: (email: string) => void;
}

export function ContactsView({ activeAccount, refreshTick, onMailToContact }: Props) {
  const [query, setQuery] = useState("");
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [selected, setSelected] = useState<Contact | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [organization, setOrganization] = useState("");
  const [notes, setNotes] = useState("");
  const [status, setStatus] = useState("");
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [listWidth, setListWidth] = useState(() => loadPaneWidth("contacts.list", 360, 260, 520));

  const loadContacts = async () => {
    if (!activeAccount) {
      setContacts([]);
      return;
    }
    const list = await api.searchContacts(activeAccount.id, query || null, 300);
    setContacts(list);
  };

  useEffect(() => {
    loadContacts();
  }, [activeAccount?.id, query, refreshTick]);

  const selectContact = (c: Contact) => {
    setSelected(c);
    setDisplayName(c.displayName);
    setEmail(c.primaryEmail);
    setPhone(c.phones[0] ?? "");
    setOrganization(c.organization);
    setNotes(c.notes);
    setStatus("");
  };

  const resetForm = () => {
    setSelected(null);
    setDisplayName("");
    setEmail("");
    setPhone("");
    setOrganization("");
    setNotes("");
    setStatus("");
  };

  const saveContact = async () => {
    if (!activeAccount) return;
    if (!displayName.trim() && !email.trim()) {
      setStatus("Bitte Name oder E-Mail eingeben.");
      return;
    }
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
      setSelected(saved);
      setStatus("Kontakt gespeichert.");
      await loadContacts();
    } catch (e) {
      setStatus(String(e));
    }
  };

  const deleteContact = async () => {
    if (!activeAccount || !selected) return;
    try {
      await api.deleteContact(activeAccount.id, selected.resourceName);
      resetForm();
      setStatus("Kontakt gelöscht.");
      await loadContacts();
    } catch (e) {
      setStatus(String(e));
    }
  };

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
              Kontakte
            </Text>
            <Button appearance="primary" size="small" icon={<PersonAdd20Regular />} onClick={resetForm}>
              Neu
            </Button>
          </div>
          <Input placeholder="Kontakte durchsuchen..." value={query} onChange={(_, d) => setQuery(d.value)} />
        </div>

        <div style={{ flex: 1, overflowY: "auto" }}>
          {contacts.map((c) => (
            <div
              key={c.resourceName}
              onClick={() => selectContact(c)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setContextMenu({
                  x: e.clientX,
                  y: e.clientY,
                  items: [
                    ...(c.primaryEmail
                      ? [
                          {
                            label: "E-Mail schreiben",
                            icon: <Mail20Regular />,
                            onClick: () => onMailToContact(c.primaryEmail),
                          },
                          {
                            label: "E-Mail-Adresse kopieren",
                            icon: <Copy20Regular />,
                            onClick: () => navigator.clipboard.writeText(c.primaryEmail),
                          },
                          { type: "separator" as const },
                        ]
                      : []),
                    {
                      label: "Kontakt löschen",
                      icon: <Delete20Regular />,
                      danger: true,
                      onClick: async () => {
                        if (!activeAccount) return;
                        await api.deleteContact(activeAccount.id, c.resourceName);
                        if (selected?.resourceName === c.resourceName) resetForm();
                        await loadContacts();
                      },
                    },
                  ],
                });
              }}
              style={{
                display: "flex",
                alignItems: "center",
                gap: 10,
                padding: "10px 14px",
                cursor: "pointer",
                background:
                  selected?.resourceName === c.resourceName ? "var(--colorBrandBackground2)" : "transparent",
                borderBottom: "1px solid var(--colorNeutralStroke3)",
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
          ))}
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
        <div style={{ maxWidth: 480, display: "flex", flexDirection: "column", gap: 12 }}>
          <Text size={500} weight="semibold">
            {selected ? "Kontakt bearbeiten" : "Neuer Kontakt"}
          </Text>
          <Input placeholder="Name" value={displayName} onChange={(_, d) => setDisplayName(d.value)} />
          <Input placeholder="E-Mail" value={email} onChange={(_, d) => setEmail(d.value)} />
          <Input placeholder="Telefon" value={phone} onChange={(_, d) => setPhone(d.value)} />
          <Input placeholder="Organisation / Firma" value={organization} onChange={(_, d) => setOrganization(d.value)} />
          <Textarea placeholder="Notizen" value={notes} onChange={(_, d) => setNotes(d.value)} rows={4} />

          <div style={{ display: "flex", gap: 8, marginTop: 4 }}>
            <Button appearance="primary" icon={<Save20Regular />} onClick={saveContact}>
              Speichern
            </Button>
            {email && (
              <Button appearance="secondary" icon={<Mail20Regular />} onClick={() => onMailToContact(email)}>
                E-Mail schreiben
              </Button>
            )}
            {selected && (
              <Button appearance="subtle" icon={<Delete20Regular />} onClick={deleteContact}>
                Löschen
              </Button>
            )}
          </div>

          {status && (
            <Text size={200} style={{ opacity: 0.75 }}>
              {status}
            </Text>
          )}
        </div>
      </main>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
