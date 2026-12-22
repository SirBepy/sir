use super::*;
use crate::accounts::{Account, AccountKind};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::finish::{request_finish_with_host, FinishArgs};
use crate::daemon::subchats::git::test_repo;
use crate::daemon::subchats::TempDataDir;
use crate::types::{RouteRule, RoutingConfig, Settings};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

const RISKY_FILE: &str = "src-tauri/src/daemon/subchats/a.rs";

fn account(id: &str, kind: AccountKind) -> Account {
    Account {
        harness: (kind == AccountKind::Harness).then(|| crate::accounts::HarnessConfig {
            models: vec![crate::accounts::HarnessModel { id: "gemini-4-hydrogen".into(), label: "Hydrogen".into(), efforts: vec!["low".into(), "medium".into()] }],
            ..Default::default()
        }),
        id: id.into(),
        label: id.into(),
        colour: "#fff".into(),
        icon: "key".into(),
        config_dir: PathBuf::from("C:/home/.claude-x"),
        chrome_profile_dir: PathBuf::new(),
        email: String::new(),
        org_uuid: String::new(),
        subscription_tier: String::new(),
        created_at: "2026-12-22T00:00:00Z".into(),
        fleet_eligible: false,
        kind,
        endpoint: None,
    }
}

fn accounts() -> Vec<Account> {
    vec![
        account("g-1", AccountKind::Harness),
        account("max-1", AccountKind::Subscription),
        account("credit", AccountKind::ApiCredit),
    ]
}

/// A host that answers from a queue and notes every request. A run with nothing queued fails
/// the test, so a sub that must never reach the host proves it.
struct FakeHost {
    replies: Mutex<VecDeque<Result<String, String>>>,
    /// (account id, model, effort, prompt) of each run.
    seen: Mutex<Vec<(String, String, String, String)>>,
}

impl FakeHost {
    fn new(replies: &[Result<&str, &str>]) -> FakeHost {
        let q = replies.iter().map(|r| r.map(str::to_string).map_err(str::to_string)).collect();
        FakeHost { replies: Mutex::new(q), seen: Mutex::new(Vec::new()) }
    }
    fn runs(&self) -> usize {
        self.seen.lock().unwrap().len()
    }
}

impl ReviewHost for FakeHost {
    fn accounts(&self) -> Vec<Account> {
        accounts()
    }
    fn run<'a>(&'a self, req: &'a ReviewRequest) -> BoxFut<'a, Result<String, String>> {
        self.seen.lock().unwrap().push((req.route.account.id.clone(), req.route.model.clone(), req.route.effort.clone(), req.prompt.clone()));
        let reply = self.replies.lock().unwrap().pop_front().expect("the host was asked for a review nobody queued");
        Box::pin(async move { reply })
    }
}

/// A sub that committed one risky file in a scratch repo, with the transcript of that Write.
struct Rig {
    _data: TempDataDir,
    _dir: tempfile::TempDir,
    st: Arc<DaemonState>,
    sub: String,
    root: PathBuf,
    transcript: PathBuf,
}

impl Rig {
    /// `own` is the account the sub runs on; `rules` are the personal group's rules.
    fn new(tag: &str, own: &str, rules: &[(&str, RouteRule)]) -> Rig {
        let data = TempDataDir::new();
        let (dir, root) = test_repo::init();
        let base = super::super::git::head(&root).unwrap();
        let file = root.join(RISKY_FILE);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, "fn a() { let x = 1; }\n").unwrap();
        test_repo::git(&root, &["add", RISKY_FILE]);
        test_repo::git(&root, &["commit", "-q", "-m", "a"]);
        let transcript = test_repo::transcript(dir.path(), &[("Write", &file)]);
        let mut settings = Settings::default();
        crate::settings::upsert_project_for_cwd(&mut settings, &root, "2026-12-22T00:00:00Z");
        settings.routing = RoutingConfig { groups: [("personal".to_string(), rules.iter().map(|(k, r)| (k.to_string(), r.clone())).collect())].into() };
        let st = DaemonState::new(new_session_map(), SettingsCache::new(settings));
        let (parent, sub) = (format!("{tag}-main"), format!("{tag}-sub"));
        st.registry.upsert_interactive(&parent, &root, "proj", "2026-12-22T00:00:00Z");
        st.registry.upsert_interactive(&sub, &root, "proj", "2026-12-22T00:00:00Z");
        st.registry.set_subchat_of(&sub, Some(parent.clone()));
        crate::sessions::chat_config::set_account(&sub, own);
        let brief: super::super::SubchatBrief =
            serde_json::from_value(json!({"parent": parent, "task": "t", "goal": "g", "done_when": "d", "git_head_at_spawn": base})).unwrap();
        crate::sessions::chat_config::set_subchat(&sub, Some(brief));
        Rig { _data: data, _dir: dir, st, sub, root, transcript }
    }

    async fn finish(&self, host: &FakeHost) -> Result<String, String> {
        let args = FinishArgs::parse(&json!({"decided": ["a"], "ruled_out": ["b"], "learned": ["c"]})).unwrap();
        request_finish_with_host(&self.st, &self.sub, args, Some(self.transcript.clone()), host).await
    }

    fn append(&self, lines: &[Value]) {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&self.transcript).unwrap();
        for l in lines {
            writeln!(f, "\n{l}").unwrap();
        }
    }
}

