use super::classify::{is_transient, transient_from_result_line};
use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::types::Settings;

/// The error Joe's release gate sub showed on 2026-12-16 and sat on for hours.
const ENOTFOUND: &str = "API Error: Can't reach the API server \u{2014} check your internet or DNS (ENOTFOUND)";

#[test]
fn the_classifier_retries_transport_and_server_blips() {
    for text in [
        ENOTFOUND,
        "API Error: Can't reach the API server - check your internet or DNS (ENOTFOUND)",
        "API Error: Can\u{2019}t reach the API server (ENOTFOUND)",
        "API Error: Connection error. (ECONNRESET)",
        "API Error: read ETIMEDOUT",
        "API Error: connect ECONNREFUSED 127.0.0.1:443",
        "API Error: getaddrinfo EAI_AGAIN api.anthropic.com",
        "API Error: 529 {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\",\"message\":\"Overloaded\"}}",
        "API Error: 503 Service Unavailable",
        "API Error: 502 Bad Gateway",
        "API Error: 500 {\"type\":\"error\",\"error\":{\"type\":\"api_error\",\"message\":\"Internal server error\"}}",
        "API Error: Request timed out.",
        "API Error: 408 Request Timeout",
        "API Error (503) upstream connect error",
        "API Error: status code 504",
        "API Error: fetch failed",
        "Overloaded",
    ] {
        assert!(is_transient(text), "should retry: {text}");
    }
}

#[test]
fn the_classifier_leaves_everything_a_retry_cannot_fix() {
    for text in [
        "API Error: 401 {\"type\":\"error\",\"error\":{\"type\":\"authentication_error\",\"message\":\"invalid x-api-key\"}}",
        "Invalid API key \u{b7} Please run /login",
        "OAuth token has expired. Please run /login",
        "Credit balance is too low",
        "API Error: 400 {\"error\":{\"type\":\"invalid_request_error\",\"message\":\"messages: text content blocks must be non-empty\"}}",
        "API Error: 400 Prompt is too long",
        "API Error: 403 permission_error: your account does not have access",
        "API Error: 404 not_found_error: model: claude-x",
        "API Error: 429 {\"error\":{\"type\":\"rate_limit_error\",\"message\":\"Number of request tokens has exceeded your per-minute rate limit\"}}",
        "You've hit your limit \u{b7} resets 5pm",
        "Claude AI usage limit reached|1760000000",
        "API Error: Claude Code is unable to respond to this request, which appears to violate our Usage Policy; the model refused",
        "API Error: 500 authentication failed upstream",
        "API Error: 413 Request too large",
        "API Error (400) request timeout field is invalid",
        "Done. All 12 tests passed.",
        "",
    ] {
        assert!(!is_transient(text), "must not retry: {text}");
    }
}

fn result_line(is_error: bool, text: &str) -> Vec<u8> {
    serde_json::json!({"type": "result", "subtype": "success", "is_error": is_error, "result": text, "session_id": "s"})
        .to_string()
        .into_bytes()
}

#[test]
fn only_an_errored_result_line_with_a_transient_text_is_picked_out() {
    let got = transient_from_result_line(&result_line(true, ENOTFOUND));
    assert!(got.is_some_and(|t| t.contains("ENOTFOUND")));
    assert_eq!(transient_from_result_line(&result_line(false, ENOTFOUND)), None, "a clean turn that quotes the error");
    assert_eq!(transient_from_result_line(&result_line(true, "API Error: 401 authentication_error")), None);
    assert_eq!(transient_from_result_line(&result_line(true, "Credit balance is too low")), None);
    let assistant = serde_json::json!({"type": "assistant", "is_error": true, "message": {"content": []}}).to_string();
    assert_eq!(transient_from_result_line(assistant.as_bytes()), None, "only a result line counts");
    assert_eq!(transient_from_result_line(b"not json \"is_error\":true"), None);
    assert_eq!(transient_from_result_line(b"{\"type\":\"stream_event\"}"), None);
    // The CLI's own spacing of the flag.
    let spaced = br#"{"type": "result", "is_error": true, "result": "API Error: Connection error."}"#;
    assert!(transient_from_result_line(spaced).is_some());
}

#[test]
fn a_long_error_is_clipped_for_the_card() {
    let long = format!("API Error: 503 {}", "x".repeat(2000));
    let got = transient_from_result_line(&result_line(true, &long)).unwrap();
    assert!(got.chars().count() < 400, "{}", got.chars().count());
    assert!(got.ends_with("..."));
}

