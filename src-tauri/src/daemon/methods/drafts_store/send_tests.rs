//! Tests of `send_message_draft` (`send.rs`). The broker engine is the real one aimed at a mockito server with
//! in-memory secrets: nothing here reaches Shortcut or Linear. The send ledger is process-wide, so every test
//! uses message ids no other test uses.

use super::send::{send_message_draft_in, SendParams};
use super::*;
use crate::daemon::broker::front::testing::engine_against;
use crate::daemon::rpc::Transport;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::types::Settings;
use serde_json::json;

const SC: &str = "CANARY-SC-send-token";
const LIN: &str = "CANARY-LIN-send-key";

struct Rig {
    server: mockito::ServerGuard,
    state: Arc<DaemonState>,
    root: tempfile::TempDir,
    /// The ticket key the card shows, which a press names.
    ticket: String,
    _dir: tempfile::TempDir,
    _env: crate::daemon::subchats::TempDataDir,
}

async fn rig(secrets: &[(&str, &str)]) -> Rig {
    let env = crate::daemon::subchats::TempDataDir::new();
    let server = mockito::Server::new_async().await;
    let dir = tempfile::tempdir().unwrap();
    let state = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    state.registry.upsert_interactive("s1", std::path::Path::new("."), "proj-1", "2026-12-17T00:00:00Z");
    state.install_broker_engine(Arc::new(engine_against(&server.url(), dir.path(), secrets)));
    Rig { server, state, root: tempfile::tempdir().unwrap(), ticket: "sc-56117".into(), _dir: dir, _env: env }
}

impl Rig {
    fn write(&self, args: Value) -> String {
        let added = write_draft_at(Some(self.root.path()), &self.state, "s1", "add", &args).unwrap();
        added["draft"]["id"].as_str().unwrap().to_string()
    }

    fn params(&self, id: &str, recipient: &str, version: u32, msg: &str) -> SendParams {
        SendParams { session_id: "s1".into(), id: id.into(), recipient: recipient.into(), version, client_msg_id: msg.into(), ticket: self.ticket.clone() }
    }

    async fn send(&self, id: &str, recipient: &str, version: u32, msg: &str) -> Result<Value, String> {
        send_message_draft_in(Some(self.root.path()), &self.state, &Transport::Local, self.params(id, recipient, version, msg)).await
    }

    fn stored(&self) -> Vec<MessageDraft> {
        list_for(Some(self.root.path()), "proj-1")
    }
}

fn shortcut_draft() -> Value {
    json!({"topic": "retest note", "recipient": "Lenar", "body": "Retested **fine** on staging.", "target": {"service": "shortcut", "key": "sc-56117"}})
}

#[tokio::test]
async fn a_click_posts_the_shown_wording_as_a_story_comment_and_marks_it_sent() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    let post = r
        .server
        .mock("POST", "/api/v3/stories/56117/comments")
        .match_header("shortcut-token", SC)
        .match_body(mockito::Matcher::Json(json!({"text": "Retested **fine** on staging."})))
        .with_status(201)
        // The service echoes the token back: it must not reach the answer.
        .with_body(format!(r#"{{"id":9,"text":"x","echo":"{SC}"}}"#))
        .expect(1)
        .create_async()
        .await;
    let v = r.send(&id, "Lenar", 1, "click-sc-1").await.unwrap();
    post.assert_async().await;
    assert_eq!(v["sent"], json!(true));
    assert!(!v.to_string().contains(SC), "the answer never carries the token: {v}");
    let d = &r.stored()[0];
    assert!(d.variants[0].sent);
    assert_eq!(d.state, DraftState::Copied, "the only wording went out");
}

#[tokio::test]
async fn a_click_posts_a_linear_comment_through_commentcreate() {
    let mut r = rig(&[("LINEAR_API_KEY", LIN)]).await;
    r.ticket = "REV-7345".into();
    let id = r.write(json!({"topic": "reply", "recipient": "Tajana", "body": "Looks right.", "target": {"service": "linear", "key": "REV-7345"}}));
    let post = r
        .server
        .mock("POST", "/graphql")
        .match_header("authorization", LIN)
        .match_body(mockito::Matcher::PartialJson(json!({"variables": {"input": {"issueId": "REV-7345", "body": "Looks right."}}})))
        .with_status(200)
        .with_body(r#"{"data":{"commentCreate":{"success":true}}}"#)
        .expect(1)
        .create_async()
        .await;
    let v = r.send(&id, "Tajana", 1, "click-lin-1").await.unwrap();
    post.assert_async().await;
    assert_eq!(v["sent"], json!(true));
    assert!(r.stored()[0].variants[0].sent);
}

#[tokio::test]
async fn a_peer_machine_is_refused_and_nothing_goes_out() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    for t in [Transport::PeerMachine("m".into())] {
        let e = send_message_draft_in(Some(r.root.path()), &r.state, &t, r.params(&id, "Lenar", 1, "peer-1")).await.unwrap_err();
        assert!(e.contains("only for your own"), "{e}");
    }
    none.assert_async().await;
    assert!(!r.stored()[0].variants[0].sent);
    // The phone is Joe's own device.
    let post = r.server.mock("POST", "/api/v3/stories/56117/comments").with_status(201).with_body("{}").expect(1).create_async().await;
    send_message_draft_in(Some(r.root.path()), &r.state, &Transport::Phone, r.params(&id, "Lenar", 1, "peer-2")).await.unwrap();
    post.assert_async().await;
}

#[tokio::test]
async fn a_repeated_message_id_answers_the_first_and_posts_once() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    let post = r.server.mock("POST", "/api/v3/stories/56117/comments").with_status(201).with_body("{}").expect(1).create_async().await;
    let first = r.send(&id, "Lenar", 1, "dedupe-1").await.unwrap();
    let again = r.send(&id, "Lenar", 1, "dedupe-1").await.unwrap();
    assert_eq!(first, again);
    post.assert_async().await;
    // A new message id for a wording already marked sent posts nothing either.
    let e = r.send(&id, "Lenar", 1, "dedupe-2").await.unwrap_err();
    assert!(e.contains("already marked sent"), "{e}");
}

