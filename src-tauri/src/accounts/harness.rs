//! `AccountKind::Harness` accounts: a non-Claude CLI (Google's `agy` today) run
//! under its own login. Read docs/architecture/harness-adapter.md first.
//!
//! The account stores no credential: agy keeps its own sign-in, and Conductor
//! never reads or copies it. `config_dir` is an app-owned folder
//! `<data_dir>/harness/<account id>/` that the shim gets as `CLAUDE_CONFIG_DIR`;
//! its `projects/` is junctioned to `~/.claude/projects`, the only place the
//! transcript readers look.

use super::model::{Account, AccountKind, HarnessConfig};
use super::{profile, store};
use anyhow::{anyhow, Result};
use std::path::{Path, PathBuf};

/// Where an add writes. A parameter struct so tests run against a temp tree.
pub struct HarnessPaths {
    pub home_claude_dir: PathBuf,
    pub accounts_file: PathBuf,
    /// The app data dir; the account's folder is `<data_dir>/harness/<id>`.
    pub data_dir: PathBuf,
    pub chrome_profile_dir: PathBuf,
}

/// `<data_dir>/harness/<id>`: the account's `CLAUDE_CONFIG_DIR`.
pub fn harness_config_dir(data_dir: &Path, account_id: &str) -> PathBuf {
    data_dir.join("harness").join(account_id)
}

/// Creates and persists a Harness account: its config folder with the
/// `projects/` junction, then the registry entry. A failure after the folder
/// exists removes it again (the junction is unlinked, never followed).
pub fn create_harness_account_in(p: &HarnessPaths, id: &str, label: &str, config: HarnessConfig) -> Result<Account> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        // The id becomes a folder name under the data dir.
        return Err(anyhow!("a Harness account id must be letters, digits and dashes"));
    }
    let mut accounts = store::load(&p.accounts_file);
    // Case-insensitive: the folder name is, on Windows and macOS.
    if accounts.iter().any(|a| a.id.eq_ignore_ascii_case(id)) {
        // A failed save below deletes this id's folder, which must never be another account's.
        return Err(anyhow!("an account with id {id} already exists"));
    }
    let config_dir = harness_config_dir(&p.data_dir, id);
    profile::link_projects_only(&p.home_claude_dir, &config_dir).map_err(|e| anyhow!("creating the account folder: {e}"))?;

    let account = Account {
        id: id.to_string(),
        label: label.trim().to_string(),
        colour: "#4285f4".to_string(),
        icon: "google-logo".to_string(),
        config_dir: config_dir.clone(),
        chrome_profile_dir: p.chrome_profile_dir.clone(),
        // Identity strings stay required but meaningless: no claude.ai login or
        // Console org exists for this kind.
        email: String::new(),
        org_uuid: String::new(),
        subscription_tier: String::new(),
        created_at: chrono::Utc::now().to_rfc3339(),
        fleet_eligible: false,
        kind: AccountKind::Harness,
        endpoint: None,
        harness: Some(config),
    };
    accounts.push(account.clone());
    if let Err(e) = store::save(&p.accounts_file, &accounts) {
        let _ = profile::delete_profile_dir(&config_dir);
        return Err(e);
    }
    Ok(account)
}

/// Serializes the read-modify-write of `accounts.json` that [`update_config`] does, so two chats
/// that start together cannot both read the old file and the later write drop the earlier one's flag.
static CONFIG_WRITE: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Applies `change` to the Harness config of account `id` in `file` and saves when it returned
/// true. `Ok(false)` for no such Harness account or a change that reported nothing changed.
pub fn update_config_in(file: &Path, id: &str, change: impl FnOnce(&mut HarnessConfig) -> bool) -> Result<bool> {
    let _write = CONFIG_WRITE.lock().unwrap_or_else(|e| e.into_inner());
    let mut accounts = store::load(file);
    let Some(config) = accounts.iter_mut().find(|a| a.id == id).and_then(|a| a.harness.as_mut()) else {
        return Ok(false);
    };
    if !change(config) {
        return Ok(false);
    }
    store::save(file, &accounts)?;
    Ok(true)
}

/// [`update_config_in`] on the app's own `accounts.json`.
pub fn update_config(id: &str, change: impl FnOnce(&mut HarnessConfig) -> bool) -> Result<bool> {
    update_config_in(&crate::settings::paths::accounts_file()?, id, change)
}

/// Records that the client-code warning for `project_key` was raised. True only for the call that
/// added it, so two chats starting in one project raise one card between them.
pub fn mark_client_warned(id: &str, project_key: &str) -> Result<bool> {
    update_config(id, |c| {
        if c.client_warned.iter().any(|k| k == project_key) {
            return false;
        }
        c.client_warned.push(project_key.to_string());
        true
    })
}

