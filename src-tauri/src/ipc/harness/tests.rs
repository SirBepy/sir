//! The Google account add and remove: the account's own lists become the
//! config, a second add is refused, and the probe runs against the scenario
//! fake agent (the lib test binary re-run into `fake_agent_child`), so no
//! `agy`, Node or network is needed.

use super::*;
use crate::harness::acp::wire::SessionSetup;
use crate::harness::entry::FAKE_SCENARIO_ENV;
use serde_json::{json, Value};
use std::time::Duration;

/// Not a test of its own: `probe` re-runs the lib test binary into this and it
/// becomes the fake agent (the same trick as `chat_core::drivers::acp::open_tests`).
#[test]
fn fake_agent_child() {
    if let Ok(path) = std::env::var(FAKE_SCENARIO_ENV) {
        println!();
        std::process::exit(crate::harness::fake_agent::run(&path));
    }
}

fn setup(models: &[(&str, &str)], efforts: &[&str], tier: Option<&str>) -> SessionSetup {
    let opts = |items: Vec<Value>| Value::Array(items);
    let mut config = vec![json!({"id": "model", "name": "Model", "category": "model", "currentValue": models.first().map(|m| m.0).unwrap_or(""),
        "options": opts(models.iter().map(|(v, n)| json!({"value": v, "name": n})).collect())})];
    if !efforts.is_empty() {
        config.push(json!({"id": "thought_level", "name": "Thought", "category": "thought_level", "currentValue": efforts[0],
            "options": opts(efforts.iter().map(|e| json!({"value": e, "name": e})).collect())}));
    }
    let mut v = json!({"sessionId": "s", "configOptions": config});
    if let Some(t) = tier {
        v["_meta"] = json!({"antigravity": {"tier": t}});
    }
    serde_json::from_value(v).unwrap()
}

#[test]
fn the_account_lists_become_the_models_and_efforts_with_nothing_of_ours() {
    let s = setup(&[("fake-a", "Fake A"), ("fake-b", "Fake B")], &["low", "high"], Some("free-tier"));
    let c = config_from_setup(&s).unwrap();
    assert_eq!(c.models.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(), ["fake-a", "fake-b"]);
    assert_eq!(c.models[1].label, "Fake B");
    assert_eq!(c.models[0].efforts, ["low", "high"]);
    assert_eq!(c.default_model.as_deref(), Some("fake-a"), "the first model when none names Neon");
    assert_eq!(c.tier.as_deref(), Some("free-tier"));
}

#[test]
fn the_default_prefers_a_model_whose_id_names_neon() {
    let s = setup(&[("gemini-4-hydrogen-high", "H"), ("Gemini-4-Neon-High", "N"), ("gemini-4-neon-low", "n")], &["medium"], None);
    let c = config_from_setup(&s).unwrap();
    assert_eq!(c.default_model.as_deref(), Some("Gemini-4-Neon-High"));
    assert_eq!(c.tier, None);
}

#[test]
fn a_missing_effort_option_gives_models_with_no_efforts_and_a_missing_model_list_is_refused() {
    let c = config_from_setup(&setup(&[("m", "")], &[], None)).unwrap();
    assert!(c.models[0].efforts.is_empty());
    assert_eq!(c.models[0].label, "m", "an unnamed choice shows its id");
    assert!(config_from_setup(&setup(&[], &["low"], None)).is_err());
    let bare: SessionSetup = serde_json::from_value(json!({"sessionId": "s", "configOptions": []})).unwrap();
    assert!(config_from_setup(&bare).is_err());
}

fn paths(root: &Path) -> HarnessPaths {
    HarnessPaths {
        home_claude_dir: root.join("home").join(".claude"),
        accounts_file: root.join("data").join("accounts.json"),
        data_dir: root.join("data"),
        chrome_profile_dir: root.join("data").join("chrome").join("g"),
    }
}

fn some_config() -> HarnessConfig {
    config_from_setup(&setup(&[("m-1", "One")], &["low"], None)).unwrap()
}

