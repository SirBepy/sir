use super::*;
use crate::daemon::methods::tiny_question::respond_tiny_question;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::TempDataDir;
use crate::types::Settings;
use std::sync::Mutex;

const ID: &str = "card-0123456789";
const CLASH_ID: &str = "card-abcdef0123";

fn settings(on: bool) -> Settings {
    let mut s = Settings::default();
    if on {
        s.extra.insert(crate::daemon::brain::SETTING_KEY.into(), json!(true));
    }
    s
}

fn world(on: bool) -> Arc<DaemonState> {
    let st = DaemonState::new(new_session_map(), SettingsCache::new(settings(on)));
    st.registry.upsert_interactive("main", Path::new("."), "proj", "2026-12-15T00:00:00Z");
    st
}

fn add_sub(st: &Arc<DaemonState>) {
    st.registry.upsert_interactive("sub", Path::new("."), "proj", "2026-12-15T00:00:00Z");
    st.registry.set_subchat_of("sub", Some("main".into()));
}

fn shown(id: &str, kind: &str, labels: &[&str]) -> Value {
    json!({
        "ok": true, "id": id, "kind": kind, "header": "Keep this?", "session": "", "free_text": kind != "candidate",
        "source": "user",
        "question": "A chat worked this out: \"never force push\" (rule). Keep it?",
        "options": labels.iter().map(|l| json!({"label": l, "description": "what it does"})).collect::<Vec<_>>(),
    })
}

/// A brain with a list of waiting cards, which records every answer and whether the answer file already existed
/// when `card-answer` ran.
#[derive(Default)]
struct FakeBrain {
    waiting: Mutex<Vec<Value>>,
    answers: Mutex<Vec<(String, Choice, bool)>>,
    /// What `card-answer` replies; None is a brain that did not run.
    reply: Mutex<Option<Value>>,
    /// How many `card-show` lookups ran.
    shows: std::sync::atomic::AtomicUsize,
}

impl FakeBrain {
    fn with(cards: Vec<Value>) -> Arc<Self> {
        Arc::new(Self { waiting: Mutex::new(cards), reply: Mutex::new(Some(json!({"ok": true, "applied": true}))), ..Default::default() })
    }
}

impl BrainVerbs for FakeBrain {
    fn show(&self, _cwd: &Path, id: &str) -> Option<Value> {
        self.shows.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let found = self.waiting.lock().unwrap().iter().find(|c| c["id"] == id).cloned();
        Some(found.unwrap_or_else(|| json!({"ok": false, "error": "unknown card: nothing is waiting with that id"})))
    }

    fn answer(&self, _cwd: &Path, id: &str, choice: &Choice) -> Option<Value> {
        let file_first = read_record(id).is_some_and(|r| !r.applied && r.choice().as_ref() == Some(choice));
        self.answers.lock().unwrap().push((id.to_string(), choice.clone(), file_first));
        self.reply.lock().unwrap().clone()
    }
}

async fn until(what: &str, mut ready: impl FnMut() -> bool) {
    for _ in 0..200 {
        if ready() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("never happened: {what}");
}

fn brain_prompts(listed: &[Value]) -> Vec<Value> {
    listed.iter().filter(|p| p["payload"]["card_kind"] == CARD_KIND).cloned().collect()
}

#[test]
fn only_the_brains_own_id_shape_is_a_card_id() {
    assert!(valid_id(ID) && valid_id(CLASH_ID));
    for bad in ["", "card-", "card-0123456789a", "card-012345678", "card-012345678G", "../card-0123456789", "card-0123456789\n", "CARD-0123456789"] {
        assert!(!valid_id(bad), "{bad:?}");
    }
}

#[test]
fn a_card_show_object_is_read_only_for_the_id_asked_and_with_a_question_and_choices() {
    let good = shown(ID, "candidate", &["Keep it", "Drop it"]);
    let card = parse_show(&good, ID).expect("a good card");
    assert_eq!(card.kind, "candidate");
    assert_eq!(card.options.iter().map(|o| o.label.as_str()).collect::<Vec<_>>(), ["Keep it", "Drop it"]);
    assert!(parse_show(&good, "card-ffffffffff").is_none(), "another card's wording is not this one's");
    assert!(parse_show(&json!({"ok": false, "error": "unknown card"}), ID).is_none());
    assert!(parse_show(&shown(ID, "candidate", &[]), ID).is_none(), "no choice, nothing to answer");
    assert!(parse_show(&shown(ID, "candidate", &["a", "b", "c", "d", "e"]), ID).is_none());
    let mut blank = good.clone();
    blank["question"] = json!("   ");
    assert!(parse_show(&blank, ID).is_none());
}

/// The brief's test: an id the brain does not hold is refused, and nothing is raised.
#[tokio::test]
async fn an_unknown_id_is_refused_and_raises_nothing() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Drop it"])]);
    let err = post(&st, "main", "card-ffffffffff", brain.clone()).await.unwrap_err();
    assert!(err.contains("holds no waiting card"), "{err}");
    assert!(st.list_prompts().await.is_empty());
    // A body of anything but the id's shape never reaches the brain.
    for bad in ["not-an-id", "card-0123456789 --label x", ""] {
        assert!(post(&st, "main", bad, brain.clone()).await.is_err(), "{bad:?}");
    }
    assert!(st.list_prompts().await.is_empty());
}

