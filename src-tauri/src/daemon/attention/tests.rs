use super::sources::{self, SubState};
use super::*;
use crate::ask::answer_state::AnswerState;
use crate::daemon::reminders::Reminder;
use crate::daemon::subchats::card_log::CardEntry;
use crate::daemon::subchats::TempDataDir;
use crate::sessions::message_drafts::MessageDraft;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

/// The fixture the Feed's own derive reads too (`tests/attention-parity.test.mjs`).
const FIXTURE: &str = include_str!("../../../../tests/fixtures/attention-parity.json");

fn fixture() -> Value {
    serde_json::from_str(FIXTURE).expect("fixture is json")
}

fn marks_of(chat: &Value) -> AnswerState {
    let mut m = AnswerState::default();
    for id in chat["marks"]["dismissed"].as_array().into_iter().flatten().filter_map(Value::as_str) {
        m.dismissed.insert(id.to_string(), 1);
    }
    m
}

/// Every candidate the daemon-side sources make for one fixture chat, the way `gather::collect` makes them.
fn candidates_of(chat: &Value, now: i64) -> Vec<Candidate> {
    let id = chat["id"].as_str().unwrap();
    let project = chat["project_id"].as_str().unwrap();
    let marks = marks_of(chat);
    let cards: Vec<CardEntry> = serde_json::from_value(chat["cards"].clone()).expect("cards parse");
    let mut out = sources::sub_card_candidates(id, project, &cards, &marks, &HashMap::new(), now);
    for s in chat["subs"].as_array().unwrap() {
        let sub = SubState {
            id: s["id"].as_str().unwrap().into(),
            name: s["name"].as_str().unwrap().into(),
            idle_since_ms: s["idle_since_ms"].as_i64(),
            active: s["active"].as_bool().unwrap(),
            finished: s["finished"].as_bool().unwrap(),
        };
        out.extend(sources::stopped_candidate(id, project, &sub, &cards, &marks, now));
    }
    for d in chat["drafts"].as_array().unwrap() {
        let d: MessageDraft = serde_json::from_value(d.clone()).expect("draft parses");
        out.extend(sources::draft_candidate(id, project, &d, &marks, now));
    }
    for r in chat["reminders"].as_array().unwrap() {
        let r: Reminder = serde_json::from_value(r.clone()).expect("reminder parses");
        out.extend(sources::reminder_candidate(id, project, &r, &marks));
    }
    out
}

/// Parity with the Feed: for each fixture chat the queue holds exactly the topics the Feed derive marks
/// needs-Joe (the JS side asserts the same list from the same file), so nothing the Feed asks of Joe is
/// missing here and no quiet kind (a clean finish, finish notes, a waiting blocker, an answer, a shipped
/// release, a retracted or dismissed card, a stale or copied draft) leaks in.
#[test]
fn the_queue_names_the_topics_the_feed_marks_needs_joe() {
    let fx = fixture();
    let now = fx["now_ms"].as_i64().unwrap();
    for chat in fx["chats"].as_array().unwrap() {
        let got: BTreeSet<String> = candidates_of(chat, now).into_iter().map(|c| c.topic).collect();
        let want: BTreeSet<String> = chat["expected_needs_joe"].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_string()).collect();
        assert_eq!(got, want, "chat {}", chat["id"]);
    }
}

#[test]
fn a_dismissed_card_comes_back_only_as_a_new_card() {
    let fx = fixture();
    let now = fx["now_ms"].as_i64().unwrap();
    let chat = &fx["chats"][0];
    let mut marks = marks_of(chat);
    let cards: Vec<CardEntry> = serde_json::from_value(chat["cards"].clone()).unwrap();
    let topics = |m: &AnswerState| -> BTreeSet<String> { sources::sub_card_candidates("main-a", "p1", &cards, m, &HashMap::new(), now).into_iter().map(|c| c.topic).collect() };
    assert!(!topics(&marks).contains("sub:s14"), "the dismissed do_this stays out");
    marks.restored.insert("do-15".into(), 2);
    assert!(topics(&marks).contains("sub:s14"), "restoring it brings it back");
    // A topic Joe closed stays closed until something newer arrives.
    let mut gone = AnswerState::default();
    gone.gone.insert("ticket:sc-57021".into(), crate::ask::answer_marks::GoneMark { at: i64::MAX, ..Default::default() });
    assert!(!topics(&gone).contains("ticket:sc-57021"));
    gone.gone.insert("ticket:sc-57021".into(), crate::ask::answer_marks::GoneMark { at: 1, ..Default::default() });
    assert!(topics(&gone).contains("ticket:sc-57021"), "a card newer than the mark reopens the topic");
}