#[test]
fn the_backoff_is_five_twenty_sixty_then_five_minutes_for_about_half_an_hour() {
    let secs: Vec<u64> = (1..=MAX_ATTEMPTS).map(|n| delay_for(n).unwrap().as_secs()).collect();
    assert_eq!(secs, [5, 20, 60, 300, 300, 300, 300, 300, 300]);
    assert_eq!(delay_for(0), None);
    assert_eq!(delay_for(MAX_ATTEMPTS + 1), None);
    let total: u64 = secs.iter().sum();
    assert!((1700..=2000).contains(&total), "about half an hour, got {total}s");
}

// ── scheduling ──────────────────────────────────────────────────────────────

struct Fixture {
    st: Arc<DaemonState>,
    sub: String,
    main: String,
    gen: u64,
    sent: Arc<Mutex<Vec<String>>>,
    sender: Sender,
}

fn fixture(tag: &str) -> Fixture {
    let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    let (main, sub) = (format!("{tag}-main"), format!("{tag}-sub"));
    st.registry.upsert_interactive(&main, std::path::Path::new("."), "proj", "2026-12-16T00:00:00Z");
    st.registry.upsert_interactive(&sub, std::path::Path::new("."), "proj", "2026-12-16T00:00:00Z");
    st.registry.set_subchat_of(&sub, Some(main.clone()));
    st.registry.set_busy(&sub, true);
    st.registry.set_busy(&sub, false);
    let gen = st.registry.current_turn_gen(&sub);
    let sent: Arc<Mutex<Vec<String>>> = Arc::default();
    let log = sent.clone();
    let sender: Sender = Arc::new(move |_st, id| {
        log.lock().unwrap().push(id);
        Box::pin(async { Ok(()) })
    });
    Fixture { st, sub, main, gen, sent, sender }
}

impl Fixture {
    fn fail(&self) {
        on_failed(&self.st, &self.sub, ENOTFOUND, self.gen, self.sender.clone());
    }
    fn sends(&self) -> usize {
        self.sent.lock().unwrap().len()
    }
    fn marker(&self) -> Option<bool> {
        self.st.registry.get(&self.sub).unwrap().reconnecting
    }
}

/// Moves the paused clock and lets the woken tasks run.
async fn pass(d: Duration) {
    // First let a just-spawned retry task register its sleep against the current time,
    // or the advance below would be counted before the deadline exists.
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
    tokio::time::advance(d).await;
    for _ in 0..20 {
        tokio::task::yield_now().await;
    }
}

#[tokio::test(start_paused = true)]
async fn a_failed_turn_is_resent_after_five_seconds_with_a_quiet_marker() {
    let f = fixture("nr-first");
    f.fail();
    assert!(is_retrying(&f.sub));
    assert_eq!(f.marker(), Some(true), "the chat carries Reconnecting");
    pass(Duration::from_secs(4)).await;
    assert_eq!(f.sends(), 0, "not before the backoff");
    pass(Duration::from_secs(2)).await;
    assert_eq!(*f.sent.lock().unwrap(), [f.sub.clone()], "one resend into the chat");
    assert!(!is_retrying(&f.sub), "written, so no longer waiting");
    assert_eq!(f.marker(), Some(true), "the marker stays until the turn streams");
    // The retried turn streams: the API answered.
    on_stream_started(&f.st, &f.sub);
    assert_eq!(f.marker(), None);
    // And it ends well: the run of failures is over.
    on_ok_turn(&f.st, &f.sub);
    assert!(!has_given_up(&f.sub));
}

#[tokio::test(start_paused = true)]
async fn each_failed_retry_waits_longer_and_the_clock_decides() {
    let f = fixture("nr-backoff");
    f.fail();
    let mut at = Vec::new();
    // Each errored turn is followed by the next failure; record the wait it asked for.
    for want in [5u64, 20, 60, 300, 300] {
        let before = f.sends();
        pass(Duration::from_secs(want - 1)).await;
        assert_eq!(f.sends(), before, "{want}s: not yet");
        pass(Duration::from_secs(2)).await;
        assert_eq!(f.sends(), before + 1, "{want}s: sent");
        at.push(want);
        f.fail();
    }
    assert_eq!(at, [5, 20, 60, 300, 300]);
}