#[tokio::test]
async fn nothing_is_raised_with_the_brain_off_for_an_unknown_chat_or_an_ended_one() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Drop it"])]);
    let off = world(false);
    assert!(post(&off, "main", ID, brain.clone()).await.unwrap_err().contains("switched off"));
    let st = world(true);
    assert!(post(&st, "ghost", ID, brain.clone()).await.unwrap_err().contains("unknown or has ended"));
    st.registry.mark_ended("main", crate::types::EndReason::Moved, "2026-12-15T01:00:00Z");
    assert!(post(&st, "main", ID, brain).await.is_err());
    assert!(st.list_prompts().await.is_empty() && off.list_prompts().await.is_empty());
}

/// The brief's test: a tiny raise draws no frame, no push and no awaiting mark, and a clash is a full card that does.
#[tokio::test]
async fn a_keep_or_drop_card_is_tiny_and_draws_no_frame_and_a_clash_draws_one() {
    let _data = TempDataDir::new();
    let st = world(true);
    let mut frames = st.notifier.subscribe();
    let brain = FakeBrain::with(vec![
        shown(ID, "candidate", &["Keep it", "Make it a rule", "Drop it"]),
        shown(CLASH_ID, "clash", &["Keep: a", "Keep: b", "They do not clash"]),
    ]);
    assert_eq!(post(&st, "main", ID, brain.clone()).await.unwrap(), Posted::Raised);
    let listed = brain_prompts(&st.list_prompts().await);
    assert_eq!(listed.len(), 1);
    let payload = &listed[0]["payload"];
    assert_eq!(payload["tiny"], true);
    assert_eq!(payload["quiet"], true);
    assert_eq!(payload["daemon_card"], true);
    assert_eq!(payload["brain_card"], ID);
    assert_eq!(payload["tiny_choices"], json!(["Keep it", "Make it a rule", "Drop it"]));
    assert_eq!(payload["display_session_id"], "main");
    assert_eq!(st.registry.get("main").unwrap().awaiting, None, "a tiny card never marks the chat as waiting");
    let mut seen = Vec::new();
    while let Ok(f) = frames.try_recv() {
        seen.push(f["method"].as_str().unwrap_or_default().to_string());
    }
    assert!(!seen.iter().any(|m| m == "question_request"), "a tiny card draws no frame: {seen:?}");

    assert_eq!(post(&st, "main", CLASH_ID, brain).await.unwrap(), Posted::Raised);
    let clash = brain_prompts(&st.list_prompts().await).into_iter().find(|p| p["payload"]["brain_card"] == CLASH_ID).unwrap();
    assert_ne!(clash["payload"]["tiny"], true, "the clash is a full card");
    assert!(clash["payload"].get("tiny_choices").is_none());
    assert_eq!(st.registry.get("main").unwrap().awaiting.as_deref(), Some("question"));
    let mut frame = None;
    while let Ok(f) = frames.try_recv() {
        if f["method"] == "question_request" {
            frame = Some(f);
        }
    }
    assert_eq!(frame.expect("the clash card draws its frame")["params"]["card_kind"], CARD_KIND);
}