#[test]
fn ticket_ids_and_topic_keys_follow_the_feed() {
    use sources::{sub_topic_key, ticket_id_in};
    assert_eq!(ticket_id_in("Fix sc-57021 now").as_deref(), Some("sc-57021"));
    assert_eq!(ticket_id_in("do pc-1969 (see pc-1969)").as_deref(), Some("pc-1969"));
    assert_eq!(ticket_id_in("sc-57021 and sc-57057"), None);
    assert_eq!(ticket_id_in("look-1969 and UTF-8"), None);
    assert_eq!(ticket_id_in("pc-12"), None, "fewer than three digits");
    assert_eq!(ticket_id_in("pc-1234567"), None, "more than six digits");
    assert_eq!(ticket_id_in("xpc-1969"), None, "the id must start a word");
    assert_eq!(ticket_id_in("mac2-4455").as_deref(), Some("mac2-4455"));
    assert_eq!(sub_topic_key("sc-57021 fix login", "s1"), "ticket:sc-57021");
    assert_eq!(sub_topic_key("Feed cards: sub icon", "s2"), "job:feed-cards");
    assert_eq!(sub_topic_key("ab: short head", "s3"), "sub:s3");
    assert_eq!(sub_topic_key("Key paster", "s8"), "sub:s8");
}

fn cand(chat: &str, project: &str, topic: &str, kind: AttentionKind, at_ms: i64) -> Candidate {
    Candidate {
        chat_id: chat.into(),
        project_id: project.into(),
        topic: topic.into(),
        kind,
        at_ms,
        title: String::new(),
        text: String::new(),
        writer: None,
        source: SourceRef { source: "card".into(), id: topic.into() },
    }
}

fn ids(q: &AttentionQueue) -> Vec<&str> {
    q.items.iter().map(|i| i.id.as_str()).collect()
}

/// With no order set the queue falls to kind (question, stuck, only-you, draft, reminder), then the longest wait.
#[test]
fn with_no_order_set_kind_then_age_decides() {
    let now = 10_000_000;
    let cands = vec![
        cand("c", "p1", "reminder:r:1", AttentionKind::Reminder, 100),
        cand("c", "p1", "draft:d", AttentionKind::Draft, 200),
        cand("c", "p1", "sub:new", AttentionKind::OnlyYou, 5_000),
        cand("c", "p1", "sub:old", AttentionKind::OnlyYou, 300),
        cand("c", "p1", "sub:stuck", AttentionKind::Stuck, 9_000),
        cand("c", "p1", "prompt:q", AttentionKind::Question, 9_500),
        cand("c", "p1", "tiny:y", AttentionKind::YesNo, 9_400),
    ];
    let q = build(cands, &AttentionConfig::default(), now);
    assert!(q.no_order_set);
    assert_eq!(
        ids(&q),
        ["c/tiny:y", "c/prompt:q", "c/sub:stuck", "c/sub:old", "c/sub:new", "c/draft:d", "c/reminder:r:1"],
        "yes/no and question share a group, so the older of the two comes first"
    );
    assert_eq!(q.items.iter().map(|i| i.rank).collect::<Vec<_>>(), [1, 2, 3, 4, 5, 6, 7]);
}

#[test]
fn a_focus_pin_beats_project_order_which_beats_kind() {
    let now = 10_000_000;
    let cands = vec![
        cand("c1", "p1", "sub:a", AttentionKind::Question, 100),
        cand("c2", "p2", "sub:b", AttentionKind::Reminder, 200),
        cand("c3", "p3", "sub:c", AttentionKind::Stuck, 300),
        cand("c4", "p9", "sub:d", AttentionKind::Question, 400),
    ];
    let cfg = AttentionConfig { project_order: vec!["p3".into(), "p1".into()], focus_project: Some("p2".into()), ..Default::default() };
    let q = build(cands.clone(), &cfg, now);
    assert!(!q.no_order_set);
    // p2 is pinned, then the listed projects in Joe's order, then the unlisted one.
    assert_eq!(ids(&q), ["c2/sub:b", "c3/sub:c", "c1/sub:a", "c4/sub:d"]);
    assert!(q.items[0].focus && !q.items[1].focus);
    assert_eq!(q.items[0].rank_reason, "focus project, reminder, waited 9999s".replace("9999s", &super::age_words(now - 200)));
    assert!(q.items[1].rank_reason.starts_with("project 1, stuck on you, waited "), "{}", q.items[1].rank_reason);
    // An order with only a pin still reads as set; no pin and no order does not.
    assert!(!build(cands.clone(), &AttentionConfig { focus_project: Some("p1".into()), ..Default::default() }, now).no_order_set);
    assert!(build(cands, &AttentionConfig::default(), now).no_order_set);
}