#[test]
fn a_second_google_account_is_refused_and_the_first_keeps_its_folder() {
    let dir = tempfile::tempdir().unwrap();
    let p = paths(dir.path());
    let a = save_google_account(&p, some_config()).unwrap();
    assert!(a.is_harness());
    assert_eq!(a.label, "Google");
    let err = save_google_account(&p, some_config()).unwrap_err();
    assert_eq!(err, ALREADY_ADDED);
    assert_eq!(store::load(&p.accounts_file).len(), 1);
    assert!(a.config_dir.exists());
}

#[test]
fn removing_drops_the_row_and_folder_and_never_the_shared_transcripts() {
    let dir = tempfile::tempdir().unwrap();
    let p = paths(dir.path());
    let a = save_google_account(&p, some_config()).unwrap();
    let shared = p.home_claude_dir.join("projects").join("keep");
    std::fs::create_dir_all(&shared).unwrap();
    std::fs::write(shared.join("x.jsonl"), "{}").unwrap();
    remove_google_in(&p.accounts_file).unwrap();
    assert!(store::load(&p.accounts_file).is_empty());
    assert!(!a.config_dir.exists());
    assert!(shared.join("x.jsonl").exists());
    assert!(remove_google_in(&p.accounts_file).is_err(), "nothing left to remove");
    // Another add works once the first is gone.
    assert!(save_google_account(&p, some_config()).is_ok());
}

#[test]
fn removing_leaves_a_claude_account_alone() {
    let dir = tempfile::tempdir().unwrap();
    let p = paths(dir.path());
    let g = save_google_account(&p, some_config()).unwrap();
    let mut claude = g.clone();
    claude.id = "claude-1".into();
    claude.kind = crate::accounts::model::AccountKind::Subscription;
    claude.harness = None;
    let mut all = store::load(&p.accounts_file);
    all.insert(0, claude.clone());
    store::save(&p.accounts_file, &all).unwrap();
    remove_google_in(&p.accounts_file).unwrap();
    assert_eq!(store::load(&p.accounts_file), vec![claude]);
}

#[test]
fn removing_a_google_or_a_chatgpt_account_never_takes_the_other() {
    let dir = tempfile::tempdir().unwrap();
    let p = paths(dir.path());
    let g = save_google_account(&p, some_config()).unwrap();
    let mut codex = g.clone();
    codex.id = "codex-1".into();
    codex.label = "ChatGPT".into();
    codex.harness.as_mut().unwrap().provider = crate::accounts::model::HarnessProvider::Codex;
    // Codex first in the file: a remove that took "the first harness account" would take it.
    let mut all = store::load(&p.accounts_file);
    all.insert(0, codex.clone());
    store::save(&p.accounts_file, &all).unwrap();
    // The one-Google-account guard looks at Google accounts only (Codex beside it does not trip it).
    assert_eq!(save_google_account(&p, some_config()).unwrap_err(), ALREADY_ADDED);
    remove_google_in(&p.accounts_file).unwrap();
    assert_eq!(store::load(&p.accounts_file), vec![codex.clone()]);
    assert!(remove_google_in(&p.accounts_file).is_err(), "Codex is not a Google account");
    remove_codex_in(&p.accounts_file).unwrap();
    assert!(store::load(&p.accounts_file).is_empty());
}

fn fake_cmd(scenario: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
    cmd.args(["--exact", "ipc::harness::tests::fake_agent_child", "--nocapture", "--test-threads=1"])
        .env(FAKE_SCENARIO_ENV, scenario);
    cmd
}

fn write_scenario(dir: &Path, steps: Value) -> std::path::PathBuf {
    let path = dir.join("scenario.json");
    std::fs::write(&path, json!({"steps": steps}).to_string()).unwrap();
    path
}

fn quick() -> Timeouts {
    Timeouts { setup: Duration::from_secs(10), cancel: Duration::from_secs(5) }
}