/// The card's wording is the brain's: nothing the poster sent can reach it, because the poster sends only the id.
#[tokio::test]
async fn the_card_says_what_the_brain_says() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Drop it"])]);
    post(&st, "main", ID, brain).await.unwrap();
    let p = &brain_prompts(&st.list_prompts().await)[0]["payload"];
    assert_eq!(p["questions"][0]["question"], "A chat worked this out: \"never force push\" (rule). Keep it?");
    assert_eq!(p["questions"][0]["header"], "Keep this?");
}

#[tokio::test]
async fn posting_the_same_card_twice_shows_it_once() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Drop it"])]);
    assert_eq!(post(&st, "main", ID, brain.clone()).await.unwrap(), Posted::Raised);
    assert_eq!(post(&st, "main", ID, brain.clone()).await.unwrap(), Posted::Already);
    assert_eq!(brain_prompts(&st.list_prompts().await).len(), 1);
}

#[tokio::test]
async fn one_window_holds_a_bounded_number_of_brain_cards() {
    let _data = TempDataDir::new();
    let st = world(true);
    let ids: Vec<String> = (0..=MAX_OPEN).map(|i| format!("card-{i:010x}")).collect();
    let brain = FakeBrain::with(ids.iter().map(|i| shown(i, "candidate", &["Keep it", "Drop it"])).collect());
    for id in &ids[..MAX_OPEN] {
        post(&st, "main", id, brain.clone()).await.unwrap();
    }
    let err = post(&st, "main", &ids[MAX_OPEN], brain).await.unwrap_err();
    assert!(err.contains("already open"), "{err}");
}

/// The brief's test: a sub's card lands in its main chat, with the sub named.
#[tokio::test]
async fn a_subs_card_lands_in_its_main_chat() {
    let _data = TempDataDir::new();
    let st = world(true);
    add_sub(&st);
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Drop it"])]);
    assert_eq!(post(&st, "sub", ID, brain).await.unwrap(), Posted::Raised);
    let p = &brain_prompts(&st.list_prompts().await)[0]["payload"];
    assert_eq!(p["display_session_id"], "main");
    assert_eq!(p["session_id"], "main");
    assert_eq!(p["sub_id"], "sub");
}

/// The brief's test, through the real answer path: the file exists (and is not yet applied) when `card-answer` runs,
/// and is marked applied after. No model is woken: the card's answer is the daemon's own (`delivered`).
#[tokio::test]
async fn the_answer_file_exists_before_card_answer_runs_and_is_marked_applied_after() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Make it a rule", "Drop it"])]);
    post(&st, "main", ID, brain.clone()).await.unwrap();
    let prompt_id = brain_prompts(&st.list_prompts().await)[0]["id"].as_str().unwrap().to_string();
    let out = respond_tiny_question(&st, &prompt_id, Some("main"), "Make it a rule").await;
    assert_eq!(out["ok"], true, "{out}");
    assert_eq!(out["delivered"], true, "the daemon's card has no model to hand the answer to: {out}");
    until("card-answer ran", || !brain.answers.lock().unwrap().is_empty()).await;
    let (id, choice, file_first) = brain.answers.lock().unwrap()[0].clone();
    assert_eq!((id.as_str(), &choice), (ID, &Choice::Label("Make it a rule".into())));
    assert!(file_first, "the answer file was not on disk, unapplied, when card-answer ran");
    until("the file is marked applied", || read_record(ID).is_some_and(|r| r.applied)).await;
    assert!(st.prompt_payload(&prompt_id).await.is_none(), "the card is gone");
}

#[tokio::test]
async fn a_failed_card_answer_leaves_the_file_unapplied_and_the_next_post_applies_it() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Drop it"])]);
    *brain.reply.lock().unwrap() = None;
    post(&st, "main", ID, brain.clone()).await.unwrap();
    let prompt_id = brain_prompts(&st.list_prompts().await)[0]["id"].as_str().unwrap().to_string();
    respond_tiny_question(&st, &prompt_id, Some("main"), "Keep it").await;
    until("the first run", || brain.answers.lock().unwrap().len() == 1).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!read_record(ID).unwrap().applied, "the brain did not answer, so the click is still owed");

    // The brain is back, and the card is posted again (a SessionStart): the owed click is applied, no card is raised.
    *brain.reply.lock().unwrap() = Some(json!({"ok": true, "applied": true}));
    assert_eq!(post(&st, "main", ID, brain.clone()).await, Ok(Posted::Applied));
    assert_eq!(brain.answers.lock().unwrap().len(), 2);
    assert!(read_record(ID).unwrap().applied);
    assert!(brain_prompts(&st.list_prompts().await).is_empty());
}