#[tokio::test(start_paused = true)]
async fn nothing_is_sent_when_the_chat_moved_on_before_the_retry() {
    // Joe typed: the chat is busy with his message, a resend would be a second prompt.
    let f = fixture("nr-busy");
    f.fail();
    f.st.registry.set_busy(&f.sub, true);
    pass(Duration::from_secs(10)).await;
    assert_eq!(f.sends(), 0);
    assert!(!is_retrying(&f.sub));
    assert_eq!(f.marker(), None, "the marker goes with the dropped retry");

    // A newer turn already ran and ended: the failure is stale.
    let f = fixture("nr-newer");
    f.fail();
    f.st.registry.set_busy(&f.sub, true);
    f.st.registry.set_busy(&f.sub, false);
    pass(Duration::from_secs(10)).await;
    assert_eq!(f.sends(), 0, "the retry only goes into the idle turn it was scheduled for");
}

#[tokio::test(start_paused = true)]
async fn no_retry_into_a_chat_that_froze_ended_or_waits_on_a_question() {
    let f = fixture("nr-frozen");
    f.fail();
    f.st.registry.set_frozen(&f.sub, true);
    pass(Duration::from_secs(10)).await;
    assert_eq!(f.sends(), 0);

    let f = fixture("nr-ended");
    f.fail();
    f.st.registry.mark_ended(&f.sub, crate::types::EndReason::Manual, "2026-12-16T00:00:00Z");
    pass(Duration::from_secs(10)).await;
    assert_eq!(f.sends(), 0);

    let f = fixture("nr-prompt");
    f.fail();
    f.st.add_prompt("q1", "question-requested", serde_json::json!({"session_id": f.sub, "seq": 1}), true).await;
    pass(Duration::from_secs(10)).await;
    assert_eq!(f.sends(), 0, "a question waiting on Joe is not interrupted");
}

#[tokio::test(start_paused = true)]
async fn a_failed_write_counts_as_a_failed_try() {
    let f = fixture("nr-writefail");
    let calls: Arc<Mutex<u32>> = Arc::default();
    let counter = calls.clone();
    let failing: Sender = Arc::new(move |_st, _id| {
        *counter.lock().unwrap() += 1;
        Box::pin(async { Err("no child".to_string()) })
    });
    on_failed(&f.st, &f.sub, ENOTFOUND, f.gen, failing);
    pass(Duration::from_secs(6)).await;
    assert_eq!(*calls.lock().unwrap(), 1);
    assert!(is_retrying(&f.sub), "the next try is already scheduled");
    pass(Duration::from_secs(21)).await;
    assert_eq!(*calls.lock().unwrap(), 2, "after the longer wait");
}

#[tokio::test(start_paused = true)]
async fn a_turn_that_ends_without_a_transport_error_forgets_the_retry() {
    let f = fixture("nr-forget");
    f.fail();
    assert_eq!(f.marker(), Some(true));
    // The pump's call at the end of a good turn.
    after_turn(&f.st, &f.sub, None, false, f.gen);
    assert!(!is_retrying(&f.sub));
    assert_eq!(f.marker(), None);
    pass(Duration::from_secs(10)).await;
    assert_eq!(f.sends(), 0, "the scheduled resend finds nothing to do");
}

#[tokio::test(start_paused = true)]
async fn a_rejected_or_interrupted_turn_is_not_this_modules_to_judge() {
    let f = fixture("nr-skip");
    f.fail();
    // Such a turn is never retried as an error...
    after_turn(&f.st, "nr-skip-other", Some(ENOTFOUND), true, 1);
    assert!(!is_retrying("nr-skip-other"));
    // ...and it ends the run of failures, so a stale count cannot make a later blip start at try 5.
    after_turn(&f.st, &f.sub, None, true, f.gen);
    assert!(!is_retrying(&f.sub));
    assert_eq!(f.marker(), None);
    f.fail();
    pass(Duration::from_secs(6)).await;
    assert_eq!(f.sends(), 1, "the new run starts again at the five second try");
}