#[tokio::test]
async fn the_probe_reads_the_models_the_fake_account_reports() {
    let dir = tempfile::tempdir().unwrap();
    let cwd = dir.path().join("scratch");
    std::fs::create_dir_all(&cwd).unwrap();
    let scenario = write_scenario(
        dir.path(),
        json!([
            {"expect": "initialize", "reply": {"protocolVersion": 1}},
            {"expect": "session/new", "expect_params": {"cwd": cwd.to_string_lossy(), "mcpServers": []},
             "reply": {"sessionId": "probe-1", "_meta": {"antigravity": {"tier": "fake-tier"}}, "configOptions": [
                {"id": "model", "name": "Model", "category": "model", "currentValue": "fake-neon-x",
                 "options": [{"value": "fake-h", "name": "Fake H"}, {"value": "fake-neon-x", "name": "Fake Neon"}]},
                {"id": "thought_level", "name": "Thought", "category": "thought_level", "currentValue": "low",
                 "options": [{"value": "low", "name": "Low"}, {"value": "xhigh", "name": "XHigh"}]}]}},
        ]),
    );
    let c = tokio::time::timeout(Duration::from_secs(40), probe_account(fake_cmd(&scenario), &cwd, quick()))
        .await
        .expect("the probe hung")
        .unwrap();
    assert_eq!(c.default_model.as_deref(), Some("fake-neon-x"));
    assert_eq!(c.models.len(), 2);
    assert_eq!(c.models[0].efforts, ["low", "xhigh"]);
    assert_eq!(c.tier.as_deref(), Some("fake-tier"));
}

#[tokio::test]
async fn nobody_signed_in_says_to_run_agy_and_sign_in() {
    let dir = tempfile::tempdir().unwrap();
    let scenario = write_scenario(
        dir.path(),
        json!([
            {"expect": "initialize", "reply": {"protocolVersion": 1}},
            {"expect": "session/new", "error": {"code": -32000, "message": "Authentication required"}},
        ]),
    );
    let err = tokio::time::timeout(Duration::from_secs(40), probe_account(fake_cmd(&scenario), dir.path(), quick()))
        .await
        .expect("the probe hung")
        .unwrap_err();
    assert_eq!(err, SIGN_IN_FIRST);
}

#[tokio::test]
async fn a_program_that_will_not_start_names_agy() {
    let cmd = tokio::process::Command::new("cc-no-such-agy-binary-for-the-add-test");
    let err = probe_account(cmd, Path::new("."), quick()).await.unwrap_err();
    assert!(err.contains("agy"), "{err}");
}

// ---- the ChatGPT (Codex) add ----------------------------------------------------------------

/// Not a test of its own: the lib test binary re-run as the fake `codex app-server`.
#[test]
fn fake_codex_child() {
    use crate::chat_core::drivers::codex::fake_server::{run, SCENARIO_ENV};
    if !std::env::args().any(|a| a == "--exact") {
        return;
    }
    if let Ok(path) = std::env::var(SCENARIO_ENV) {
        println!();
        std::process::exit(run(&path));
    }
}

fn fake_codex_cmd(scenario: &Path) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(std::env::current_exe().unwrap());
    cmd.args(["--exact", "ipc::harness::tests::fake_codex_child", "--nocapture", "--test-threads=1"])
        .env(crate::chat_core::drivers::codex::fake_server::SCENARIO_ENV, scenario);
    cmd
}

fn codex_timeouts() -> CodexTimeouts {
    CodexTimeouts { request: Duration::from_secs(10) }
}

fn init_steps() -> Vec<Value> {
    vec![json!({"expect": "initialize", "reply": {"userAgent": "fake"}}), json!({"expect": "initialized"})]
}

fn with_account(mut steps: Vec<Value>, account: Value) -> Value {
    steps.push(json!({"expect": "account/read", "expect_params": {"refreshToken": false},
        "reply": {"account": account, "requiresOpenaiAuth": true}}));
    // A refused sign-in never reaches this step.
    steps.push(json!({"expect": "model/list", "reply": {"data": [
        {"id": "gpt-a", "model": "gpt-a", "displayName": "GPT A", "hidden": false, "isDefault": true,
         "supportedReasoningEfforts": [{"reasoningEffort": "low", "description": ""}, {"reasoningEffort": "high", "description": ""}]},
        {"id": "gpt-b", "model": "gpt-b", "displayName": "GPT B", "hidden": false, "isDefault": false,
         "supportedReasoningEfforts": [{"reasoningEffort": "minimal", "description": ""}]},
    ], "nextCursor": null}}));
    json!({"steps": steps})
}

fn write_codex_scenario(dir: &Path, scenario: Value) -> std::path::PathBuf {
    let path = dir.join("codex-scenario.json");
    std::fs::write(&path, scenario.to_string()).unwrap();
    path
}