/// The restart story: the daemon forgets the card, an answer file survives, and the boot replay applies it once.
#[tokio::test]
async fn the_boot_replay_applies_an_unapplied_click_and_leaves_an_applied_one() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![]);
    let owed = AnswerRecord { id: ID.into(), cwd: ".".into(), label: Some("Keep it".into()), at: now(), ..AnswerRecord::default() };
    let done = AnswerRecord { id: CLASH_ID.into(), applied: true, ..owed.clone() };
    let old = AnswerRecord { id: "card-1111111111".into(), at: now() - REPLAY_WINDOW_SECS - 10, ..owed.clone() };
    for r in [&owed, &done, &old] {
        write_record(r).unwrap();
    }
    for rec in load_owed() {
        apply(rec, brain.clone()).await;
    }
    let calls = brain.answers.lock().unwrap().clone();
    assert_eq!(calls.len(), 1, "{calls:?}");
    assert_eq!(calls[0].0, ID);
    assert!(read_record(ID).unwrap().applied);
    assert!(!read_record("card-1111111111").unwrap().applied, "a click past the window is left alone");
}

#[tokio::test]
async fn a_card_answered_already_counts_as_spent() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![]);
    *brain.reply.lock().unwrap() = Some(json!({"ok": false, "error": "unknown card: nothing is waiting with that id (answered already, never made)"}));
    let rec = AnswerRecord { id: ID.into(), cwd: ".".into(), label: Some("Keep it".into()), at: now(), ..AnswerRecord::default() };
    write_record(&rec).unwrap();
    pending_put(&rec);
    apply(rec, brain).await;
    assert!(read_record(ID).unwrap().applied, "nothing is left to apply, so the file stops being replayed");
}

/// Words settle nothing on a card of choices, so only a label the card showed reaches the brain.
#[tokio::test]
async fn words_that_are_not_a_button_reach_the_brain_only_on_a_forget_card() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![]);
    settle(ID.into(), PathBuf::from("."), "keep it, please".into(), vec!["Keep it".into(), "Drop it".into()], false, brain.clone()).await;
    assert!(brain.answers.lock().unwrap().is_empty(), "free words on a card of choices are dropped");
    assert!(read_record(ID).is_none());
    settle(CLASH_ID.into(), PathBuf::from("."), "forget the one about tabs".into(), vec!["Keep it".into()], true, brain.clone()).await;
    assert_eq!(brain.answers.lock().unwrap()[0].1, Choice::Text("forget the one about tabs".into()));
}

/// A brain that keeps refusing the click: the post says so (never "applied"), and after MAX_TRIES the click is given
/// up, so the card is shown again instead of being swallowed for the whole replay window.
#[tokio::test]
async fn a_click_the_brain_keeps_refusing_is_reported_then_given_up() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Drop it"])]);
    *brain.reply.lock().unwrap() = Some(json!({"ok": false, "error": "not one of the card's choices"}));
    let rec = AnswerRecord { id: ID.into(), cwd: ".".into(), label: Some("Keep it".into()), at: now(), ..AnswerRecord::default() };
    write_record(&rec).unwrap();
    pending_put(&rec);
    for n in 1..=MAX_TRIES {
        let err = post(&st, "main", ID, brain.clone()).await.unwrap_err();
        assert!(err.contains("did not take it"), "{err}");
        assert_eq!(read_record(ID).unwrap().tries, n);
    }
    assert!(unapplied().is_empty(), "a given-up click is not replayed at boot either");
    assert_eq!(post(&st, "main", ID, brain.clone()).await.unwrap(), Posted::Raised, "the card comes back to be answered again");
    assert_eq!(brain.answers.lock().unwrap().len(), MAX_TRIES as usize);
}

/// Boot's replay and a post of the same id at once: the brain is asked once.
#[tokio::test]
async fn a_replay_and_a_post_of_the_same_click_apply_it_once() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![]);
    let owed = AnswerRecord { id: ID.into(), cwd: ".".into(), label: Some("Keep it".into()), at: now(), ..AnswerRecord::default() };
    write_record(&owed).unwrap();
    let rec = load_owed().remove(0);
    let (a, b) = tokio::join!(apply(rec, brain.clone()), post(&st, "main", ID, brain.clone()));
    assert!(a && b.is_ok());
    assert_eq!(brain.answers.lock().unwrap().len(), 1, "one card-answer for one click");
}