#[test]
fn the_same_topic_of_one_chat_is_one_item_and_the_newer_head_wins() {
    let now = 5_000;
    let mut older = cand("c", "p1", "ticket:sc-57021", AttentionKind::Stuck, 100);
    older.title = "older".into();
    let mut newer = cand("c", "p1", "ticket:sc-57021", AttentionKind::OnlyYou, 900);
    newer.title = "newer".into();
    let q = build(vec![older, newer, cand("d", "p1", "ticket:sc-57021", AttentionKind::Stuck, 100)], &AttentionConfig::default(), now);
    assert_eq!(q.items.len(), 2, "another chat's card of the same ticket is its own item");
    let c = q.items.iter().find(|i| i.chat_id == "c").unwrap();
    assert_eq!((c.title.as_str(), c.kind), ("newer", AttentionKind::OnlyYou));
}

#[test]
fn equal_items_never_swap_between_reads() {
    let now = 5_000;
    let a = vec![cand("c", "p1", "sub:b", AttentionKind::Stuck, 100), cand("c", "p1", "sub:a", AttentionKind::Stuck, 100)];
    let b = vec![a[1].clone(), a[0].clone()];
    assert_eq!(ids(&build(a, &AttentionConfig::default(), now)), ids(&build(b, &AttentionConfig::default(), now)));
}

#[test]
fn the_queue_always_carries_what_it_cannot_see() {
    let q = build(Vec::new(), &AttentionConfig::default(), 1);
    assert!(q.items.is_empty());
    assert_eq!(q.gaps.len(), GAPS.len());
    assert!(q.gaps.iter().any(|g| g.contains("own send_message cards")));
    assert!(q.gaps.iter().any(|g| g.contains("main chat has ended")));
}

#[test]
fn open_prompts_become_question_yes_no_permission_and_secret_items_and_quiet_ones_do_not() {
    let project = |chat: &str| format!("proj-of-{chat}");
    let rec = |id: &str, event: &str, payload: Value| json!({ "id": id, "event": event, "payload": payload, "durable": true });
    let make = |r: Value| sources::prompt_candidate(&r, &project, 77);
    let q = make(rec("q1", "question-requested", json!({ "session_id": "sub-1", "display_session_id": "main", "questions": [{ "question": "Which one?" }] }))).unwrap();
    assert_eq!((q.kind, q.chat_id.as_str(), q.project_id.as_str(), q.title.as_str()), (AttentionKind::Question, "main", "proj-of-main", "Which one?"));
    assert_eq!(q.at_ms, 77, "a prompt with no stamp takes the fallback, never 0");
    let y = make(rec("t1", "question-requested", json!({ "session_id": "main", "tiny": true }))).unwrap();
    assert_eq!((y.kind, y.topic.as_str()), (AttentionKind::YesNo, "tiny:t1"));
    let p = make(rec("p1", "permission-requested", json!({ "session_id": "main", "tool_name": "Bash" }))).unwrap();
    assert_eq!((p.kind, p.title.as_str()), (AttentionKind::Permission, "Permission: Bash"));
    let s = make(rec("s1", "secret-requested", json!({ "session_id": "main", "label": "Console login" }))).unwrap();
    assert_eq!((s.kind, s.title.as_str()), (AttentionKind::Secret, "Secret: Console login"));
    assert!(make(rec("z", "question-requested", json!({ "session_id": "main", "quiet": true }))).is_none(), "a quiet card asks for no attention");
    assert!(make(rec("w", "something-else", json!({ "session_id": "main" }))).is_none());
    assert!(make(rec("n", "question-requested", json!({}))).is_none(), "no chat, no item");
    let stamped = make(rec("d", "question-requested", json!({ "session_id": "main", "asked_at": 5, "questions": [{ "question": "Go?" }] }))).unwrap();
    assert_eq!(stamped.at_ms, 5, "a stamp the card carries wins over the fallback");
}

