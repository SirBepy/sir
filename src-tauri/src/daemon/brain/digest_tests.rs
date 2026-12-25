use super::*;
use crate::daemon::brain::digest_run::{ModelRun, Usage};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::types::Settings;
use crate::util::BoxFut;
use serde_json::json;

const TODAY: &str = "2026-12-24";
const TARGET: &str = "2026-12-23";
const T0: i64 = 1_800_000_000;
const SUMMARY: &str = r#"{"schema": 1, "day": "2026-12-23", "topics": [{"topic": "quince-video", "state": "script drafted", "decisions": [{"text": "Use the short cut", "sources": ["2026-12-23-ab12-1@10:00"]}]}], "notes": []}"#;

fn usage() -> Usage {
    Usage { input: 1200, output: 300, cache_creation: 4000, cache_read: 500, cost_usd: 0.03 }
}

/// What the fake model does for a call.
#[derive(Clone)]
enum Plan {
    Answer(String),
    Fail(&'static str),
}

struct FakeHost {
    plan: Mutex<Plan>,
    inputs: Mutex<Vec<String>>,
}

impl FakeHost {
    fn new(plan: Plan) -> Arc<Self> {
        Arc::new(Self { plan: Mutex::new(plan), inputs: Mutex::new(Vec::new()) })
    }

    fn calls(&self) -> usize {
        self.inputs.lock().unwrap().len()
    }
}

impl DigestHost for FakeHost {
    fn run<'a>(&'a self, input: &'a str, _keep_going: &'a (dyn Fn() -> bool + Sync)) -> BoxFut<'a, Ended> {
        self.inputs.lock().unwrap().push(input.to_string());
        let plan = self.plan.lock().unwrap().clone();
        Box::pin(async move {
            match plan {
                Plan::Answer(text) => Ok(ModelRun { text, usage: usage() }),
                Plan::Fail(why) => Err((why, usage())),
            }
        })
    }
}

struct FakeBrain {
    sources: Mutex<Option<Value>>,
    apply: Mutex<Option<Value>>,
    source_calls: Mutex<Vec<String>>,
    /// (day, the file's content at the time of the call)
    applied: Mutex<Vec<(String, String)>>,
    /// A state file to turn into a folder during `apply`, so the settle that follows cannot be saved.
    break_state: Mutex<Option<PathBuf>>,
}

fn material() -> Value {
    material_of(TARGET)
}

fn material_of(day: &str) -> Value {
    json!({"ok": true, "day": day, "sources": {
        "schema": 1, "day": day,
        "lines": [{"id": "2026-12-23-ab12-1@10:00", "at": "10:00", "text": "make the quince video short"}],
        "notes": [{"id": "n1", "type": "idea", "title": "Quince", "text": "a video about quinces"}],
        "existing": []}})
}

impl FakeBrain {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            sources: Mutex::new(Some(material())),
            apply: Mutex::new(Some(json!({"ok": true, "written": [{"topic": "quince-video"}], "rejected": []}))),
            source_calls: Mutex::new(Vec::new()),
            applied: Mutex::new(Vec::new()),
            break_state: Mutex::new(None),
        })
    }

    fn calls(&self) -> usize {
        self.source_calls.lock().unwrap().len() + self.applied.lock().unwrap().len()
    }
}

impl DigestBrain for FakeBrain {
    fn sources(&self, _script: &Path, _vault: &Path, day: &str) -> Option<Value> {
        self.source_calls.lock().unwrap().push(day.to_string());
        self.sources.lock().unwrap().clone()
    }

    fn apply(&self, _script: &Path, _vault: &Path, day: &str, file: &Path) -> Option<Value> {
        let text = std::fs::read_to_string(file).unwrap_or_default();
        self.applied.lock().unwrap().push((day.to_string(), text));
        if let Some(p) = self.break_state.lock().unwrap().take() {
            std::fs::remove_file(&p).unwrap();
            std::fs::create_dir(&p).unwrap();
        }
        self.apply.lock().unwrap().clone()
    }
}