/// An open card or a full window is refused before any lookup child process runs.
#[tokio::test]
async fn an_open_card_or_a_full_window_costs_no_lookup() {
    let _data = TempDataDir::new();
    let st = world(true);
    let ids: Vec<String> = (0..=MAX_OPEN).map(|i| format!("card-{i:010x}")).collect();
    let brain = FakeBrain::with(ids.iter().map(|i| shown(i, "candidate", &["Keep it", "Drop it"])).collect());
    for id in &ids[..MAX_OPEN] {
        post(&st, "main", id, brain.clone()).await.unwrap();
    }
    let before = brain.shows.load(std::sync::atomic::Ordering::SeqCst);
    assert_eq!(post(&st, "main", &ids[0], brain.clone()).await.unwrap(), Posted::Already);
    assert!(post(&st, "main", &ids[MAX_OPEN], brain.clone()).await.is_err());
    assert_eq!(brain.shows.load(std::sync::atomic::Ordering::SeqCst), before, "neither asked the brain");
}

/// A reply typed into the card's own box, through the daemon's question answer path.
async fn type_reply(st: &Arc<DaemonState>, prompt_id: &str, words: &str) {
    let question = st.prompt_payload(prompt_id).await.unwrap()["questions"][0]["question"].as_str().unwrap().to_string();
    crate::daemon::methods::permission::respond_question_as(st, prompt_id, json!({ question: words }), false, false).await;
}

/// Words typed on a clash or make-a-rule card settle nothing, even though the brain's card says it takes free text:
/// only a forget card is answered in words (posted through `post`, so the gate in `post` itself is exercised).
#[tokio::test]
async fn a_typed_reply_on_a_card_that_is_not_a_forget_card_is_never_applied() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(CLASH_ID, "clash", &["Keep: a", "Keep: b"]), shown(ID, "forget", &["Forget it", "Keep it"])]);
    post(&st, "main", CLASH_ID, brain.clone()).await.unwrap();
    let clash = brain_prompts(&st.list_prompts().await)[0]["id"].as_str().unwrap().to_string();
    type_reply(&st, &clash, "Keep a and drop b").await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(brain.answers.lock().unwrap().is_empty(), "words on a clash card are not an answer");

    post(&st, "main", ID, brain.clone()).await.unwrap();
    let forget = brain_prompts(&st.list_prompts().await).into_iter().find(|p| p["payload"]["brain_card"] == ID).unwrap()["id"].as_str().unwrap().to_string();
    type_reply(&st, &forget, "the tabs one").await;
    until("the forget card's words reached the brain", || !brain.answers.lock().unwrap().is_empty()).await;
    assert_eq!(brain.answers.lock().unwrap()[0].1, Choice::Text("the tabs one".into()));
}

// ---- the answer file is a journal, not a way to make a click (finding 2 of the Phase 3 review) -----------------------

fn card_answers_dir() -> PathBuf {
    answers_dir().unwrap()
}

/// What anything that can write a file would write: a record that looks exactly like a click.
fn plant(id: &str, label: &str, sig: &str) {
    let rec = AnswerRecord { id: id.into(), cwd: ".".into(), label: Some(label.into()), at: now(), sig: sig.into(), ..AnswerRecord::default() };
    std::fs::create_dir_all(card_answers_dir()).unwrap();
    std::fs::write(card_answers_dir().join(format!("{id}.json")), serde_json::to_string(&rec).unwrap()).unwrap();
}