#[tokio::test]
async fn a_failed_post_leaves_the_draft_unsent_and_says_what_is_certain() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    // The error body quotes the token: the sentence must not.
    let refused = r.server.mock("POST", "/api/v3/stories/56117/comments").with_status(422).with_body(format!("bad {SC}")).expect(1).create_async().await;
    let e = r.send(&id, "Lenar", 1, "fail-1").await.unwrap_err();
    refused.assert_async().await;
    assert!(e.contains("422") && e.contains("Nothing was sent") && !e.contains(SC), "{e}");
    let d = &r.stored()[0];
    assert!((d.variants[0].sent, d.state) == (false, DraftState::NeedsYou), "the draft stays unsent");

    // A server error may follow an applied change: the sentence says to check, never "nothing was sent".
    let down = r.server.mock("POST", "/api/v3/stories/56117/comments").with_status(502).with_body("gateway").expect(1).create_async().await;
    let e = r.send(&id, "Lenar", 1, "fail-2").await.unwrap_err();
    down.assert_async().await;
    assert!(e.contains("may have been posted") && !e.contains("Nothing was sent"), "{e}");
    assert!(!r.stored()[0].variants[0].sent);
}

#[tokio::test]
async fn a_missing_token_is_a_quiet_refusal_that_posts_nothing() {
    let mut r = rig(&[]).await;
    let id = r.write(shortcut_draft());
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    let e = r.send(&id, "Lenar", 1, "tok-1").await.unwrap_err();
    none.assert_async().await;
    assert!(e.contains("no token stored") && e.contains("Nothing was sent"), "{e}");
    assert!(!r.stored()[0].variants[0].sent);
}

#[tokio::test]
async fn a_version_that_is_no_longer_current_is_not_sent() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    write_draft_at(Some(r.root.path()), &r.state, "s1", "revise", &json!({"id": id, "body": "a second wording"})).unwrap();
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    let e = r.send(&id, "Lenar", 1, "ver-1").await.unwrap_err();
    none.assert_async().await;
    assert!(e.contains("changed") && e.contains("Nothing was sent"), "{e}");
    // The version the card shows now is the one that posts, with its own text.
    let post = r
        .server
        .mock("POST", "/api/v3/stories/56117/comments")
        .match_body(mockito::Matcher::Json(json!({"text": "a second wording"})))
        .with_status(201)
        .with_body("{}")
        .expect(1)
        .create_async()
        .await;
    r.send(&id, "Lenar", 2, "ver-2").await.unwrap();
    post.assert_async().await;
}

#[tokio::test]
async fn a_draft_with_no_ticket_cannot_be_sent() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(json!({"topic": "standup", "recipient": "Lenar", "body": "hi", "platform": "Slack"}));
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    let e = r.send(&id, "Lenar", 1, "slack-1").await.unwrap_err();
    none.assert_async().await;
    assert!(e.contains("no ticket"), "{e}");
}