struct Rig {
    state: Arc<DaemonState>,
    host: Arc<FakeHost>,
    brain: Arc<FakeBrain>,
    deps: Arc<Deps>,
    clock: Arc<Mutex<Clock>>,
    root: tempfile::TempDir,
}

fn rig_with(settings: Settings, plan: Plan, client_list: review_clients::ClientList, folder: Option<review_clients::Folder>, day_note: bool) -> Rig {
    let state = DaemonState::new(new_session_map(), SettingsCache::new(settings));
    let host = FakeHost::new(plan);
    let brain = FakeBrain::new();
    let clock = Arc::new(Mutex::new(Clock::at(T0, TODAY)));
    let deps = Arc::new(Deps {
        host: host.clone(),
        brain: brain.clone(),
        clock: {
            let clock = clock.clone();
            Box::new(move || *clock.lock().unwrap())
        },
        brain_script: Box::new(|| Some(PathBuf::from("C:/plugins/brain/scripts/brain.py"))),
        vault: Box::new(|| Some(PathBuf::from("C:/vault"))),
        day_note: Box::new(move |_, _| day_note),
        client_list: Box::new(move || client_list.clone()),
        remotes: Box::new(move |_| folder.clone()),
        client_check_timeout: Duration::from_secs(30),
        guarded: Box::new(|| false),
        running: Arc::new(AtomicBool::new(false)),
    });
    Rig { state, host, brain, deps, clock, root: tempfile::tempdir().unwrap() }
}

fn on() -> Settings {
    let mut s = Settings::default();
    s.extra.insert(crate::daemon::brain::SETTING_KEY.into(), json!(true));
    s.extra.insert(SETTING_KEY.into(), json!(true));
    s
}

fn personal() -> Option<review_clients::Folder> {
    Some(review_clients::Folder::Repo(vec!["git@github.com:SirBepy/sir.git".into()]))
}

fn list() -> review_clients::ClientList {
    review_clients::ClientList { slugs: vec!["acme/app".into()], broken: false }
}

fn rig() -> Rig {
    rig_with(on(), Plan::Answer(SUMMARY.into()), list(), personal(), true)
}

impl Rig {
    async fn sweep(&self) -> Option<Outcome> {
        let task = sweep_with(&self.state, self.root.path(), self.deps.clone()).await?;
        Some(task.await.unwrap())
    }

    fn at(&self, secs: i64, day: &str) {
        *self.clock.lock().unwrap() = Clock::at(T0 + secs, day);
    }

    fn stored(&self) -> State {
        read(self.root.path(), TODAY).unwrap()
    }
}

// ---- the switch and the day --------------------------------------------------------------------------------------

#[test]
fn the_switch_is_off_until_both_the_brain_and_the_digest_are_on() {
    assert!(!wanted(&Settings::default()));
    let mut only_digest = Settings::default();
    only_digest.extra.insert(SETTING_KEY.into(), json!(true));
    assert!(!wanted(&only_digest), "the brain itself must be on");
    let mut only_brain = Settings::default();
    only_brain.extra.insert(crate::daemon::brain::SETTING_KEY.into(), json!(true));
    assert!(!wanted(&only_brain));
    assert!(wanted(&on()));
    assert_eq!(SETTING_KEY, "brainDigest");
}

#[test]
fn the_digest_is_for_the_day_before_and_waits_for_its_tries() {
    assert_eq!(yesterday("2026-12-24").as_deref(), Some("2026-12-23"));
    assert_eq!(yesterday("2027-01-01").as_deref(), Some("2026-12-31"));
    assert_eq!(yesterday("not a day"), None);
    let mut s = State::default();
    assert!(due(&s, TARGET, TODAY, T0));
    s.tries_day = TODAY.into();
    s.tries = 1;
    s.last_try_at = T0;
    assert!(!due(&s, TARGET, TODAY, T0 + RETRY_GAP_SECS - 1), "a failed run waits an hour");
    assert!(due(&s, TARGET, TODAY, T0 + RETRY_GAP_SECS));
    s.tries = MAX_TRIES;
    assert!(!due(&s, TARGET, TODAY, T0 + 10 * RETRY_GAP_SECS), "two tries a day");
    assert!(due(&s, TARGET, "2026-12-25", T0 + 10 * RETRY_GAP_SECS), "tries of another day do not count");
    s.done = TARGET.into();
    assert!(!due(&State { done: TARGET.into(), ..State::default() }, TARGET, TODAY, T0), "a settled day is not run again");
}