#[tokio::test(start_paused = true)]
async fn the_chat_counts_as_retrying_while_its_resend_is_still_being_written() {
    // A respawn can take a while; a sweep or a nudge in that window must not start a second run.
    let f = fixture("nr-inflight");
    let started: Arc<Mutex<u32>> = Arc::default();
    let counter = started.clone();
    let slow: Sender = Arc::new(move |_st, _id| {
        *counter.lock().unwrap() += 1;
        Box::pin(async {
            tokio::time::sleep(Duration::from_secs(30)).await;
            Ok(())
        })
    });
    on_failed(&f.st, &f.sub, ENOTFOUND, f.gen, slow);
    pass(Duration::from_secs(6)).await;
    assert_eq!(*started.lock().unwrap(), 1, "the write began");
    assert!(is_retrying(&f.sub), "still counted while the write is in flight");
    pass(Duration::from_secs(31)).await;
    assert!(!is_retrying(&f.sub), "written");
}

#[tokio::test(start_paused = true)]
async fn an_auth_or_billing_error_schedules_nothing() {
    // The pump classifies the result line first: an error that is not transient
    // never reaches `after_turn` as an error.
    let f = fixture("nr-auth");
    for text in ["API Error: 401 authentication_error", "Credit balance is too low", "API Error: 400 invalid_request_error"] {
        let error = transient_from_result_line(&result_line(true, text));
        assert_eq!(error, None, "{text}");
        after_turn(&f.st, &f.sub, error.as_deref(), false, f.gen);
    }
    assert!(!is_retrying(&f.sub));
    assert_eq!(f.marker(), None);
    pass(Duration::from_secs(400)).await;
    assert_eq!(f.sends(), 0);
}

#[tokio::test(start_paused = true)]
async fn a_finished_sub_a_mirrored_chat_and_a_test_daemon_are_never_retried() {
    let f = fixture("nr-fin");
    f.st.registry.set_subchat_finished(&f.sub, true);
    f.fail();
    assert!(!is_retrying(&f.sub), "a finished sub's resend would restart its job");
    assert_eq!(f.marker(), None);
}

// ── exhaustion ──────────────────────────────────────────────────────────────

#[tokio::test(start_paused = true)]
async fn when_the_tries_run_out_exactly_one_card_is_raised_and_the_main_chat_is_told() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let f = fixture("nr-exhaust");
    f.fail();
    for n in 1..=MAX_ATTEMPTS {
        let wait = delay_for(n).unwrap();
        pass(wait + Duration::from_secs(1)).await;
        assert_eq!(f.sends() as u32, n, "try {n} went out");
        assert!(f.st.list_prompts().await.is_empty(), "no card while it is still retrying (try {n})");
        f.fail();
    }
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
    assert!(has_given_up(&f.sub));
    assert!(!is_retrying(&f.sub));
    assert!(holds_off_stall_checks(&f.sub), "Joe holds the card: no stuck card or nudge beside it");
    assert_eq!(f.marker(), None, "the marker goes when the retrying stops");
    let cards = f.st.list_prompts().await;
    assert_eq!(cards.len(), 1, "{cards:?}");
    assert_eq!(cards[0]["payload"]["card_kind"], card::KIND);
    assert_eq!(cards[0]["payload"]["display_session_id"], f.main.as_str(), "shown in the sub's main chat");
    // The answer lands in the main chat's window, where the card is shown.
    assert_eq!(cards[0]["payload"]["session_id"], f.main.as_str());
    let text = cards[0].to_string();
    assert!(text.contains("ENOTFOUND") && text.contains("Start again") && text.contains("Drop it"), "{text}");
    let problem = crate::daemon::subchats::plumbing::current(&f.sub).expect("the main chat is told as plumbing");
    assert_eq!(problem.problem, crate::daemon::subchats::plumbing::Problem::CouldNotReach);

    // The same failure seen again (the sweep, a second pump call) raises no second card.
    give_up(&f.st, &f.sub, ENOTFOUND);
    give_up(&f.st, &f.sub, ENOTFOUND);
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
    assert_eq!(f.st.list_prompts().await.len(), 1);
}