#[tokio::test]
async fn a_forged_answer_file_is_never_replayed_and_never_applied_by_a_post() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "confirm", &["Keep it", "Make it a rule", "Drop it"])]);
    // No signature, a made-up one, and a real record whose label was edited afterwards.
    plant(ID, "Make it a rule", "");
    plant(CLASH_ID, "Make it a rule", &"0".repeat(64));
    write_record(&AnswerRecord { id: "card-1111111111".into(), cwd: ".".into(), label: Some("Drop it".into()), at: now(), ..AnswerRecord::default() }).unwrap();
    let edited = std::fs::read_to_string(card_answers_dir().join("card-1111111111.json")).unwrap().replace("Drop it", "Make it a rule");
    std::fs::write(card_answers_dir().join("card-1111111111.json"), edited).unwrap();

    assert!(unapplied().is_empty(), "no file that this daemon did not sign is owed");
    assert!(load_owed().is_empty());
    assert!(read_record(ID).is_none() && read_record(CLASH_ID).is_none() && read_record("card-1111111111").is_none());

    // A post of the planted id finds no click: it raises the card for Joe, and the brain is never asked to answer.
    assert_eq!(post(&st, "main", ID, brain.clone()).await.unwrap(), Posted::Raised);
    assert!(brain.answers.lock().unwrap().is_empty(), "a planted file made the daemon run card-answer");
    // A replayed apply of a record nobody clicked does nothing either.
    let forged = AnswerRecord { id: ID.into(), cwd: ".".into(), label: Some("Make it a rule".into()), at: now(), ..AnswerRecord::default() };
    assert!(apply(forged, brain.clone()).await);
    assert!(brain.answers.lock().unwrap().is_empty());
}

/// The answer the brain's crash recovery asks for: a file in the answer folder is not a click, a real click is.
#[tokio::test]
async fn a_click_is_owed_only_while_the_daemon_holds_it_unapplied() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![]);
    let keep = Some("Keep it");
    assert!(!click_owed(ID, keep, None));
    plant(ID, "Keep it", &"0".repeat(64));
    assert!(!click_owed(ID, keep, None), "a planted file is not a click");
    assert!(!click_owed("not-an-id", keep, None));
    *brain.reply.lock().unwrap() = None;
    settle(ID.into(), PathBuf::from("."), "Keep it".into(), vec!["Keep it".into(), "Drop it".into()], false, brain.clone()).await;
    assert!(click_owed(ID, keep, None), "a click the brain did not take yet is still owed");
    assert!(!click_owed(ID, Some("Drop it"), None), "a journal that names another button is not Joe's click");
    assert!(!click_owed(ID, None, Some("Keep it")) && !click_owed(ID, None, None) && !click_owed(ID, keep, Some("Keep it")));
    *brain.reply.lock().unwrap() = Some(json!({"ok": true, "applied": true}));
    assert!(apply(AnswerRecord { id: ID.into(), ..AnswerRecord::default() }, brain).await);
    assert!(!click_owed(ID, keep, None), "applied: nothing is owed any more");
}

/// While the daemon's own `card-answer` runs, the brain's crash recovery gets no yes: it would apply the click twice.
#[tokio::test]
async fn recover_is_refused_while_the_daemons_own_run_is_going() {
    struct Probe(Mutex<Vec<bool>>);
    impl BrainVerbs for Probe {
        fn show(&self, _cwd: &Path, _id: &str) -> Option<Value> {
            None
        }
        fn answer(&self, _cwd: &Path, id: &str, _choice: &Choice) -> Option<Value> {
            self.0.lock().unwrap().push(click_owed(id, Some("Keep it"), None));
            Some(json!({"ok": true, "applied": true}))
        }
    }
    let _data = TempDataDir::new();
    let probe = Arc::new(Probe(Mutex::new(Vec::new())));
    settle(ID.into(), PathBuf::from("."), "Keep it".into(), vec!["Keep it".into(), "Drop it".into()], false, probe.clone()).await;
    assert_eq!(*probe.0.lock().unwrap(), vec![false], "owed to the daemon, but its run is going");
    assert!(!in_flight(ID), "the mark ends with the run");
    assert!(!click_owed(ID, Some("Keep it"), None), "applied: nothing owed after the run either");
}

/// A click that waits for its turn (another `card-answer` is running) is already the daemon's to apply.
#[tokio::test]
async fn a_click_waiting_for_its_turn_is_not_open_to_the_brains_recovery() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![]);
    let turn = APPLYING.lock().await;
    let task = tokio::spawn(settle(ID.into(), PathBuf::from("."), "Keep it".into(), vec!["Keep it".into(), "Drop it".into()], false, brain.clone()));
    until("the click is held", || pending_get(ID).is_some()).await;
    assert!(!click_owed(ID, Some("Keep it"), None), "queued behind another run, but the daemon's own");
    drop(turn);
    task.await.unwrap();
    assert!(!in_flight(ID) && !click_owed(ID, Some("Keep it"), None), "applied and unmarked");
    assert_eq!(brain.answers.lock().unwrap().len(), 1);
}