#[test]
fn a_blocker_before_the_subs_finish_is_past_and_one_after_it_is_not() {
    let fx = fixture();
    let now = fx["now_ms"].as_i64().unwrap();
    let chat = &fx["chats"][0];
    let cards: Vec<CardEntry> = serde_json::from_value(chat["cards"].clone()).unwrap();
    let topics = |at: i64| -> BTreeSet<String> {
        let finished = HashMap::from([("s1".to_string(), at)]);
        sources::sub_card_candidates("main-a", "p1", &cards, &marks_of(chat), &finished, now).into_iter().map(|c| c.topic).collect()
    };
    let blocker_ts = 1_798_016_400_000;
    assert!(topics(blocker_ts - 1).contains("ticket:sc-57021"), "the sub finished before it wrote the card");
    assert!(!topics(blocker_ts).contains("ticket:sc-57021"), "it finished after the card, so it got past it");
}

#[test]
fn two_cards_with_no_sub_id_are_two_topics() {
    let fx = fixture();
    let now = fx["now_ms"].as_i64().unwrap();
    let mut cards: Vec<CardEntry> = serde_json::from_value(fx["chats"][0]["cards"].clone()).unwrap();
    cards.retain(|c| c.id == "do-9");
    let mut second = cards[0].clone();
    second.id = "do-99".into();
    cards[0].sub_id = None;
    second.sub_id = None;
    cards.push(second);
    let topics: BTreeSet<String> = sources::sub_card_candidates("main-a", "p1", &cards, &AnswerState::default(), &HashMap::new(), now).into_iter().map(|c| c.topic).collect();
    assert_eq!(topics.len(), 2, "{topics:?}");
}

/// A newer item wins its topic; at the same time the more urgent kind does, whatever order the sources came in.
#[test]
fn a_tie_on_time_keeps_the_more_urgent_kind_in_either_read_order() {
    let a = cand("c", "p1", "sub:x", AttentionKind::OnlyYou, 100);
    let b = cand("c", "p1", "sub:x", AttentionKind::Stuck, 100);
    for pair in [vec![a.clone(), b.clone()], vec![b, a]] {
        let q = build(pair, &AttentionConfig::default(), 500);
        assert_eq!(q.items.len(), 1);
        assert_eq!(q.items[0].kind, AttentionKind::Stuck);
    }
}

#[test]
fn a_future_stamp_reads_as_waited_zero_not_a_huge_age() {
    let q = build(vec![cand("c", "p1", "sub:x", AttentionKind::Stuck, 9_000)], &AttentionConfig::default(), 1_000);
    assert_eq!(q.items[0].age_ms, 0);
    assert!(q.items[0].rank_reason.ends_with("waited 0s"), "{}", q.items[0].rank_reason);
}