#[test]
fn a_day_note_is_found_by_its_file_name_only_in_the_brains_journal_folder() {
    let vault = tempfile::tempdir().unwrap();
    assert!(!day_note_exists(vault.path(), TARGET), "no journal folder");
    let journal = vault.path().join("Brain").join("journal");
    std::fs::create_dir_all(&journal).unwrap();
    std::fs::write(journal.join("day-2026-12-22-pc1-1.md"), "x").unwrap();
    std::fs::write(journal.join("day-2026-12-23-pc1-1.txt"), "x").unwrap();
    assert!(!day_note_exists(vault.path(), TARGET), "another day and another extension are no note");
    std::fs::write(journal.join("day-2026-12-23-pc1-1.md"), "x").unwrap();
    assert!(day_note_exists(vault.path(), TARGET));
}

// ---- the model's reach and answer ---------------------------------------------------------------------------------

fn value_after<'a>(argv: &'a [String], flag: &str) -> &'a str {
    let at = argv.iter().position(|a| a == flag).unwrap_or_else(|| panic!("{flag} is not in {argv:?}"));
    &argv[at + 1]
}

#[test]
fn the_child_gets_no_tool_no_server_no_plugin_and_no_settings() {
    let argv = digest_run::args(&digest_run::playbook(), &digest_run::user_prompt(), "id");
    assert_eq!(value_after(&argv, "--model"), "sonnet");
    assert_eq!(value_after(&argv, "--tools"), "");
    assert_eq!(value_after(&argv, "--setting-sources"), "");
    assert_eq!(value_after(&argv, "--output-format"), "json");
    assert!(argv.iter().any(|a| a == "--strict-mcp-config"));
    assert!(argv.iter().any(|a| a == "--no-session-persistence"));
    for never in ["--mcp-config", "--plugin-dir", "--allowedTools", "--dangerously-skip-permissions", "--add-dir"] {
        assert!(!argv.iter().any(|a| a == never), "{never} must not be passed");
    }
    for tool in ["Bash", "PowerShell", "Read", "Edit", "Write", "WebFetch", "Agent"] {
        assert!(value_after(&argv, "--disallowedTools").split(' ').any(|t| t == tool), "{tool} must be denied");
    }
    assert!(digest_run::user_prompt().starts_with("[daemon-meta]"), "the brain reads this prompt as a program's");
    assert!(!digest_run::playbook().contains('\u{2014}'));
}