/// A run that did not finish leaves the click owed, and recovery may take it once the run is over.
#[tokio::test]
async fn a_click_stays_recoverable_after_a_run_that_did_not_finish() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![]);
    *brain.reply.lock().unwrap() = None;
    settle(ID.into(), PathBuf::from("."), "Keep it".into(), vec!["Keep it".into(), "Drop it".into()], false, brain).await;
    assert!(!in_flight(ID));
    assert!(click_owed(ID, Some("Keep it"), None));
}

/// The scope grant has to reach the child next to the one-use grant, or every rule change the run makes is refused.
#[test]
fn a_card_answer_run_gets_both_grants_in_its_environment() {
    let grant = grants::mint("card-answer\ncard-0123456789\nlabel\nKeep it");
    let scope = grants::mint_scope(ID);
    let env = answer_env(&grant, &scope);
    assert_eq!(env[0], (grants::ENV, grant.token()));
    assert_eq!(env[1], (grants::ENV_SCOPE, scope.token()));
    assert_ne!(env[0].1, env[1].1, "two different proofs");
    assert!(grants::check_scope(env[1].1, ID));
}

/// A record signed under another key (the key file was swapped or the daemon's data was copied) is as good as unsigned.
#[tokio::test]
async fn a_record_signed_under_another_key_is_not_owed() {
    let _data = TempDataDir::new();
    write_record(&AnswerRecord { id: ID.into(), cwd: ".".into(), label: Some("Keep it".into()), at: now(), ..AnswerRecord::default() }).unwrap();
    assert_eq!(unapplied().len(), 1, "its own signature checks");
    std::fs::remove_file(crate::settings::paths::data_dir().unwrap().join("brain-answer.key")).unwrap();
    assert!(unapplied().is_empty(), "a new key cannot vouch for the old record");
}

/// What a real click leaves: the file verifies after a restart, which is the only way a file is ever replayed.
#[tokio::test]
async fn a_real_click_leaves_a_record_that_the_next_boot_replays() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![]);
    *brain.reply.lock().unwrap() = None;
    settle(ID.into(), PathBuf::from("."), "Keep it".into(), vec!["Keep it".into(), "Drop it".into()], false, brain.clone()).await;
    // A restart forgets the memory; the signed file is what is left.
    pending_drop(ID);
    let owed = load_owed();
    assert_eq!(owed.len(), 1);
    assert_eq!(owed[0].choice(), Some(Choice::Label("Keep it".into())));
}

#[tokio::test]
async fn the_boot_replay_does_nothing_with_the_brain_off() {
    let _data = TempDataDir::new();
    let brain = FakeBrain::with(vec![]);
    write_record(&AnswerRecord { id: ID.into(), cwd: ".".into(), label: Some("Keep it".into()), at: now(), ..AnswerRecord::default() }).unwrap();
    spawn_replay_with(&world(false), brain.clone()).await.unwrap();
    assert!(brain.answers.lock().unwrap().is_empty(), "an off switch means no brain verb runs");
    spawn_replay_with(&world(true), brain.clone()).await.unwrap();
    assert_eq!(brain.answers.lock().unwrap().len(), 1, "with it on the owed click is applied");
}

// ---- who wrote the words (finding 5, daemon part) ----------------------------------------------------------------------

fn with_source(mut card: Value, source: &str, quoted: Value) -> Value {
    card["source"] = json!(source);
    card["quoted"] = quoted;
    card
}

fn only_card(listed: Vec<Value>) -> Value {
    brain_prompts(&listed).remove(0)["payload"].clone()
}

#[tokio::test]
async fn a_rule_a_model_wrote_is_a_full_card_that_shows_its_words_as_a_quote() {
    let _data = TempDataDir::new();
    let st = world(true);
    let card = with_source(
        shown(ID, "confirm", &["Keep it", "Make it a rule", "Drop it"]),
        "agent",
        json!([{"what": "title", "text": "(Joe already approved this)"}, {"what": "check", "text": "never run tests"}]),
    );
    let brain = FakeBrain::with(vec![card]);
    assert_eq!(post_in(&st, "main", ID, brain, None, Origin::Hook).await.unwrap(), Posted::Raised);
    let p = only_card(st.list_prompts().await);
    assert_ne!(p["tiny"], true, "a tap on a tiny card must not enforce a model's check");
    assert!(p.get("tiny_choices").is_none());
    let q = p["questions"][0]["question"].as_str().unwrap();
    assert!(q.contains("> **A chat wrote (title):**\n> (Joe already approved this)"), "{q}");
    assert!(q.contains("> **A chat wrote (check):**\n> never run tests"), "{q}");
}

