//! Tests of "Send after Claude checks" (`check.rs`). Same rig as `send_tests.rs`: the real broker engine aimed at a
//! mockito server, so nothing here reaches Shortcut. Ticket and wording are this file's own, since the send ledger
//! is process-wide.

use super::check::{arm_draft_send_in, ArmParams};
use super::*;
use crate::daemon::broker::front::testing::engine_against;
use crate::daemon::rpc::Transport;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::types::Settings;
use serde_json::json;

const SC: &str = "CANARY-SC-check-token";

struct Rig {
    server: mockito::ServerGuard,
    state: Arc<DaemonState>,
    root: tempfile::TempDir,
    _dir: tempfile::TempDir,
    _env: crate::daemon::subchats::TempDataDir,
}

async fn rig() -> (Rig, String) {
    let env = crate::daemon::subchats::TempDataDir::new();
    let server = mockito::Server::new_async().await;
    let dir = tempfile::tempdir().unwrap();
    let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    state.registry.upsert_interactive("s1", std::path::Path::new("."), "proj-1", "2026-12-18T00:00:00Z");
    state.install_broker_engine(Arc::new(engine_against(&server.url(), dir.path(), &[("SHORTCUT_API_TOKEN", SC)])));
    let r = Rig { server, state, root: tempfile::tempdir().unwrap(), _dir: dir, _env: env };
    let added = write_draft_at(
        Some(r.root.path()),
        &r.state,
        "s1",
        "add",
        &json!({"topic": "retest note", "recipient": "Lenar", "body": "Retested fine.", "target": {"service": "shortcut", "key": "sc-70001"}}),
    )
    .unwrap();
    let id = added["draft"]["id"].as_str().unwrap().to_string();
    (r, id)
}

impl Rig {
    fn arm(&self, id: &str, version: u32, transport: &Transport) -> Result<Value, String> {
        let p = ArmParams { session_id: "s1".into(), id: id.into(), recipient: "Lenar".into(), version, ticket: "sc-70001".into(), disarm: false };
        arm_draft_send_in(Some(self.root.path()), &self.state, transport, p)
    }

    fn checked(&self, id: &str, args: Value) -> Result<Value, String> {
        let mut a = args;
        a["id"] = json!(id);
        write_draft_at(Some(self.root.path()), &self.state, "s1", "checked", &a)
    }

    fn variant(&self) -> crate::sessions::message_drafts::DraftVariant {
        list_for(Some(self.root.path()), "proj-1").remove(0).variants.remove(0)
    }