#[test]
fn a_result_gives_its_text_and_every_kind_of_token() {
    let one = r#"{"type":"result","is_error":false,"result":"{}","total_cost_usd":0.0412,"usage":{"input_tokens":12,"output_tokens":34,"cache_creation_input_tokens":56,"cache_read_input_tokens":78}}"#;
    let got = digest_run::parse_result(one).unwrap();
    assert_eq!(got.text, "{}");
    assert_eq!(got.usage, Usage { input: 12, output: 34, cache_creation: 56, cache_read: 78, cost_usd: 0.0412 });
    assert_eq!(got.usage.total(), 180);
    let events = format!(r#"[{{"type":"system"}},{one}]"#);
    assert_eq!(digest_run::parse_result(&events).unwrap().usage.total(), 180, "the result event of an array");
    let errored = r#"{"type":"result","is_error":true,"result":"boom","usage":{"input_tokens":5,"output_tokens":6}}"#;
    assert!(digest_run::parse_result(errored).is_none());
    assert_eq!(digest_run::usage_of(errored).total(), 11, "a failed call still spent its tokens");
    assert!(digest_run::parse_result("not json").is_none());
    assert_eq!(digest_run::usage_of("not json"), Usage::default());
}

#[test]
fn the_summary_is_found_in_a_fence_or_after_a_word_and_nothing_else_is() {
    assert!(extract_json("```json\n{\"schema\": 1}\n```").is_some());
    assert!(extract_json("Here it is: {\"schema\": 1} done").is_some());
    assert!(extract_json("no object here").is_none());
    assert!(extract_json("{not json}").is_none());
}

#[test]
fn a_big_day_is_cut_to_fit_by_dropping_the_oldest_lines_first() {
    let lines: Vec<Value> = (0..2000).map(|i| json!({"id": format!("l{i:04}"), "at": "10:00", "text": "x".repeat(300)})).collect();
    let sources = json!({"schema": 1, "day": TARGET, "lines": lines, "notes": [{"id": "n1"}], "existing": []});
    let text = fit(&sources).unwrap();
    assert!(text.len() <= MAX_INPUT_BYTES);
    let kept: Value = serde_json::from_str(&text).unwrap();
    let ids: Vec<&str> = kept["lines"].as_array().unwrap().iter().map(|l| l["id"].as_str().unwrap()).collect();
    assert_eq!(ids.last(), Some(&"l1999"), "the newest line stays");
    assert!(!ids.contains(&"l0000"), "the oldest goes first");
    assert_eq!(kept["notes"].as_array().unwrap().len(), 1, "notes are never cut");
    let all_notes = json!({"schema": 1, "day": TARGET, "lines": [], "notes": [{"id": "x".repeat(MAX_INPUT_BYTES + 1)}], "existing": []});
    assert!(fit(&all_notes).is_none(), "material that cannot be cut to fit is not handed over");
    let big_existing = json!({"schema": 1, "day": TARGET, "lines": [{"id": "l1"}], "notes": [], "existing": [{"topic": "x".repeat(MAX_INPUT_BYTES + 1)}]});
    assert!(fit(&big_existing).is_none(), "an old digest is never cut to make room");
}

#[tokio::test]
async fn a_brain_answer_without_its_lists_is_not_an_empty_day() {
    let rig = rig();
    *rig.brain.sources.lock().unwrap() = Some(json!({"ok": true, "sources": {"schema": 1, "day": TARGET, "items": []}}));
    assert!(matches!(rig.sweep().await, Some(Outcome::Failed(_))));
    assert_eq!(rig.host.calls(), 0);
    assert_ne!(rig.stored().done, TARGET, "the day is not settled");
}

// ---- the daily run -------------------------------------------------------------------------------------------------

#[tokio::test]
async fn a_day_with_its_note_is_summarised_once_and_the_cost_is_logged() {
    let rig = rig();
    assert_eq!(rig.sweep().await, Some(Outcome::Written { topics: 1, rejected: 0 }));
    assert_eq!(rig.host.calls(), 1);
    // The model gets exactly what the brain's sources verb printed (its `sources` object), nothing the daemon added.
    let sent: Value = serde_json::from_str(&rig.host.inputs.lock().unwrap()[0]).unwrap();
    assert_eq!(sent, material()["sources"]);
    // The brain gets the model's own object as a file for the same day, then the file is gone.
    let applied = rig.brain.applied.lock().unwrap().clone();
    assert_eq!(applied.len(), 1);
    assert_eq!(applied[0].0, TARGET);
    assert_eq!(serde_json::from_str::<Value>(&applied[0].1).unwrap(), serde_json::from_str::<Value>(SUMMARY).unwrap());
    assert!(!rig.root.path().join(format!("brain-digest-{TARGET}.json")).exists());
    // The day is settled and the tokens of the call are in the log.
    let s = rig.stored();
    assert_eq!(s.done, TARGET);
    assert_eq!(s.runs.len(), 1);
    assert_eq!(s.runs[0], Run { day: TARGET.into(), at: T0, outcome: "written".into(), input: 1200, output: 300, cache_creation: 4000, cache_read: 500, cost_usd: 0.03 });
    assert_eq!(cost_text(rig.root.path()).as_deref(), Some("digest 2026-12-23: 6.0k tokens"));
    // The same day again, with a later tick, calls nothing.
    rig.at(7200, TODAY);
    assert_eq!(rig.sweep().await, None);
    assert_eq!(rig.host.calls(), 1);
    // The next day is a new job.
    rig.at(86_400, "2026-12-25");
    *rig.brain.sources.lock().unwrap() = Some(material_of("2026-12-24"));
    assert_eq!(rig.sweep().await, Some(Outcome::Written { topics: 1, rejected: 0 }));
    assert_eq!(rig.host.calls(), 2);
    assert_eq!(rig.brain.source_calls.lock().unwrap().clone(), vec![TARGET.to_string(), "2026-12-24".to_string()]);
}

/// pc-2043: the brain took the summary but the settle could not be saved; once the file can be written again, the day
/// is settled with no second model call.
#[tokio::test]
async fn a_written_day_whose_settle_failed_is_settled_later_without_a_second_call() {
    let rig = rig();
    let state_file = state_path(rig.root.path());
    *rig.brain.break_state.lock().unwrap() = Some(state_file.clone());
    assert_eq!(rig.sweep().await, Some(Outcome::Written { topics: 1, rejected: 0 }));
    assert_eq!(rig.host.calls(), 1);
    // The file comes back writable (here: empty, so the tries read as unused) an hour later.
    std::fs::remove_dir(&state_file).unwrap();
    rig.at(7200, TODAY);
    assert_eq!(rig.sweep().await, None);
    assert_eq!(rig.host.calls(), 1, "the written day spends no second call");
    assert_eq!(rig.stored().done, TARGET);
    rig.at(10_800, TODAY);
    assert_eq!(rig.sweep().await, None);
    assert_eq!(rig.host.calls(), 1);
}

#[tokio::test]
async fn nothing_runs_while_the_switch_is_off_or_the_guard_is_set_or_a_run_is_in_flight() {
    let off = rig_with(Settings::default(), Plan::Answer(SUMMARY.into()), list(), personal(), true);
    assert_eq!(off.sweep().await, None);
    assert_eq!((off.host.calls(), off.brain.calls()), (0, 0));
    assert!(!state_path(off.root.path()).exists(), "an off switch leaves no state behind");
    let mut guarded = rig();
    Arc::get_mut(&mut guarded.deps).unwrap().guarded = Box::new(|| true);
    assert_eq!(guarded.sweep().await, None);
    assert_eq!(guarded.host.calls(), 0);
    let busy = rig();
    busy.deps.running.store(true, Ordering::SeqCst);
    assert_eq!(busy.sweep().await, None);
    assert_eq!(busy.host.calls(), 0);
}

#[tokio::test]
async fn without_the_day_note_nothing_is_read_called_or_counted() {
    let rig = rig_with(on(), Plan::Answer(SUMMARY.into()), list(), personal(), false);
    assert_eq!(rig.sweep().await, None);
    assert_eq!((rig.host.calls(), rig.brain.calls()), (0, 0));
    assert_eq!(rig.stored(), State::default());
}

#[tokio::test]
async fn a_clients_folder_or_a_client_list_that_cannot_be_trusted_feeds_nothing() {
    let client = Some(review_clients::Folder::Repo(vec!["git@github.com:acme/app.git".into()]));
    let cases: Vec<(&str, review_clients::ClientList, Option<review_clients::Folder>)> = vec![
        ("a client's remote", list(), client),
        ("a list that cannot be read", review_clients::ClientList { slugs: vec![], broken: true }, personal()),
        ("a git that cannot run", list(), None),
        ("no repository at all", list(), Some(review_clients::Folder::NoRepo)),
        ("a repository with no remote", list(), Some(review_clients::Folder::Repo(vec![]))),
    ];
    for (name, list, folder) in cases {
        let rig = rig_with(on(), Plan::Answer(SUMMARY.into()), list, folder, true);
        let outcome = rig.sweep().await;
        assert!(matches!(outcome, Some(Outcome::ClientSkipped(_))), "{name}: {outcome:?}");
        assert_eq!((rig.host.calls(), rig.brain.calls()), (0, 0), "{name}: nothing was read and no model was called");
        let s = rig.stored();
        assert_eq!((s.client_skips, s.tries, s.done.as_str()), (1, 1, ""), "{name}");
    }
}

#[tokio::test]
async fn a_client_check_that_hangs_is_a_skip_not_a_pass() {
    let mut rig = rig();
    {
        let deps = Arc::get_mut(&mut rig.deps).unwrap();
        deps.remotes = Box::new(|_| {
            std::thread::sleep(Duration::from_millis(600));
            personal()
        });
        deps.client_check_timeout = Duration::from_millis(50);
    }
    assert_eq!(rig.sweep().await, Some(Outcome::ClientSkipped("the client check timed out")));
    assert_eq!((rig.host.calls(), rig.brain.calls()), (0, 0));
}

#[tokio::test]
async fn a_day_with_nothing_typed_is_settled_with_no_model_call() {
    let rig = rig();
    *rig.brain.sources.lock().unwrap() = Some(json!({"ok": true, "sources": {"schema": 1, "day": TARGET, "lines": [], "notes": [], "existing": []}}));
    assert_eq!(rig.sweep().await, Some(Outcome::Empty));
    assert_eq!(rig.host.calls(), 0);
    assert_eq!(rig.stored().done, TARGET);
    assert!(rig.stored().runs.is_empty(), "no call, no cost row");
    assert_eq!(cost_text(rig.root.path()), None);
}

#[tokio::test]
async fn material_for_another_day_or_no_material_at_all_is_not_handed_to_the_model() {
    for reply in [
        None,
        Some(json!({"ok": false, "error": "no vault"})),
        Some(json!({"ok": true, "sources": {"schema": 1, "day": "2026-12-01", "lines": [{"id": "a"}], "notes": []}})),
        Some(json!({"ok": true, "sources": {"schema": 2, "day": TARGET, "lines": [{"id": "a"}], "notes": []}})),
    ] {
        let rig = rig();
        *rig.brain.sources.lock().unwrap() = reply.clone();
        assert_eq!(rig.sweep().await, Some(Outcome::Failed("the brain gave no usable material")), "{reply:?}");
        assert_eq!(rig.host.calls(), 0);
        assert_eq!(rig.stored().done, "");
    }
}

#[tokio::test]
async fn a_failed_call_still_logs_its_tokens_waits_an_hour_and_tries_twice_a_day_at_most() {
    let rig = rig_with(on(), Plan::Fail("it timed out"), list(), personal(), true);
    assert_eq!(rig.sweep().await, Some(Outcome::Failed("it timed out")));
    let s = rig.stored();
    assert_eq!((s.done.as_str(), s.tries, s.runs.len()), ("", 1, 1));
    assert_eq!(s.runs[0].outcome, "it timed out");
    assert_eq!(s.runs[0].total(), 6000, "the failed call's tokens are logged");
    assert_eq!(cost_text(rig.root.path()).as_deref(), Some("digest 2026-12-23: 6.0k tokens (did not finish)"));
    rig.at(RETRY_GAP_SECS - 1, TODAY);
    assert_eq!(rig.sweep().await, None, "not within the hour");
    rig.at(RETRY_GAP_SECS, TODAY);
    assert_eq!(rig.sweep().await, Some(Outcome::Failed("it timed out")));
    rig.at(3 * RETRY_GAP_SECS, TODAY);
    assert_eq!(rig.sweep().await, None, "two tries a day");
    assert_eq!(rig.host.calls(), 2);
    // Tomorrow the tries are new, and the target is the next day.
    rig.at(86_400, "2026-12-25");
    *rig.brain.sources.lock().unwrap() = Some(material_of("2026-12-24"));
    assert_eq!(rig.sweep().await, Some(Outcome::Failed("it timed out")));
}

#[tokio::test]
async fn an_answer_that_is_not_an_object_or_a_brain_that_refuses_it_does_not_settle_the_day() {
    let prose = rig_with(on(), Plan::Answer("I could not do it".into()), list(), personal(), true);
    assert_eq!(prose.sweep().await, Some(Outcome::Failed("the answer was not a JSON object")));
    assert_eq!(prose.brain.applied.lock().unwrap().len(), 0, "nothing was handed to the brain's apply");
    assert_eq!(prose.stored().runs.len(), 1, "the call's cost is logged");
    assert_eq!(prose.stored().done, "");
    let refused = rig();
    *refused.brain.apply.lock().unwrap() = Some(json!({"ok": false, "error": "the summary file must be a JSON object"}));
    assert_eq!(refused.sweep().await, Some(Outcome::Failed("the brain refused the summary")));
    assert_eq!(refused.stored().done, "");
    assert_eq!(refused.stored().runs.len(), 1);
    assert!(!refused.root.path().join(format!("brain-digest-{TARGET}.json")).exists(), "the file is removed even when refused");
}

#[tokio::test]
async fn an_unreadable_state_file_means_the_tries_are_used_up_never_empty() {
    let rig = rig();
    std::fs::write(state_path(rig.root.path()), "this is not json").unwrap();
    assert_eq!(rig.sweep().await, None);
    assert_eq!(rig.host.calls(), 0);
    assert!(rig.root.path().join("brain-digest.json.bad").exists(), "the bad file is kept");
    let s = rig.stored();
    assert_eq!((s.tries_day.as_str(), s.tries), (TODAY, MAX_TRIES));
    assert_eq!(rig.sweep().await, None, "and it stays that way for today");
}

#[tokio::test]
async fn a_restart_does_not_hand_the_tries_back() {
    let rig = rig_with(on(), Plan::Fail("it timed out"), list(), personal(), true);
    rig.sweep().await;
    // A new process: the daemon's own state is gone, the file is not.
    let again = DaemonState::new(new_session_map(), SettingsCache::new(on()));
    rig.at(RETRY_GAP_SECS, TODAY);
    let task = sweep_with(&again, rig.root.path(), rig.deps.clone()).await.unwrap();
    assert_eq!(task.await.unwrap(), Outcome::Failed("it timed out"));
    rig.at(2 * RETRY_GAP_SECS, TODAY);
    assert!(sweep_with(&again, rig.root.path(), rig.deps.clone()).await.is_none());
}

#[test]
fn the_cost_line_shows_nothing_before_a_run_and_the_newest_run_after() {
    let root = tempfile::tempdir().unwrap();
    assert_eq!(cost_text(root.path()), None);
    let mut s = State::default();
    s.runs.push(Run { day: "2026-12-20".into(), outcome: "written".into(), input: 100, ..Run::default() });
    s.runs.push(Run { day: "2026-12-21".into(), outcome: "written".into(), input: 640, output: 100, ..Run::default() });
    assert!(save(root.path(), &s));
    assert_eq!(cost_text(root.path()).as_deref(), Some("digest 2026-12-21: 740 tokens"));
}

#[test]
fn only_a_month_of_runs_is_kept() {
    let root = tempfile::tempdir().unwrap();
    let s = State { runs: (0..40).map(|i| Run { day: format!("d{i:02}"), input: 1, ..Run::default() }).collect(), ..State::default() };
    assert!(save(root.path(), &s));
    let kept = read(root.path(), TODAY).unwrap().runs;
    assert_eq!((kept.len(), kept[0].day.as_str(), kept.last().unwrap().day.as_str()), (MAX_RUNS, "d10", "d39"));
}