/// Feed contract R3: the outage is a row in the main chat's card log as well as a card, and the row goes
/// when the card does (the other sources are in `subchats/card_log/alerts_tests.rs`).
#[tokio::test(start_paused = true)]
async fn alert_sources_leave_a_card_retries_ran_out() {
    use crate::daemon::subchats::card_log::{self, Alert};
    let _data = crate::daemon::subchats::TempDataDir::new();
    let f = fixture("nr-row");
    give_up(&f.st, &f.sub, ENOTFOUND);
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
    let open = || -> Vec<card_log::CardEntry> {
        card_log::read(&f.main).into_iter().filter(|e| e.alert.as_deref() == Some(Alert::RetriesRanOut.slug()) && !e.retracted).collect()
    };
    let rows = open();
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert!(rows[0].by_app && rows[0].kind == card_log::KIND_BLOCKER && rows[0].sub_id.as_deref() == Some(f.sub.as_str()));
    assert!(rows[0].text.contains("ENOTFOUND"), "{}", rows[0].text);
    // The same failure seen again adds no second row.
    give_up(&f.st, &f.sub, ENOTFOUND);
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
    assert_eq!(open().len(), 1);
    // Joe drops it (the card ends): the row is retracted with it.
    card::apply_answer(&f.st, &f.sub, crate::daemon::subchats::cards::CardAnswer::Picked(card::DROP_IT.into()), f.sender.clone());
    let card_id = crate::daemon::subchats::cards::open_card_for(&f.st, card::KIND, &f.sub).await;
    if let Some(id) = card_id {
        crate::daemon::subchats::cards::withdraw_card(&f.st, &id).await;
    }
    assert!(open().is_empty(), "the row is gone once the card is");
    assert!(card_log::read(&f.main).iter().any(|e| e.alert.as_deref() == Some("retries_ran_out") && e.retracted));
}

#[tokio::test(start_paused = true)]
async fn a_chat_with_no_card_is_not_parked_as_given_up() {
    // The row is gone, so no card can be raised: nobody decides, so the sweep must stay free to retry.
    let _data = crate::daemon::subchats::TempDataDir::new();
    let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    give_up(&st, "nr-ghost", ENOTFOUND);
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
    assert!(!has_given_up("nr-ghost"));
    assert!(!holds_off_stall_checks("nr-ghost"));
}

#[tokio::test(start_paused = true)]
async fn a_resend_that_never_returns_counts_as_a_failed_try() {
    let f = fixture("nr-hang");
    let calls: Arc<Mutex<u32>> = Arc::default();
    let counter = calls.clone();
    let hanging: Sender = Arc::new(move |_st, _id| {
        *counter.lock().unwrap() += 1;
        Box::pin(std::future::pending())
    });
    on_failed(&f.st, &f.sub, ENOTFOUND, f.gen, hanging);
    pass(Duration::from_secs(6)).await;
    assert_eq!(*calls.lock().unwrap(), 1);
    assert!(is_retrying(&f.sub), "in flight");
    pass(SEND_TIMEOUT + Duration::from_secs(1)).await;
    assert!(is_retrying(&f.sub), "the timeout counted as a failed try and the next one is scheduled");
    pass(Duration::from_secs(21)).await;
    assert_eq!(*calls.lock().unwrap(), 2, "the stuck write did not block the second try");
}

#[tokio::test(start_paused = true)]
async fn start_again_runs_a_fresh_set_of_tries_and_drop_it_ends_the_sub() {
    let _data = crate::daemon::subchats::TempDataDir::new();
    let f = fixture("nr-answer");
    give_up(&f.st, &f.sub, ENOTFOUND);
    for _ in 0..30 {
        tokio::task::yield_now().await;
    }
    assert!(has_given_up(&f.sub));
    card::apply_answer(&f.st, &f.sub, crate::daemon::subchats::cards::CardAnswer::Picked(card::START_AGAIN.into()), f.sender.clone());
    assert!(!has_given_up(&f.sub));
    assert!(is_retrying(&f.sub));
    pass(Duration::from_secs(6)).await;
    assert_eq!(f.sends(), 1, "the first try of the new run goes out in five seconds");

    card::apply_answer(&f.st, &f.sub, crate::daemon::subchats::cards::CardAnswer::Skipped, f.sender.clone());
    assert!(f.st.registry.get(&f.sub).unwrap().ended_at.is_none(), "skipping decides nothing");
    card::apply_answer(&f.st, &f.sub, crate::daemon::subchats::cards::CardAnswer::Picked(card::DROP_IT.into()), f.sender.clone());
    assert!(!is_retrying(&f.sub) && !has_given_up(&f.sub));
    assert!(f.st.registry.get(&f.sub).unwrap().ended_at.is_some(), "dropped: the sub is ended");
}

// ── the sweep: an idle sub nobody retried ───────────────────────────────────

fn transcript(dir: &std::path::Path, lines: &[serde_json::Value]) -> std::path::PathBuf {
    let path = dir.join("t.jsonl");
    let body: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
    std::fs::write(&path, body.join("\n") + "\n").unwrap();
    path
}