async fn add_with_account(root: &Path, account: Value) -> Result<Account, String> {
    let p = paths(root);
    let scenario = write_codex_scenario(root, with_account(init_steps(), account));
    tokio::time::timeout(
        Duration::from_secs(40),
        add_codex_with(&p, codex_timeouts(), |config_dir, scratch| {
            // The real add builds this through `guarded_command`; the fake needs no binary path.
            crate::accounts::codex_home::ensure_codex_home(config_dir).map_err(|e| e.to_string())?;
            assert!(scratch.is_dir());
            Ok(fake_codex_cmd(&scenario))
        }),
    )
    .await
    .expect("the add hung")
}

#[tokio::test]
async fn a_chatgpt_sign_in_adds_the_account_with_its_own_folder_colour_and_plan() {
    let dir = tempfile::tempdir().unwrap();
    let a = add_with_account(dir.path(), json!({"type": "chatgpt", "email": "me@x.y", "planType": "plus"})).await.unwrap();
    assert_eq!((a.id.as_str(), a.label.as_str()), ("codex", "ChatGPT"));
    assert_eq!((a.colour.as_str(), a.icon.as_str()), ("#10a37f", "open-ai-logo"));
    let h = a.harness.as_ref().unwrap();
    assert_eq!(h.provider, crate::accounts::model::HarnessProvider::Codex);
    assert_eq!(h.tier.as_deref(), Some("plus"));
    assert_eq!(h.models.iter().map(|m| (m.id.as_str(), m.label.as_str(), m.efforts.clone())).collect::<Vec<_>>(), [
        ("gpt-a", "GPT A", vec!["low".to_string(), "high".to_string()]),
        ("gpt-b", "GPT B", vec!["minimal".to_string()]),
    ], "each model keeps its own effort ladder");
    assert_eq!(h.default_model.as_deref(), Some("gpt-a"), "the model the server marks default");
    assert!(a.config_dir.join("codex-home").join("config.toml").is_file());
    assert_eq!(store::load(&paths(dir.path()).accounts_file), vec![a]);
}

/// A server that cannot list models still adds the account: the usage poll fills the list in.
#[tokio::test]
async fn an_add_whose_model_list_fails_still_saves_the_account_with_no_models() {
    let dir = tempfile::tempdir().unwrap();
    let mut steps = init_steps();
    steps.push(json!({"expect": "account/read", "reply": {"account": {"type": "chatgpt", "planType": "plus"}, "requiresOpenaiAuth": true}}));
    steps.push(json!({"expect": "model/list", "error": {"code": -32603, "message": "no catalog"}}));
    let scenario = write_codex_scenario(dir.path(), json!({"steps": steps}));
    let a = add_codex_with(&paths(dir.path()), codex_timeouts(), |config_dir, _| {
        crate::accounts::codex_home::ensure_codex_home(config_dir).map_err(|e| e.to_string())?;
        Ok(fake_codex_cmd(&scenario))
    })
    .await
    .unwrap();
    let h = a.harness.unwrap();
    assert!(h.models.is_empty() && h.default_model.is_none());
    assert_eq!(h.tier.as_deref(), Some("plus"));
}

#[tokio::test]
async fn an_account_that_is_not_chatgpt_is_refused_and_nothing_is_saved() {
    for (account, said) in [(Value::Null, "not signed in"), (json!({"type": "apiKey"}), "apiKey")] {
        let dir = tempfile::tempdir().unwrap();
        let err = add_with_account(dir.path(), account).await.unwrap_err();
        assert!(err.contains(said), "{err}");
        let home = dir.path().join("data").join("harness").join("codex").join("codex-home");
        assert!(err.contains("CODEX_HOME") && err.contains("codex login") && err.contains(&home.display().to_string()), "{err}");
        assert!(store::load(&paths(dir.path()).accounts_file).is_empty());
        assert!(home.is_dir(), "the folder stays, so a sign-in made in it survives the retry");
    }
}