fn rule(account: Option<&str>, model: Option<&str>) -> RouteRule {
    RouteRule { account_id: account.map(Into::into), model: model.map(Into::into), ..Default::default() }
}

#[tokio::test]
async fn a_risky_google_sub_cannot_finish_without_a_review_run() {
    let rig = Rig::new("gr-none", "g-1", &[]);
    let host = FakeHost::new(&[Err("agy is not signed in")]);
    let e = rig.finish(&host).await.unwrap_err();
    assert!(e.contains("did not run") && e.contains("agy is not signed in"), "{e}");
    assert!(e.contains(RISKY_FILE), "the refusal names the risky file: {e}");
    assert_eq!(host.runs(), 1);
    assert_eq!(runs_so_far(&rig.transcript), 0, "a review that did not run writes nothing");
    assert!(crate::daemon::subchats::facts::review_gap(&rig.transcript, None).is_some());
}

#[tokio::test]
async fn findings_come_back_as_data_and_the_next_finish_passes_on_the_recorded_review() {
    let rig = Rig::new("gr-find", "g-1", &[]);
    let host = FakeHost::new(&[Ok("1. a.rs: the lock is taken twice")]);
    let e = rig.finish(&host).await.unwrap_err();
    assert!(e.contains("<review>") && e.contains("the lock is taken twice") && e.contains("DATA"), "{e}");
    // The run is in the transcript as an Agent call the gate reads like a Claude reviewer's.
    assert_eq!(runs_so_far(&rig.transcript), 1);
    assert_eq!(crate::daemon::subchats::facts::review_gap(&rig.transcript, None), None);
    let again = rig.finish(&host).await.unwrap();
    assert!(again.contains("Finish accepted"), "{again}");
    assert_eq!(host.runs(), 1, "a standing review is not run again");
}

#[tokio::test]
async fn a_clean_review_lets_the_finish_through_in_the_same_call() {
    let rig = Rig::new("gr-clean", "g-1", &[]);
    let host = FakeHost::new(&[Ok("NO FINDINGS\nChecked the one function.")]);
    let ok = rig.finish(&host).await.unwrap();
    assert!(ok.contains("Finish accepted"), "{ok}");
    assert_eq!(host.runs(), 1);
}

#[tokio::test]
async fn the_review_gets_the_diff_as_data_and_defaults_to_the_subs_own_google_account() {
    let rig = Rig::new("gr-own", "g-1", &[]);
    let host = FakeHost::new(&[Ok("NO FINDINGS")]);
    rig.finish(&host).await.unwrap();
    let seen = host.seen.lock().unwrap();
    let (account, _, _, prompt) = &seen[0];
    assert_eq!(account, "g-1");
    assert!(prompt.contains("<diff>") && prompt.contains("let x = 1;") && prompt.contains(RISKY_FILE), "{prompt}");
}

#[tokio::test]
async fn a_claude_reviewer_bound_to_a_google_sub_satisfies_the_gate() {
    let rig = Rig::new("gr-claude", "g-1", &[("sub_reviewer", rule(Some("max-1"), Some("opus")))]);
    let host = FakeHost::new(&[Ok("NO FINDINGS")]);
    let ok = rig.finish(&host).await.unwrap();
    assert!(ok.contains("Finish accepted"), "{ok}");
    let seen = host.seen.lock().unwrap();
    // The rule's account and model run the review, not the Google sub's own account.
    assert_eq!((seen[0].0.as_str(), seen[0].1.as_str()), ("max-1", "opus"), "{seen:?}");
}