#[tokio::test]
async fn a_draft_stored_before_targets_existed_posts_where_its_card_says() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let old = json!({
        "drafts": [{
            "id": "d1", "topic": "retest note", "brief": "why", "state": "needs-you",
            "receipts": [],
            "variants": [{
                "recipient": "Shortcut ticket sc-56117", "handle_n": 1, "current": 2,
                "versions": [
                    {"n": 1, "body": "first", "author": "ai", "note": "first pass", "created_at": "2026-12-01T00:00:00Z"},
                    {"n": 2, "body": "second", "author": "user", "note": "your edit", "created_at": "2026-12-01T00:01:00Z"}
                ]
            }],
            "origin_session_id": "s1", "origin_label": "chat A",
            "created_at": "2099-01-01T00:00:00Z", "updated_at": "2099-01-01T00:00:00Z", "seen_by_origin": true
        }],
        "handles": {}
    });
    std::fs::write(store::draft_path(r.root.path(), "proj-1"), old.to_string()).unwrap();
    let post = r
        .server
        .mock("POST", "/api/v3/stories/56117/comments")
        .match_body(mockito::Matcher::Json(json!({"text": "second"})))
        .with_status(201)
        .with_body("{}")
        .expect(1)
        .create_async()
        .await;
    r.send("d1", "", 2, "old-1").await.unwrap();
    post.assert_async().await;
    let d = &r.stored()[0];
    assert!(d.variants[0].sent && d.variants[0].target.is_none(), "the target was read, never written");
    assert_eq!((d.variants[0].versions.len(), d.brief.as_str()), (2, "why"));
}

#[tokio::test]
async fn a_ticket_that_is_not_the_one_the_card_showed_is_not_posted() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    r.ticket = "sc-99999".into();
    let none = r.server.mock("POST", mockito::Matcher::Any).expect(0).create_async().await;
    let e = r.send(&id, "Lenar", 1, "tkt-1").await.unwrap_err();
    none.assert_async().await;
    assert!(e.contains("ticket") && e.contains("Nothing was sent"), "{e}");
    assert!(!r.stored()[0].variants[0].sent);
}

#[tokio::test]
async fn a_caller_that_goes_away_mid_post_still_gets_the_wording_marked_sent() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    let post = r
        .server
        .mock("POST", "/api/v3/stories/56117/comments")
        .with_status(201)
        .with_body_from_request(|_| {
            std::thread::sleep(std::time::Duration::from_millis(400));
            b"{}".to_vec()
        })
        .expect(1)
        .create_async()
        .await;
    // The caller's future is dropped while the comment is on its way.
    let gone = tokio::time::timeout(std::time::Duration::from_millis(80), r.send(&id, "Lenar", 1, "gone-1")).await;
    assert!(gone.is_err(), "the call was still posting when the caller left");
    tokio::time::sleep(std::time::Duration::from_millis(1200)).await;
    post.assert_async().await;
    assert!(r.stored()[0].variants[0].sent, "the post finished and marked the wording sent without its caller");
    let e = r.send(&id, "Lenar", 1, "gone-2").await.unwrap_err();
    assert!(e.contains("already marked sent"), "{e}");
}

#[tokio::test]
async fn a_comment_the_store_would_not_mark_is_said_and_never_posted_again() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    let store_file = store::draft_path(r.root.path(), "proj-1");
    // The store file goes away while the comment is on its way, so the sent mark cannot be written.
    let post = r
        .server
        .mock("POST", "/api/v3/stories/56117/comments")
        .with_status(201)
        .with_body_from_request(move |_| {
            std::fs::remove_file(&store_file).unwrap();
            b"{}".to_vec()
        })
        .expect(1)
        .create_async()
        .await;
    let v = r.send(&id, "Lenar", 1, "unm-1").await.unwrap();
    post.assert_async().await;
    assert_eq!((v["sent"].clone(), v["marked"].clone()), (json!(true), json!(false)), "{v}");
    // The wording is remembered as posted, so a press of the same version (say, after the store is restored) is refused.
    assert!(super::send::was_posted(&format!("{id}/lenar"), 1, "Retested **fine** on staging."));
}

#[test]
fn a_target_whose_key_and_id_name_different_tickets_is_not_posted() {
    use super::send::comment_call;
    use crate::sessions::message_drafts::{DraftService, DraftTarget};
    let t = |service, key: &str, id: &str| DraftTarget { service, key: key.into(), id: id.into() };
    assert!(comment_call(&t(DraftService::Shortcut, "sc-56117", "56117"), "x").is_ok());
    assert!(comment_call(&t(DraftService::Shortcut, "sc-56117", "99999"), "x").unwrap_err().contains("does not match"));
    assert!(comment_call(&t(DraftService::Linear, "REV-7345", "REV-7345"), "x").is_ok());
    assert!(comment_call(&t(DraftService::Linear, "REV-7345", "REV-1"), "x").unwrap_err().contains("does not match"));
}