#[tokio::test]
async fn a_second_chatgpt_add_is_refused_before_codex_starts() {
    let dir = tempfile::tempdir().unwrap();
    add_with_account(dir.path(), json!({"type": "chatgpt"})).await.unwrap();
    let p = paths(dir.path());
    let err = add_codex_with(&p, codex_timeouts(), |_, _| panic!("a second add must not start Codex")).await.unwrap_err();
    assert_eq!(err, CODEX_ALREADY_ADDED);
    assert_eq!(store::load(&p.accounts_file).len(), 1);
}

/// A Google account beside it does not count as the ChatGPT one, and the Google add works as before.
#[tokio::test]
async fn a_google_account_does_not_block_the_chatgpt_add_and_keeps_its_own_colour() {
    let dir = tempfile::tempdir().unwrap();
    let g = save_google_account(&paths(dir.path()), some_config()).unwrap();
    assert_eq!((g.colour.as_str(), g.icon.as_str()), ("#4285f4", "google-logo"));
    let c = add_with_account(dir.path(), json!({"type": "chatgpt", "planType": "pro"})).await.unwrap();
    assert_ne!(g.id, c.id);
    assert_eq!(store::load(&paths(dir.path()).accounts_file).len(), 2);
}

#[tokio::test]
async fn a_codex_that_will_not_start_says_so() {
    let dir = tempfile::tempdir().unwrap();
    let err = add_codex_with(&paths(dir.path()), codex_timeouts(), |_, _| Ok(tokio::process::Command::new("cc-no-such-codex-for-the-add-test")))
        .await
        .unwrap_err();
    assert!(err.contains("Could not start Codex"), "{err}");
}

/// A command the guard refuses is never built, so nothing starts.
#[tokio::test]
async fn a_refusal_from_the_guard_stops_the_add_before_any_process() {
    let dir = tempfile::tempdir().unwrap();
    let err = add_codex_with(&paths(dir.path()), codex_timeouts(), |_, _| Err("refused by the guard".to_string())).await.unwrap_err();
    assert_eq!(err, "refused by the guard");
    assert!(store::load(&paths(dir.path()).accounts_file).is_empty());
}

/// A command that ends with the code the test names, standing in for `codex login`.
fn exits_with(code: i32) -> tokio::process::Command {
    #[cfg(windows)]
    let mut cmd = {
        let mut c = tokio::process::Command::new("cmd");
        c.args(["/d", "/c", &format!("exit {code}")]);
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = tokio::process::Command::new("sh");
        c.args(["-c", &format!("exit {code}")]);
        c
    };
    cmd.kill_on_drop(true);
    cmd
}

fn signed_out_scenario(dir: &Path) -> std::path::PathBuf {
    let mut steps = init_steps();
    steps.push(json!({"expect": "account/read", "reply": {"account": null, "requiresOpenaiAuth": true}}));
    write_codex_scenario(dir, json!({"steps": steps}))
}

/// The one-time sign-in: the first look says nobody is signed in, `codex login` runs once in the
/// account's own folder, and the second look finds ChatGPT and adds the account.
#[tokio::test]
async fn a_missing_sign_in_runs_the_login_once_then_adds_the_account() {
    let dir = tempfile::tempdir().unwrap();
    let signed_out = signed_out_scenario(dir.path());
    let signed_in = dir.path().join("signed-in.json");
    std::fs::write(&signed_in, with_account(init_steps(), json!({"type": "chatgpt", "planType": "plus"})).to_string()).unwrap();
    let (mut probes, mut logins) = (0, 0);
    let mut login = |config_dir: &Path, _: &Path| {
        logins += 1;
        assert!(config_dir.join("codex-home").is_dir(), "the login runs in the account's own folder");
        Ok(exits_with(0))
    };
    let a = add_codex_signing_in_with(
        &paths(dir.path()),
        codex_timeouts(),
        |config_dir, _| {
            probes += 1;
            crate::accounts::codex_home::ensure_codex_home(config_dir).map_err(|e| e.to_string())?;
            Ok(fake_codex_cmd(if probes == 1 { &signed_out } else { &signed_in }))
        },
        Some(&mut login),
        Duration::from_secs(20),
    )
    .await
    .unwrap();
    assert_eq!((probes, logins), (2, 1));
    assert_eq!(a.harness.unwrap().tier.as_deref(), Some("plus"));
}

