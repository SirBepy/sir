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
/// becomes the fake agent (the same trick as `harness::shim::tests`).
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
}