fn api_error_line(text: &str) -> serde_json::Value {
    serde_json::json!({"type": "assistant", "isApiErrorMessage": true,
        "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}})
}

fn user_line(text: &str) -> serde_json::Value {
    serde_json::json!({"type": "user", "message": {"role": "user", "content": text}})
}

fn assistant_line(text: &str) -> serde_json::Value {
    serde_json::json!({"type": "assistant", "message": {"role": "assistant", "content": [{"type": "text", "text": text}]}})
}

async fn sweep_over(f: &Fixture, path: &std::path::Path, minutes_from_now: i64) -> Vec<String> {
    let p = path.to_path_buf();
    let of = move |_: &str| Some(p.clone());
    let now = chrono::Utc::now() + chrono::Duration::minutes(minutes_from_now);
    sweep::sweep_with(&f.st, now, &of, f.sender.clone()).await
}

#[tokio::test(start_paused = true)]
async fn an_idle_sub_whose_transcript_ends_on_the_api_error_is_retried_once() {
    let dir = tempfile::tempdir().unwrap();
    let f = fixture("nr-sweep");
    let path = transcript(dir.path(), &[user_line("do it"), assistant_line("working"), api_error_line(ENOTFOUND)]);
    assert!(sweep_over(&f, &path, 0).await.is_empty(), "the live hook gets the first 30 seconds");
    assert_eq!(sweep_over(&f, &path, 1).await, [f.sub.clone()]);
    assert!(is_retrying(&f.sub) && f.marker() == Some(true));
    assert!(sweep_over(&f, &path, 2).await.is_empty(), "a second sweep does not start a second run");
    pass(Duration::from_secs(6)).await;
    assert_eq!(f.sends(), 1);
}

#[tokio::test(start_paused = true)]
async fn the_sweep_leaves_alone_what_is_not_a_dead_sub_on_a_network_error() {
    let dir = tempfile::tempdir().unwrap();
    // Not transient: an auth error.
    let f = fixture("nr-sw-auth");
    let path = transcript(dir.path(), &[user_line("go"), api_error_line("API Error: 401 authentication_error")]);
    assert!(sweep_over(&f, &path, 1).await.is_empty());
    // The conversation went on after the error.
    let f = fixture("nr-sw-went-on");
    let path = transcript(dir.path(), &[api_error_line(ENOTFOUND), user_line("try again"), assistant_line("ok")]);
    assert!(sweep_over(&f, &path, 1).await.is_empty());
    let path = transcript(dir.path(), &[api_error_line(ENOTFOUND), user_line("try again")]);
    assert!(sweep_over(&f, &path, 1).await.is_empty(), "a user line after the error means something was sent");
    // An ordinary error-free end.
    let path = transcript(dir.path(), &[user_line("go"), assistant_line("done")]);
    assert!(sweep_over(&f, &path, 1).await.is_empty());
    // An error line from long ago belongs to a chat left alone.
    let path = transcript(dir.path(), &[api_error_line(ENOTFOUND)]);
    assert!(sweep_over(&f, &path, 120).await.is_empty());
    // A turn in flight, a finished sub, a frozen sub, an ended sub.
    let path = transcript(dir.path(), &[api_error_line(ENOTFOUND)]);
    let f = fixture("nr-sw-busy");
    f.st.registry.set_busy(&f.sub, true);
    assert!(sweep_over(&f, &path, 1).await.is_empty());
    let f = fixture("nr-sw-fin");
    f.st.registry.set_subchat_finished(&f.sub, true);
    assert!(sweep_over(&f, &path, 1).await.is_empty());
    let f = fixture("nr-sw-frz");
    f.st.registry.set_frozen(&f.sub, true);
    assert!(sweep_over(&f, &path, 1).await.is_empty());
    let f = fixture("nr-sw-end");
    f.st.registry.mark_ended(&f.sub, crate::types::EndReason::Manual, "2026-12-16T00:00:00Z");
    assert!(sweep_over(&f, &path, 1).await.is_empty());
    // A plain chat is Joe's to answer; only subs are swept.
    let f = fixture("nr-sw-plain");
    f.st.registry.set_subchat_of(&f.sub, None);
    assert!(sweep_over(&f, &path, 1).await.is_empty());
    // A sub that gave up already: Joe has the card.
    let f = fixture("nr-sw-gaveup");
    with_book(|b| {
        b.gave_up.insert(f.sub.clone());
    });
    assert!(sweep_over(&f, &path, 1).await.is_empty());
}
