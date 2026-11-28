//! End-to-end tests against a real IMAP server: GreenMail standalone on localhost
//! (`java -Dgreenmail.setup.test.imap -Dgreenmail.setup.test.smtp -Dgreenmail.auth.disabled -jar greenmail.jar`).
//! Run with `cargo test greenmail -- --ignored --test-threads=1`.

use super::connect::{open_plain, ImapSession};
use super::sync::sync_with_session;
use crate::db::Database;
use crate::models::*;
use futures::TryStreamExt;
use std::sync::Arc;
use std::time::Duration;

const HOST: &str = "127.0.0.1";
const PORT: u16 = 3143;

async fn session(user: &str) -> ImapSession {
    open_plain(HOST, PORT, user, "secret").await.expect("GreenMail läuft nicht (Port 3143)")
}

fn mail(id: &str, subject: &str, extra_headers: &str, body: &str) -> String {
    format!(
        "From: Erika Muster <erika@example.org>\r\nTo: test@localhost\r\nSubject: {subject}\r\n\
Message-ID: <{id}@example.org>\r\nDate: Sat, 28 Nov 2026 10:00:00 +0100\r\n{extra_headers}\
Content-Type: text/plain; charset=utf-8\r\n\r\n{body}\r\n"
    )
}

fn test_db(account_id: &str) -> (Arc<Database>, ImapAccountConfig, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("xcmail_greenmail_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let db = Arc::new(Database::open(&dir.join("t.db")).unwrap());
    db.upsert_account(&Account {
        id: account_id.into(),
        email: format!("{account_id}@localhost"),
        display_name: "Test".into(),
        avatar_url: None,
        granted_scopes: String::new(),
        is_default: true,
        unread_count: 0,
        kind: AccountKind::Imap,
    })
    .unwrap();
    let server = ServerConfig { host: HOST.into(), port: PORT, security: TlsMode::Tls };
    let config = ImapAccountConfig {
        account_id: account_id.into(),
        username: account_id.into(),
        imap: server.clone(),
        smtp: server,
        provider: None,
        folders: FolderRoles::default(),
        server_saves_sent: false,
        delimiter: None,
    };
    db.upsert_imap_config(&config).unwrap();
    (db, config, dir)
}

#[tokio::test]
#[ignore]
async fn greenmail_sync_new_flags_deletions_and_threads() {
    // A fresh user per run (GreenMail creates users on first login) keeps runs independent.
    let user = format!("u{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let mut admin = session(&user).await;
    admin.create("Gesendet").await.unwrap();
    admin.create("Papierkorb").await.unwrap();
    admin.append("INBOX", None, None, mail("root", "Projekt", "", "Hallo zusammen")).await.unwrap();
    admin
        .append("INBOX", Some("(\\Seen)"), None, mail("r1", "Re: Projekt", "In-Reply-To: <root@example.org>\r\nReferences: <root@example.org>\r\n", "Antwort"))
        .await
        .unwrap();
    admin
        .append("Gesendet", Some("(\\Seen)"), None, mail("r2", "Re: Projekt", "References: <root@example.org> <r1@example.org>\r\n", "Meine Antwort"))
        .await
        .unwrap();
    admin.append("INBOX", None, None, mail("solo", "Newsletter", "", "Angebote")).await.unwrap();

    let (db, mut config, dir) = test_db(&user);
    let mut s = session(&user).await;

    // First sync: everything arrives, roles come from the folder names, no notifications.
    let report = sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    assert!(report.new_inbox.is_empty(), "first sync must not notify");
    assert!(report.folder_errors.is_empty(), "{:?}", report.folder_errors);
    assert_eq!(config.folders.sent.as_deref(), Some("Gesendet"));
    assert_eq!(config.folders.trash.as_deref(), Some("Papierkorb"));

    let inbox = db.imap_message_ids_in_folder(&user, "INBOX").unwrap();
    assert_eq!(inbox.len(), 3);
    assert_eq!(db.imap_message_ids_in_folder(&user, "Gesendet").unwrap().len(), 1);

    // Reply chain across Inbox and Sent is one conversation; the newsletter its own.
    let threads = db.list_threads(Some(&user), "ALL", None, 50).unwrap();
    assert_eq!(threads.len(), 2, "{threads:?}");
    let project = threads.iter().find(|t| t.message_count == 3).expect("thread with 3 messages");
    assert!(project.is_unread, "root message is unread");
    let primary = db.list_threads(Some(&user), "PRIMARY", None, 50).unwrap();
    assert_eq!(primary.len(), 2);

    // Changes on the server: read the root, star the newsletter, delete the reply, new mail.
    admin.select("INBOX").await.unwrap();
    let subjects = inbox_subjects(&db, &user);
    let uid = |subject: &str| subjects.iter().find(|(s, _)| s == subject).map(|(_, u)| *u).unwrap();
    let (root_uid, reply_uid, newsletter_uid) = (uid("Projekt"), uid("Re: Projekt"), uid("Newsletter"));
    let _: Vec<_> = admin.uid_store(root_uid.to_string(), "+FLAGS (\\Seen)").await.unwrap().try_collect().await.unwrap();
    let _: Vec<_> = admin.uid_store(newsletter_uid.to_string(), "+FLAGS (\\Flagged)").await.unwrap().try_collect().await.unwrap();
    let _: Vec<_> = admin.uid_store(reply_uid.to_string(), "+FLAGS (\\Deleted)").await.unwrap().try_collect().await.unwrap();
    let _: Vec<_> = admin.expunge().await.unwrap().try_collect().await.unwrap();
    admin.append("INBOX", None, None, mail("new", "Neu", "", "Frisch")).await.unwrap();

    let report = sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    assert_eq!(report.new_inbox.len(), 1, "one new unread mail to notify");
    assert_eq!(report.new_inbox[0].subject, "Neu");

    let inbox_after = db.imap_message_ids_in_folder(&user, "INBOX").unwrap();
    assert_eq!(inbox_after.len(), 3, "reply deleted, new one added");
    assert!(!inbox_after.iter().any(|(_, _, u)| *u == reply_uid));
    let all = db.list_threads(Some(&user), "ALL", None, 50).unwrap();
    let newsletter = all.iter().find(|t| t.subject == "Newsletter").unwrap();
    assert!(newsletter.is_starred);
    let project = all.iter().find(|t| t.subject.contains("Projekt")).unwrap();
    assert!(!project.is_unread, "root was read on the server");
    assert_eq!(db.list_threads(Some(&user), "STARRED", None, 50).unwrap().len(), 1);

    // Nothing changed: a third sync finds nothing new.
    let report = sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    assert!(report.new_inbox.is_empty());

    let _ = s.logout().await;
    let _ = admin.logout().await;
    let _ = std::fs::remove_dir_all(dir);
}

/// (subject, UID) of every locally stored inbox message.
fn inbox_subjects(db: &Database, account_id: &str) -> Vec<(String, u32)> {
    let mut out = Vec::new();
    for t in db.list_threads(Some(account_id), "ALL", None, 100).unwrap() {
        for m in db.get_thread_messages(account_id, &t.thread_id).unwrap() {
            if let Some(("INBOX", _, uid)) = crate::imap::folders::split_message_id(&m.id) {
                out.push((m.subject.clone(), uid));
            }
        }
    }
    out
}

#[tokio::test]
#[ignore]
async fn greenmail_idle_reports_new_mail() {
    let user = format!("u{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let mut watcher = session(&user).await;
    watcher.select("INBOX").await.unwrap();
    let mut idle = watcher.idle();
    idle.init().await.unwrap();

    let sender = tokio::spawn({
        let user = user.clone();
        async move {
            tokio::time::sleep(Duration::from_millis(500)).await;
            let mut s = session(&user).await;
            s.append("INBOX", None, None, mail("idle", "Sofort", "", "Da!")).await.unwrap();
            let _ = s.logout().await;
        }
    });

    let (wait, _stop) = idle.wait_with_timeout(Duration::from_secs(10));
    let response = wait.await.unwrap();
    match response {
        async_imap::extensions::idle::IdleResponse::NewData(data) => {
            assert!(crate::imap_idle::is_change_response(data.parsed()), "{:?}", data.parsed());
        }
        other => panic!("expected new data, got {other:?}"),
    }
    let mut watcher = idle.done().await.unwrap();
    sender.await.unwrap();
    let _ = watcher.logout().await;
}


fn find<'a>(msgs: &'a [MailMessage], subject: &str) -> &'a MailMessage {
    msgs.iter().find(|m| m.subject == subject).unwrap_or_else(|| panic!("{subject} fehlt"))
}

fn all_messages(db: &Database, account_id: &str) -> Vec<MailMessage> {
    let mut out = Vec::new();
    for t in db.list_threads(Some(account_id), "ALL", None, 100).unwrap() {
        out.extend(db.get_thread_messages(account_id, &t.thread_id).unwrap());
    }
    // Trash and spam are not part of "ALL".
    for folder in ["TRASH", "SPAM"] {
        for t in db.list_threads(Some(account_id), folder, None, 100).unwrap() {
            for m in db.get_thread_messages(account_id, &t.thread_id).unwrap() {
                if !out.iter().any(|x: &MailMessage| x.id == m.id) {
                    out.push(m);
                }
            }
        }
    }
    out
}

/// Runs a label change like the app's commands do: on the server, then mirrored locally.
async fn change(
    s: &mut ImapSession,
    db: &Arc<Database>,
    config: &mut ImapAccountConfig,
    account_id: &str,
    msgs: &[MailMessage],
    add: &[&str],
    remove: &[&str],
) {
    let add: Vec<String> = add.iter().map(|x| x.to_string()).collect();
    let remove: Vec<String> = remove.iter().map(|x| x.to_string()).collect();
    let (local, _) = super::actions::apply_label_change(s, config, msgs, &add, &remove).await.unwrap();
    for (id, a, r) in &local {
        db.apply_label_delta(account_id, None, Some(id), a, r).unwrap();
    }
}

#[tokio::test]
#[ignore]
async fn greenmail_actions_send_and_drafts() {
    let user = format!("u{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let other = format!("o{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let mut admin = session(&user).await;
    let with_attachment = "From: Shop <shop@example.org>\r\nTo: test@localhost\r\nSubject: Rechnung\r\n\
Message-ID: <inv@example.org>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"B\"\r\n\r\n\
--B\r\nContent-Type: text/plain\r\n\r\nAnbei\r\n--B\r\nContent-Type: application/pdf; name=\"r.pdf\"\r\n\
Content-Disposition: attachment; filename=\"r.pdf\"\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0xLjQK\r\n--B--\r\n";
    admin.append("INBOX", None, None, with_attachment).await.unwrap();
    admin.append("INBOX", None, None, mail("a1", "Archivieren", "", "weg damit")).await.unwrap();
    admin.append("INBOX", None, None, mail("t1", "Löschen", "", "in den Papierkorb")).await.unwrap();

    let (db, mut config, dir) = test_db(&user);
    let mut s = session(&user).await;
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    assert_eq!(config.folders.archive, None, "no archive folder yet");

    // Read + star: flags on the server.
    let msgs = all_messages(&db, &user);
    let invoice = find(&msgs, "Rechnung").clone();
    change(&mut s, &db, &mut config, &user, &[invoice.clone()], &["STARRED"], &["UNREAD"]).await;
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    let invoice_now = find(&all_messages(&db, &user), "Rechnung").clone();
    assert!(invoice_now.is_starred && !invoice_now.is_unread, "flags survive a sync, so they are on the server");

    // Attachment straight from the server.
    let raw = super::actions::fetch_raw(&mut s, &invoice_now.id).await.unwrap();
    let pdf = invoice_now.attachments.iter().find(|a| a.file_name == "r.pdf").unwrap();
    let bytes = super::actions::attachment_bytes(&raw, pdf.id.parse().unwrap()).unwrap();
    assert_eq!(bytes, b"%PDF-1.4\n");

    // Archive: XCMail creates "Archiv", the message moves there; undo brings it back.
    let archive_me = find(&msgs, "Archivieren").clone();
    change(&mut s, &db, &mut config, &user, &[archive_me], &[], &["INBOX"]).await;
    assert_eq!(config.folders.archive.as_deref(), Some("Archiv"));
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    let archived = find(&all_messages(&db, &user), "Archivieren").clone();
    assert!(archived.id.starts_with("Archiv/"), "{}", archived.id);
    assert!(archived.label_ids.contains(&"FOLDER:Archiv".to_string()));
    assert_eq!(db.imap_message_ids_in_folder(&user, "INBOX").unwrap().len(), 2);
    change(&mut s, &db, &mut config, &user, &[archived], &["INBOX"], &[]).await;
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    assert!(find(&all_messages(&db, &user), "Archivieren").id.starts_with("INBOX/"));

    // Trash ("Papierkorb" is created) and back.
    let trash_me = find(&all_messages(&db, &user), "Löschen").clone();
    change(&mut s, &db, &mut config, &user, &[trash_me], &["TRASH"], &["INBOX"]).await;
    assert_eq!(config.folders.trash.as_deref(), Some("Papierkorb"));
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    let trashed = find(&all_messages(&db, &user), "Löschen").clone();
    assert!(trashed.label_ids.contains(&"TRASH".to_string()), "{:?}", trashed.label_ids);
    change(&mut s, &db, &mut config, &user, &[trashed], &["INBOX"], &["TRASH"]).await;
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    assert!(find(&all_messages(&db, &user), "Löschen").id.starts_with("INBOX/"));

    // Draft: "Entwürfe" is created (UTF-7 encoded on the server) and the draft synced back.
    let (drafts, _) = super::actions::ensure_role_folder(&mut s, &mut config, super::actions::Role::Drafts).await.unwrap();
    assert_eq!(drafts, "Entw&APw-rfe");
    super::actions::append(&mut s, &drafts, "(\\Draft \\Seen)", mail("d1", "Entwurf", "", "noch nicht fertig").as_bytes())
        .await
        .unwrap();
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    let draft = find(&all_messages(&db, &user), "Entwurf").clone();
    assert!(draft.label_ids.contains(&"DRAFT".to_string()));

    // SMTP: To = this user, Bcc = another user. Both get it; nobody sees the Bcc header.
    let request = ComposeRequest {
        account_id: user.clone(),
        to: format!("{user}@localhost"),
        cc: None,
        bcc: Some(format!("{other}@localhost")),
        subject: "Per SMTP".into(),
        body_text: "Hallo über SMTP".into(),
        body_html: String::new(),
        attachment_paths: vec![],
        in_reply_to: None,
        references: None,
        thread_id: None,
    };
    let raw = crate::gmail::build_mime_raw(&format!("{user}@localhost"), "Test", &request).unwrap();
    let envelope = crate::gmail::smtp_envelope(&format!("{user}@localhost"), &request).unwrap();
    super::smtp::send_plain(HOST, 3025, &envelope, &crate::gmail::strip_bcc_header(&raw)).await.unwrap();
    tokio::time::sleep(Duration::from_millis(500)).await;
    // GreenMail delivers SMTP mail for "x@localhost" to the login "x@localhost".
    let inbox_text = |login: String| async move {
        let mut r = session(&login).await;
        let mailbox = r.select("INBOX").await.unwrap();
        let fetches: Vec<_> = r.fetch("1:*", "BODY.PEEK[]").await.unwrap().try_collect().await.unwrap();
        let texts: Vec<String> = fetches.iter().filter_map(|f| f.body()).map(|b| String::from_utf8_lossy(b).to_string()).collect();
        let _ = r.logout().await;
        (mailbox.exists, texts)
    };
    let (count, texts) = inbox_text(format!("{user}@localhost")).await;
    assert_eq!(count, 1, "To recipient got the mail");
    assert!(texts[0].contains("Subject: Per SMTP"));
    assert!(!texts[0].to_ascii_lowercase().contains("bcc:"), "Bcc header leaked: {}", texts[0]);
    let (count, texts) = inbox_text(format!("{other}@localhost")).await;
    assert_eq!(count, 1, "Bcc recipient got the mail");
    assert!(!texts[0].contains(&other), "Bcc recipient is not named in the mail");

    let _ = s.logout().await;
    let _ = admin.logout().await;
    let _ = std::fs::remove_dir_all(dir);
}


#[tokio::test]
#[ignore]
async fn greenmail_custom_folders_are_synced_and_removed() {
    let user = format!("u{}", &uuid::Uuid::new_v4().simple().to_string()[..8]);
    let mut admin = session(&user).await;
    admin.create("Projekte").await.unwrap();
    admin.create("Kunden &- Partner").await.unwrap();
    admin.append("Projekte", None, None, mail("p1", "Projektplan", "", "Meilensteine")).await.unwrap();
    admin.append("INBOX", None, None, mail("i1", "Hallo", "", "Text")).await.unwrap();

    let (db, mut config, dir) = test_db(&user);
    let mut s = session(&user).await;
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    let names = db.imap_folder_names(&user).unwrap();
    assert!(names.contains(&"Projekte".to_string()), "{names:?}");
    assert!(names.contains(&"Kunden &- Partner".to_string()), "{names:?}");
    assert!(config.delimiter.is_some());
    let in_folder = db.list_threads(Some(&user), "FOLDER:Projekte", None, 10).unwrap();
    assert_eq!(in_folder.len(), 1);
    assert_eq!(super::folders::display_name("Kunden &- Partner", config.delimiter.as_deref()), "Kunden & Partner");
    let counts = db.get_folder_counts(Some(&user)).unwrap();
    assert_eq!(counts.folders.get("FOLDER:Projekte"), Some(&1));
    assert_eq!(counts.inbox, 1);

    // Move into a custom folder and back, as "Verschieben nach" does.
    let hallo = all_messages(&db, &user).into_iter().find(|m| m.subject == "Hallo").unwrap();
    change(&mut s, &db, &mut config, &user, &[hallo], &["FOLDER:Projekte"], &["INBOX"]).await;
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    assert_eq!(db.list_threads(Some(&user), "FOLDER:Projekte", None, 10).unwrap().len(), 2);
    assert_eq!(db.list_threads(Some(&user), "INBOX", None, 10).unwrap().len(), 0);

    // Folder deleted on the server: its local copies go too.
    admin.delete("Projekte").await.unwrap();
    // Every sync in the app runs on a new session (this one still had the folder selected).
    let _ = s.logout().await;
    let mut s = session(&user).await;
    sync_with_session(&mut s, &db, &user, &mut config).await.unwrap();
    assert!(!db.imap_folder_names(&user).unwrap().contains(&"Projekte".to_string()));
    assert_eq!(db.list_threads(Some(&user), "FOLDER:Projekte", None, 10).unwrap().len(), 0);

    let _ = s.logout().await;
    let _ = admin.logout().await;
    let _ = std::fs::remove_dir_all(dir);
}