fn state() -> std::sync::Arc<crate::daemon::state::DaemonState> {
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;
    crate::daemon::state::DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

/// `collect` over live registry rows: only a live main chat's subs count, and only a sub that is idle, not finished.
#[test]
fn collect_reads_main_chats_their_idle_subs_and_prompts_and_skips_the_rest() {
    use super::gather::{collect, Snapshot};
    use crate::types::Instance;
    let _data = TempDataDir::new();
    let st = state();
    let now = crate::types::now_epoch_ms();
    let ago = |ms: i64| chrono::DateTime::from_timestamp_millis(now - ms).unwrap().to_rfc3339();
    let mk = |id: &str, f: &dyn Fn(&mut Instance)| -> Instance {
        st.registry.upsert_interactive(id, std::path::Path::new("."), "p1", "2026-12-23T00:00:00Z");
        let mut i = st.registry.get(id).unwrap();
        f(&mut i);
        i
    };
    let idle_sub = |i: &mut Instance| {
        i.name = Some("Idle sub".into());
        i.last_event_at = Some(ago(5 * 60_000));
    };
    let instances = vec![
        mk("m1", &|_| {}),
        mk("s-idle", &|i| {
            idle_sub(i);
            i.subchat_of = Some("m1".into());
        }),
        mk("s-busy", &|i| {
            idle_sub(i);
            i.subchat_of = Some("m1".into());
            i.busy = true;
        }),
        mk("s-done", &|i| {
            idle_sub(i);
            i.subchat_of = Some("m1".into());
            i.subchat_finished = true;
        }),
        mk("m2", &|i| i.ended_at = Some("2026-12-23T01:00:00Z".into())),
        mk("s-orphan", &|i| {
            idle_sub(i);
            i.subchat_of = Some("m2".into());
        }),
    ];
    let rec = |id: &str, text: &str| json!({ "id": id, "event": "question-requested", "payload": { "session_id": "s-idle", "display_session_id": "m1", "questions": [{ "question": text }] }, "durable": true });
    let snap = Snapshot { now_ms: now, cfg: AttentionConfig::default(), instances, projects: Vec::new(), prompts: vec![rec("a", "First?"), rec("b", "Second?")] };
    let got = collect(snap);
    let topics: BTreeSet<&str> = got.iter().map(|c| c.topic.as_str()).collect();
    assert_eq!(topics, BTreeSet::from(["sub:s-idle", "prompt:a", "prompt:b"]), "{topics:?}");
    let stopped = got.iter().find(|c| c.topic == "sub:s-idle").unwrap();
    assert_eq!((stopped.kind, stopped.chat_id.as_str(), stopped.project_id.as_str()), (AttentionKind::Stuck, "m1", "p1"));
    let (a, b) = (got.iter().find(|c| c.topic == "prompt:a").unwrap(), got.iter().find(|c| c.topic == "prompt:b").unwrap());
    assert!(0 < a.at_ms && a.at_ms < b.at_ms, "undated prompts keep their order and are never 0");
    assert_eq!((a.chat_id.as_str(), a.project_id.as_str()), ("m1", "p1"));
}

/// A card carries no creation time, so the read dates it; two reads of an unchanged queue must date it the
/// same, or the Jarvis ask list differs on every poll and redraws (pc-2111).
#[tokio::test]
async fn two_reads_of_an_unchanged_queue_give_every_prompt_the_same_time() {
    let _data = TempDataDir::new();
    let st = state();
    st.registry.upsert_interactive("main-1", std::path::Path::new("."), "proj-1", "2026-12-23T00:00:00Z");
    st.add_prompt("a", "question-requested", json!({ "session_id": "main-1", "seq": 1, "questions": [{ "question": "One?" }] }), true).await;
    st.add_prompt("b", "permission-requested", json!({ "session_id": "main-1", "seq": 2 }), false).await;
    let first = queue_now(&st).await.expect("first read");
    tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    let second = queue_now(&st).await.expect("second read");
    let times = |q: &super::AttentionQueue| {
        let mut t: Vec<_> = q.items.iter().map(|i| (i.id.clone(), i.at_ms)).collect();
        t.sort();
        t
    };
    assert_eq!(times(&first), times(&second));
    let t = times(&first);
    assert_eq!(t.len(), 2);
    assert!(t[0].1 < t[1].1, "the older prompt (a) is dated earlier than the newer one: {t:?}");
    // A closed prompt is forgotten, so an id that comes back is dated afresh rather than from a stale stamp.
    st.remove_prompt("a").await;
    queue_now(&st).await.expect("third read");
    assert!(!st.prompt_first_seen.lock().unwrap().contains_key("a"));
}

#[tokio::test]
async fn the_live_read_returns_open_prompts_in_order() {
    let _data = TempDataDir::new();
    let st = state();
    st.registry.upsert_interactive("main-1", std::path::Path::new("."), "proj-1", "2026-12-23T00:00:00Z");
    st.add_prompt("perm", "permission-requested", json!({ "session_id": "main-1", "seq": 9 }), false).await;
    st.add_prompt("ask", "question-requested", json!({ "session_id": "main-1", "seq": 1, "questions": [{ "question": "Go?" }] }), true).await;
    st.add_prompt("quiet", "question-requested", json!({ "session_id": "main-1", "seq": 2, "quiet": true }), true).await;
    let q = queue_now(&st).await.expect("the read gathers");
    assert_eq!(ids(&q), ["main-1/prompt:ask", "main-1/prompt:perm"], "the quiet card is not in the queue, the older card comes first");
    assert_eq!(q.items.iter().map(|i| i.kind).collect::<Vec<_>>(), [AttentionKind::Question, AttentionKind::Permission]);
    assert!(q.items.iter().all(|i| i.project_id == "proj-1" && i.at_ms > 0));
    assert!(q.no_order_set);
}