#[tokio::test]
async fn a_revision_made_during_the_post_is_not_marked_sent() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    let store_file = store::draft_path(r.root.path(), "proj-1");
    let draft_id = id.clone();
    let post = r
        .server
        .mock("POST", "/api/v3/stories/56117/comments")
        .with_status(201)
        .with_body_from_request(move |_| {
            store::revise_at(&store_file, &draft_id, "Lenar", "A newer wording.", "").unwrap();
            b"{}".to_vec()
        })
        .expect(1)
        .create_async()
        .await;
    let v = r.send(&id, "Lenar", 1, "rev-1").await.unwrap();
    post.assert_async().await;
    assert_eq!(v["marked"], json!(false), "{v}");
    let d = &r.stored()[0];
    assert!(!d.variants[0].sent, "the newer wording was never posted");
    assert!(super::send::was_posted(&format!("{id}/lenar"), 1, "Retested **fine** on staging."));
    assert!(!super::send::was_posted(&format!("{id}/lenar"), 2, "A newer wording."));
}

#[tokio::test]
async fn a_user_edit_rewriting_the_current_version_during_the_post_is_not_marked_sent() {
    let mut r = rig(&[("SHORTCUT_API_TOKEN", SC)]).await;
    let id = r.write(shortcut_draft());
    let store_file = store::draft_path(r.root.path(), "proj-1");
    // Joe's own edit is the current version (v2), so a second edit amends it in place and keeps the number.
    store::set_body_at(&store_file, &id, "Lenar", "First edit.").unwrap();
    let draft_id = id.clone();
    let post = r
        .server
        .mock("POST", "/api/v3/stories/56117/comments")
        .match_body(mockito::Matcher::Json(json!({"text": "First edit."})))
        .with_status(201)
        .with_body_from_request(move |_| {
            store::set_body_at(&store_file, &draft_id, "Lenar", "Second edit.").unwrap();
            b"{}".to_vec()
        })
        .expect(1)
        .create_async()
        .await;
    let v = r.send(&id, "Lenar", 2, "ued-1").await.unwrap();
    post.assert_async().await;
    assert_eq!(v["marked"], json!(false), "{v}");
    assert!(!r.stored()[0].variants[0].sent, "the second edit was never posted");
    // The first edit is on the ticket and held back; the second edit keeps version 2 but is a new wording.
    assert!(super::send::was_posted(&format!("{id}/lenar"), 2, "First edit."));
    assert!(!super::send::was_posted(&format!("{id}/lenar"), 2, "Second edit."));
}

#[tokio::test]
async fn a_task_cut_off_after_the_comment_landed_holds_that_version_back_but_not_a_revision() {
    use super::send::{claim, was_posted};
    let mut first = claim("cut-1", "d12/lenar").unwrap().ok().expect("claimed");
    first.landed(1, "words");
    drop(first);
    assert!(was_posted("d12/lenar", 1, "words"));
    assert!(!was_posted("d12/lenar", 2, "words"), "a revised wording is a new comment");
    assert!(!was_posted("d12/lenar", 1, "other words"), "an edit that kept the version number is a new comment");
    assert!(was_posted("d12/lenar", 1, "  words\n"), "trailing whitespace alone is not a new comment");
    drop(claim("cut-2", "d10/lenar").unwrap().ok().expect("claimed"));
    assert!(!was_posted("d10/lenar", 1, "words"), "a press cut off before the comment landed may be pressed again");
}

#[tokio::test]
async fn a_press_still_posting_keeps_its_slot_when_the_ledger_is_full() {
    use super::send::{trim, Ledger, Slot};
    // A ledger of its own: the process-wide one is shared with the parallel tests, whose entries this would evict.
    let mut l = Ledger::default();
    l.by_msg.insert("held".into(), Slot::Posting);
    l.order.push_back("held".into());
    for i in 0..300 {
        l.by_msg.insert(format!("m{i}"), Slot::Done(Ok(json!({}))));
        l.order.push_back(format!("m{i}"));
        trim(&mut l);
    }
    assert!(matches!(l.by_msg.get("held"), Some(Slot::Posting)), "a press still posting keeps its slot");
    assert!(l.by_msg.len() <= 258, "the finished ones are still trimmed: {}", l.by_msg.len());
    assert!(l.by_msg.get("m0").is_none() && l.by_msg.get("m299").is_some());
}

#[tokio::test]
async fn a_second_wording_send_while_one_is_posting_is_refused() {
    use super::send::claim;
    let first = claim("busy-1", "d9/lenar").unwrap().ok().expect("claimed");
    let second = claim("busy-2", "d9/lenar");
    assert!(second.is_err() && second.err().unwrap().contains("already being sent"));
    // Dropped without an answer (the call was cut off): the wording is free again and the id forgotten.
    drop(first);
    let again = claim("busy-2", "d9/lenar").unwrap().ok().expect("claimed again");
    drop(again);
}