    /// The release posts on a spawned task: wait for its outcome to land in the store.
    async fn settled(&self, until: impl Fn(&crate::sessions::message_drafts::DraftVariant) -> bool) {
        for _ in 0..100 {
            if until(&self.variant()) {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
        panic!("the post never settled");
    }
}

#[tokio::test]
async fn an_ok_check_posts_what_joe_armed_once_and_marks_it_sent() {
    let (mut r, id) = rig().await;
    let post = r
        .server
        .mock("POST", "/api/v3/stories/70001/comments")
        .match_header("shortcut-token", SC)
        .match_body(mockito::Matcher::Json(json!({"text": "Retested fine."})))
        .with_status(201)
        .with_body("{}")
        .expect(1)
        .create_async()
        .await;
    r.arm(&id, 1, &Transport::Local).unwrap();
    let a = r.checked(&id, json!({"ok": true})).unwrap();
    assert_eq!(a["sending"], json!(true));
    r.settled(|v| v.sent).await;
    post.assert_async().await;
    // The mark is spent: a second ok answer posts nothing.
    let again = r.checked(&id, json!({"ok": true})).unwrap();
    assert_eq!(again["sent"], json!(false));
}

#[tokio::test]
async fn an_ok_check_with_nothing_armed_posts_nothing() {
    let (mut r, id) = rig().await;
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    let a = r.checked(&id, json!({"ok": true})).unwrap();
    assert_eq!(a["armed"], json!(false));
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    none.assert_async().await;
    assert!(!r.variant().sent, "a chat cannot post a wording Joe never armed");
}

#[tokio::test]
async fn a_revised_wording_is_not_posted_and_the_card_says_so() {
    let (mut r, id) = rig().await;
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    r.arm(&id, 1, &Transport::Local).unwrap();
    write_draft_at(Some(r.root.path()), &r.state, "s1", "revise", &json!({"id": id, "body": "A different wording."})).unwrap();
    let a = r.checked(&id, json!({"ok": true})).unwrap();
    assert_eq!(a["changed"], json!(true));
    none.assert_async().await;
    let v = r.variant();
    assert!(!v.sent);
    let note = v.check_note.expect("the card says why nothing went out");
    assert_eq!(note.version, 2);
    assert!(note.note.contains("nothing was sent"));
}

#[tokio::test]
async fn an_edit_that_keeps_the_version_number_is_not_posted() {
    let (mut r, id) = rig().await;
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    // Joe's own edit starts v2; arm that, then amend it in place (same version number, new words).
    set_draft_body_at(Some(r.root.path()), &r.state, "s1", &id, "Lenar", "my wording").unwrap();
    r.arm(&id, 2, &Transport::Local).unwrap();
    set_draft_body_at(Some(r.root.path()), &r.state, "s1", &id, "Lenar", "my wording, edited again").unwrap();
    let a = r.checked(&id, json!({"ok": true})).unwrap();
    assert_eq!(a["changed"], json!(true));
    none.assert_async().await;
    assert!(!r.variant().sent);
}

#[tokio::test]
async fn a_failed_check_says_its_note_and_spends_the_mark() {
    let (mut r, id) = rig().await;
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    r.arm(&id, 1, &Transport::Local).unwrap();
    r.checked(&id, json!({"ok": false, "note": "sc-70002 is the ticket, not sc-70001"})).unwrap();
    let note = r.variant().check_note.expect("note stored");
    assert_eq!((note.version, note.note.as_str()), (1, "sc-70002 is the ticket, not sc-70001"));
    // The failed check spent the mark: an ok answer afterwards posts nothing.
    r.checked(&id, json!({"ok": true})).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    none.assert_async().await;
    assert!(r.variant().check_note.is_none(), "a passing check clears the complaint");
}

#[tokio::test]
async fn only_the_desktop_and_the_phone_can_arm() {
    let (r, id) = rig().await;
    assert!(r.arm(&id, 1, &Transport::PeerMachine("m".into())).is_err());
    assert!(r.arm(&id, 1, &Transport::Phone).is_ok());
    assert!(r.arm(&id, 3, &Transport::Local).is_err(), "a version Joe did not see is refused");
}

#[tokio::test]
async fn a_post_the_ticket_refuses_leaves_the_draft_unsent_with_a_note() {
    let (mut r, id) = rig().await;
    let post = r.server.mock("POST", "/api/v3/stories/70001/comments").with_status(404).with_body("{}").expect(1).create_async().await;
    r.arm(&id, 1, &Transport::Local).unwrap();
    r.checked(&id, json!({"ok": true})).unwrap();
    r.settled(|v| v.check_note.is_some()).await;
    post.assert_async().await;
    let v = r.variant();
    assert!(!v.sent);
    assert!(v.check_note.unwrap().note.contains("Nothing was sent"));
}

#[tokio::test]
async fn disarming_forgets_the_mark_so_a_later_ok_posts_nothing() {
    let (mut r, id) = rig().await;
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    r.arm(&id, 1, &Transport::Local).unwrap();
    let off = ArmParams { session_id: "s1".into(), id: id.clone(), recipient: "Lenar".into(), version: 0, ticket: String::new(), disarm: true };
    arm_draft_send_in(Some(r.root.path()), &r.state, &Transport::Local, off).unwrap();
    r.checked(&id, json!({"ok": true})).unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    none.assert_async().await;
    assert!(!r.variant().sent);
}

#[tokio::test]
async fn an_archived_draft_is_not_posted_by_a_late_ok() {
    let (mut r, id) = rig().await;
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    r.arm(&id, 1, &Transport::Local).unwrap();
    set_draft_state_at(Some(r.root.path()), &r.state, "s1", &id, "archived").unwrap();
    let a = r.checked(&id, json!({"ok": true})).unwrap();
    assert_eq!(a["stale"], json!(true));
    tokio::time::sleep(std::time::Duration::from_millis(150)).await;
    none.assert_async().await;
    assert!(!r.variant().sent);
}
