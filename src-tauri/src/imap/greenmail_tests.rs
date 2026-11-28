//! End-to-end tests against a real IMAP server: GreenMail standalone on localhost
//! (`java -Dgreenmail.setup.test.imap -Dgreenmail.users=test:secret@localhost -jar greenmail.jar`).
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