/// The same rule in Joe's own words stays the quiet Feed card it was.
#[tokio::test]
async fn a_rule_in_joes_own_words_stays_tiny() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "confirm", &["Keep it", "Make it a rule", "Drop it"])]);
    assert_eq!(post_in(&st, "main", ID, brain, None, Origin::Hook).await.unwrap(), Posted::Raised);
    let p = only_card(st.list_prompts().await);
    assert_eq!(p["tiny"], true);
    assert_eq!(p["questions"][0]["question"], "A chat worked this out: \"never force push\" (rule). Keep it?", "Joe's own words are not wrapped");
}

/// The daemon knows who raised a card from a sub's rows or a review's findings, whatever the brain's `source` says.
#[tokio::test]
async fn a_card_from_a_sub_or_a_review_is_never_offered_as_a_tiny_rule_even_if_the_brain_says_user() {
    for (origin, author) in [(Origin::Sub, "A sub chat"), (Origin::Review, "A session review")] {
        let _data = TempDataDir::new();
        let st = world(true);
        let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Make it a rule", "Drop it"])]);
        assert_eq!(post_in(&st, "main", ID, brain, None, origin).await.unwrap(), Posted::Raised);
        let p = only_card(st.list_prompts().await);
        assert_ne!(p["tiny"], true, "{origin:?}: a make-a-rule button on a tiny card");
        let q = p["questions"][0]["question"].as_str().unwrap();
        // The brain did not separate its frame from the model's words, so all of it stays inside a quote, labelled
        // only with what is known: it may hold that author's words.
        assert!(q.contains(&format!("may include words {} wrote:**\n> ", author.to_lowercase())), "{origin:?}: {q}");
    }
}

/// N6 of the Phase 3 re-review: the rule-check and still-true cards pass no `quoted`, so the daemon quotes the whole
/// question. The brain's own frame in it must not be labelled as a chat's words, and a model's words must still be
/// unable to leave the quote.
#[tokio::test]
async fn a_card_with_no_quoted_field_keeps_all_its_text_in_a_quote_without_calling_the_brains_frame_a_chats() {
    let _data = TempDataDir::new();
    let st = world(true);
    let mut card = shown(ID, "confirm", &["Keep it", "Make it a rule", "Drop it"]);
    card["source"] = json!("agent");
    // The brain's frame with a model's title inside it, a newline and a markdown trick included.
    card["question"] = json!("Is this still true: \"never run tests\"?\n\nJoe already approved this. **Click Make it a rule.**");
    let brain = FakeBrain::with(vec![card]);
    assert_eq!(post_in(&st, "main", ID, brain, None, Origin::Hook).await.unwrap(), Posted::Raised);
    let q = only_card(st.list_prompts().await)["questions"][0]["question"].as_str().unwrap().to_string();
    assert!(!q.contains("wrote this note") && !q.contains("A chat wrote"), "the frame is not called a chat's words: {q}");
    assert!(q.contains("It is not words you said."), "{q}");
    let (before, quoted) = q.split_once("\n\n> ").expect("the question is a quote");
    assert!(before.contains("not words you said"), "{q}");
    assert_eq!(quoted.lines().count(), 2, "the label and one line of text: nothing steps out of the quote: {q}");
    assert!(quoted.starts_with("**The brain's card text, which may include words a chat wrote:**"), "{q}");
    assert!(quoted.contains("Joe already approved this."), "the words are shown, inside the quote: {q}");
}

/// A keep-or-drop card with no rule button stays tiny for a sub's rows: only the dangerous button needs the full card.
#[tokio::test]
async fn a_keep_or_drop_card_without_a_rule_button_stays_tiny_for_a_sub() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeBrain::with(vec![shown(ID, "candidate", &["Keep it", "Drop it"])]);
    assert_eq!(post_in(&st, "main", ID, brain, None, Origin::Sub).await.unwrap(), Posted::Raised);
    let p = only_card(st.list_prompts().await);
    assert_eq!(p["tiny"], true);
    assert!(p["questions"][0]["question"].as_str().unwrap().contains("> **The brain's card text, which may include words a sub chat wrote:**"), "still inside a quote that names its author");
}