/// A sign-in the browser flow did not finish is the add's error, and nothing is saved.
#[tokio::test]
async fn a_login_that_fails_stops_the_add_and_saves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let signed_out = signed_out_scenario(dir.path());
    let mut login = |_: &Path, _: &Path| Ok(exits_with(3));
    let err = add_codex_signing_in_with(
        &paths(dir.path()),
        codex_timeouts(),
        |config_dir, _| {
            crate::accounts::codex_home::ensure_codex_home(config_dir).map_err(|e| e.to_string())?;
            Ok(fake_codex_cmd(&signed_out))
        },
        Some(&mut login),
        Duration::from_secs(20),
    )
    .await
    .unwrap_err();
    assert!(err.contains("sign-in did not finish"), "{err}");
    assert!(store::load(&paths(dir.path()).accounts_file).is_empty());
}

/// A sign-in that is already there never starts the login (a retry after a finished sign-in).
#[tokio::test]
async fn a_signed_in_account_never_runs_the_login() {
    let dir = tempfile::tempdir().unwrap();
    let scenario = write_codex_scenario(dir.path(), with_account(init_steps(), json!({"type": "chatgpt"})));
    let mut login = |_: &Path, _: &Path| -> Result<tokio::process::Command, String> { panic!("the login must not start") };
    add_codex_signing_in_with(
        &paths(dir.path()),
        codex_timeouts(),
        |config_dir, _| {
            crate::accounts::codex_home::ensure_codex_home(config_dir).map_err(|e| e.to_string())?;
            Ok(fake_codex_cmd(&scenario))
        },
        Some(&mut login),
        Duration::from_secs(20),
    )
    .await
    .unwrap();
}

/// The billed live check of Slice 1 (round S1g), never part of a normal run:
/// `CC_S1G_DATA_DIR=<folder> cargo test --lib ipc::harness::tests::live -- --ignored --nocapture`.
/// It runs the real add on Joe's own `agy` login into the named folder.
mod live {
    use super::*;

    #[tokio::test]
    #[ignore = "starts the real agy on the signed-in Google login"]
    async fn the_real_add_on_the_real_login() {
        let dir = std::path::PathBuf::from(std::env::var("CC_S1G_DATA_DIR").expect("CC_S1G_DATA_DIR names the rig's data folder"));
        let home = dirs::home_dir().unwrap();
        let paths = HarnessPaths {
            home_claude_dir: home.join(".claude"),
            accounts_file: dir.join("accounts.json"),
            data_dir: dir.clone(),
            chrome_profile_dir: dir.join("chrome-profile"),
        };
        let account = add_google_in(&paths).await.expect("the add");
        let h = account.harness.as_ref().expect("a Harness account");
        println!("S1G added account {} tier={:?} default={:?}", account.id, h.tier, h.default_model);
        for m in &h.models {
            println!("S1G model {} ({}) efforts={:?}", m.id, m.label, m.efforts);
        }
        assert!(add_google_in(&paths).await.is_err(), "a second add is refused");
    }

    /// The real sign-in and add into the folder the Codex live rig reads (`CC_CODEX_LIVE_DATA_DIR`,
    /// its data folder): `codex login` opens the browser, the person approves, the add reads the plan
    /// and models. Never part of a normal run.
    #[tokio::test]
    #[ignore = "starts the real codex login in the browser, on the person's ChatGPT plan"]
    async fn the_real_chatgpt_sign_in_and_add() {
        let dir = std::path::PathBuf::from(std::env::var("CC_CODEX_LIVE_DATA_DIR").expect("CC_CODEX_LIVE_DATA_DIR names the rig's data folder"));
        let paths = HarnessPaths {
            home_claude_dir: dirs::home_dir().unwrap().join(".claude"),
            accounts_file: dir.join("accounts-live-add.json"),
            data_dir: dir.clone(),
            chrome_profile_dir: dir.join("chrome-profile"),
        };
        let account = add_codex_in(&paths).await.expect("the add");
        let h = account.harness.as_ref().expect("a Harness account");
        println!("CODEX-LIVE added account {} plan={:?} default={:?}", account.id, h.tier, h.default_model);
        for m in &h.models {
            println!("CODEX-LIVE model {} ({}) efforts={:?}", m.id, m.label, m.efforts);
        }
    }
}