/// Takes `project_key` back out, for a warning whose card could not be raised (it must be
/// tried again on the next spawn rather than lost).
pub fn unmark_client_warned(id: &str, project_key: &str) -> Result<bool> {
    update_config(id, |c| {
        let before = c.client_warned.len();
        c.client_warned.retain(|k| k != project_key);
        c.client_warned.len() != before
    })
}

/// Sets the expired-login flag. True when it changed.
pub fn set_login_expired(id: &str, expired: bool) -> Result<bool> {
    update_config(id, |c| std::mem::replace(&mut c.login_expired, expired) != expired)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::accounts::model::{HarnessModel, HarnessProvider};

    #[test]
    fn the_client_warning_is_recorded_once_per_project_and_survives_a_reload() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        create_harness_account_in(&p, "g1", "Google", config()).unwrap();
        let first = update_config_in(&p.accounts_file, "g1", |c| {
            c.client_warned.push("c:/work/a".into());
            true
        })
        .unwrap();
        assert!(first);
        let back = store::load(&p.accounts_file).remove(0).harness.unwrap();
        assert_eq!(back.client_warned, vec!["c:/work/a".to_string()]);
        // Another account, or a non-Harness one, is never touched.
        assert!(!update_config_in(&p.accounts_file, "nobody", |_| true).unwrap());
    }

    #[test]
    fn a_change_that_reports_nothing_does_not_rewrite_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        create_harness_account_in(&p, "g1", "Google", config()).unwrap();
        let before = std::fs::metadata(&p.accounts_file).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        assert!(!update_config_in(&p.accounts_file, "g1", |_| false).unwrap());
        assert_eq!(std::fs::metadata(&p.accounts_file).unwrap().modified().unwrap(), before);
    }

    fn paths(root: &Path) -> HarnessPaths {
        HarnessPaths {
            home_claude_dir: root.join("home").join(".claude"),
            accounts_file: root.join("data").join("accounts.json"),
            data_dir: root.join("data"),
            chrome_profile_dir: root.join("data").join("chrome").join("g1"),
        }
    }

    fn config() -> HarnessConfig {
        HarnessConfig {
            provider: HarnessProvider::Antigravity,
            models: vec![HarnessModel { id: "gemini-4-hydrogen".into(), label: "Hydrogen".into(), efforts: vec!["low".into(), "high".into()] }],
            default_model: Some("gemini-4-hydrogen".into()),
            tier: Some("free-tier".into()),
            ..Default::default()
        }
    }

    fn transcript_line() -> &'static str {
        "{\"type\":\"user\",\"uuid\":\"u1\",\"parentUuid\":null,\"sessionId\":\"s1\",\"timestamp\":\"2026-12-19T10:00:00Z\",\"message\":{\"role\":\"user\",\"content\":\"hello\"}}\n"
    }

    #[test]
    fn a_harness_account_is_saved_with_its_own_folder_and_loads_back() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        let a = create_harness_account_in(&p, "g1", " Google ", config()).unwrap();
        assert!(a.is_harness());
        assert_eq!(a.label, "Google");
        assert_eq!(a.config_dir, dir.path().join("data").join("harness").join("g1"));
        let back = store::load(&p.accounts_file);
        assert_eq!(back, vec![a]);
        assert_eq!(back[0].harness.as_ref().unwrap().default_model.as_deref(), Some("gemini-4-hydrogen"));
    }

    #[test]
    fn a_transcript_written_under_the_account_folder_is_found_by_the_readers() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        let a = create_harness_account_in(&p, "g1", "Google", config()).unwrap();
        // What the shim does: write under `<CLAUDE_CONFIG_DIR>/projects/<slug>/<session>.jsonl`.
        let slug = crate::tokens::encode_cwd_as_project_dir(Path::new("C:/proj"));
        let sub = a.config_dir.join("projects").join(&slug);
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join("s1.jsonl"), transcript_line()).unwrap();

        // The readers look only in `<home>/.claude/projects` (`tokens/walker.rs`, `chat/history.rs`).
        let projects = p.home_claude_dir.join("projects");
        let found = crate::chat::history::locate_transcript_in(&projects, "s1", Some("C:/proj")).unwrap();
        assert_eq!(found, projects.join(&slug).join("s1.jsonl"));
        let events = crate::chat::history::replay(&found).unwrap();
        assert!(!events.is_empty(), "history reads the shim's transcript");
        // Same answer when the cwd is unknown (the History view's scan).
        assert!(crate::chat::history::locate_transcript_in(&projects, "s1", None).is_ok());
    }

    #[test]
    fn only_projects_is_linked_not_skills_or_settings() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        let a = create_harness_account_in(&p, "g1", "Google", config()).unwrap();
        let mut names: Vec<String> =
            std::fs::read_dir(&a.config_dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, vec!["projects".to_string()]);
    }

    #[test]
    fn removing_the_account_folder_never_touches_the_shared_transcripts() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        let a = create_harness_account_in(&p, "g1", "Google", config()).unwrap();
        let shared = p.home_claude_dir.join("projects").join("keep");
        std::fs::create_dir_all(&shared).unwrap();
        std::fs::write(shared.join("x.jsonl"), "{}").unwrap();
        profile::delete_profile_dir(&a.config_dir).unwrap();
        assert!(!a.config_dir.exists());
        assert!(shared.join("x.jsonl").exists());
    }

    #[test]
    fn the_cookie_poll_never_picks_up_a_harness_account() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        let a = create_harness_account_in(&p, "g1", "Google", config()).unwrap();
        // Even a stray cookie file under its id must not put it on the claude.ai poll path.
        let _data = crate::daemon::subchats::TempDataDir::new();
        let file = crate::settings::paths::account_session_file(&a.id).unwrap();
        crate::auth::session::save(&file, "sk-ant-test").unwrap();
        assert!(crate::auth::session::load(&file).is_some());
        assert!(!crate::scheduler::account_has_cookie(&a));
        let mut sub = a.clone();
        sub.kind = AccountKind::Subscription;
        assert!(crate::scheduler::account_has_cookie(&sub), "the same file does count for a Claude account");
    }

    /// A Google account adds nothing to what an app or a peer reads of a chat:
    /// an older Mac decodes the whole `Vec<Instance>` all or nothing, so a new
    /// field or variant would blank its chat list.
    #[test]
    fn a_google_account_adds_no_field_or_variant_to_a_chat_row() {
        use crate::daemon::session::new_session_map;
        use crate::daemon::settings_cache::SettingsCache;
        use crate::daemon::state::DaemonState;
        use crate::sessions::kinds::InstanceKind;
        use crate::types::{EndReason, Settings};

        // Exhaustive matches without a wildcard: a new variant stops this compiling.
        for k in [InstanceKind::Automated, InstanceKind::External, InstanceKind::Interactive] {
            match k {
                InstanceKind::Automated | InstanceKind::External | InstanceKind::Interactive => {}
            }
        }
        for r in [EndReason::HookSessionEnd, EndReason::ProcessGone, EndReason::ChildExit, EndReason::Manual, EndReason::Moved] {
            match r {
                EndReason::HookSessionEnd | EndReason::ProcessGone | EndReason::ChildExit | EndReason::Manual | EndReason::Moved => {}
            }
        }

        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        st.registry.upsert_interactive("c", Path::new("C:/work/a"), "p", "2026-12-19T00:00:00Z");
        let row = serde_json::to_value(st.registry.get("c").unwrap()).unwrap();
        let mut keys: Vec<String> = row.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys.join(","), EXPECTED_INSTANCE_KEYS);
    }

    const EXPECTED_INSTANCE_KEYS: &str = "account_id,auto_frozen,autopilot,awaiting,busy,channel_epoch,closing,cwd,effort,end_reason,ended_at,frozen,held_count,hidden_at,idle_frozen,is_remote,jarvis,kind,local_task_running,machine,model,name,pid,pinned_to_sidebar,plan_line,progress,project_id,rate_limit_refused,rate_limited_resets_at,rate_limited_type,reconnecting,session_id,started_at,sub_kind,subchat_finished,subchat_moving,subchat_of,successor_of,transcript_path,turning_main,worker_of";

    #[test]
    fn a_second_account_with_the_same_id_is_refused_and_the_first_keeps_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        let a = create_harness_account_in(&p, "g1", "Google", config()).unwrap();
        assert!(create_harness_account_in(&p, "g1", "Again", config()).is_err());
        assert!(create_harness_account_in(&p, "G1", "Shouting", config()).is_err());
        assert!(a.config_dir.exists());
        assert_eq!(store::load(&p.accounts_file).len(), 1);
    }

    #[test]
    fn an_id_that_is_not_a_plain_name_is_refused_before_anything_is_made() {
        let dir = tempfile::tempdir().unwrap();
        let p = paths(dir.path());
        for bad in ["", "../x", "a/b", "a b"] {
            assert!(create_harness_account_in(&p, bad, "Google", config()).is_err(), "{bad}");
        }
        assert!(!dir.path().join("data").exists());
    }
}