#[tokio::test]
async fn a_claude_sub_never_reaches_the_host_and_keeps_its_own_refusal() {
    let rig = Rig::new("gr-cl-sub", "max-1", &[]);
    let host = FakeHost::new(&[]);
    let e = rig.finish(&host).await.unwrap_err();
    assert!(e.contains("Agent tool") && e.contains("risky code"), "{e}");
    assert_eq!(host.runs(), 0);
}

#[tokio::test]
async fn agys_own_subagent_tool_is_not_a_review() {
    let rig = Rig::new("gr-agy", "g-1", &[]);
    // `invoke_subagent` runs out of sight and never returns a result to the client
    // (docs/architecture/harness-adapter.md, Round G0b-rest row 5), so a call to it proves nothing.
    rig.append(&[
        json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "agy-1", "name": "invoke_subagent", "input": {"Prompt": "review"}}]}}),
        json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "agy-1", "is_error": false, "content": "done"}]}}),
    ]);
    assert!(crate::daemon::subchats::facts::review_gap(&rig.transcript, None).is_some());
    let host = FakeHost::new(&[Err("no run")]);
    assert!(rig.finish(&host).await.is_err());
    assert_eq!(host.runs(), 1, "the daemon still ran its own review");
}

#[tokio::test]
async fn a_sub_whose_fixes_keep_earning_reviews_stops_at_the_cap() {
    let rig = Rig::new("gr-cap", "g-1", &[]);
    for n in 1..=MAX_RUNS {
        record_run(&rig.transcript, n, &[RISKY_FILE.to_string()], "1. x").unwrap();
    }
    // A new risky file after the last review is a material edit: the review no longer stands.
    let file = rig.root.join("src-tauri/src/daemon/subchats/b.rs");
    std::fs::write(&file, "fn b() {}\n").unwrap();
    test_repo::git(&rig.root, &["add", "src-tauri/src/daemon/subchats/b.rs"]);
    test_repo::git(&rig.root, &["commit", "-q", "-m", "b"]);
    rig.append(&[json!({"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "w2", "name": "Write", "input": {"file_path": file.to_string_lossy(), "content": "fn b() {}\n"}}]}}),
        json!({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "w2", "is_error": false, "content": "ok"}]}})]);
    let host = FakeHost::new(&[]);
    let e = rig.finish(&host).await.unwrap_err();
    assert!(e.contains("already ran") && e.contains("main chat"), "{e}");
    assert_eq!(host.runs(), 0);
}

#[tokio::test]
async fn an_api_credit_account_cannot_review() {
    let rig = Rig::new("gr-credit", "credit", &[]);
    let host = FakeHost::new(&[]);
    // The sub's own account is no reviewer account, so nothing runs.
    let r = route_reviewer(&rig.st, &rig.root, Some("credit"), &accounts());
    assert!(r.err().is_some_and(|e| e.contains("cannot run a reviewer")));
    assert_eq!(host.runs(), 0);
}

#[test]
fn a_google_reviewer_has_no_conductor_tool_and_reads_one_user_line() {
    let argv = super::super::harness_review_live::shim_argv("sid", "gemini-4-hydrogen", "low", "sys");
    assert_eq!(argv[0], "--acp-shim");
    assert!(!argv.iter().any(|a| a == "--mcp-config"), "no MCP config means no cc_conductor tool: {argv:?}");
    let line = super::super::harness_review_live::user_line("the diff");
    let parsed: Value = serde_json::from_str(line.trim()).unwrap();
    assert_eq!(crate::harness::shim::user_line_text(&parsed).as_deref(), Some("the diff"));
    assert!(line.ends_with('\n') && line.matches('\n').count() == 1);
}

#[test]
fn a_long_diff_is_cut_and_says_so() {
    let diff = "x".repeat(MAX_DIFF_CHARS + 10);
    let p = build_prompt(&["a.rs".to_string()], &diff);
    assert!(p.contains("is cut after") && !p.contains(&"x".repeat(MAX_DIFF_CHARS + 1)));
}

#[test]
fn a_record_survives_a_transcript_that_stops_mid_line() {
    let dir = tempfile::tempdir().unwrap();
    let t = dir.path().join("t.jsonl");
    std::fs::write(&t, "{\"type\":\"assist").unwrap();
    record_run(&t, 1, &["a.rs".to_string()], "NO FINDINGS").unwrap();
    assert_eq!(runs_so_far(&t), 1);
}
