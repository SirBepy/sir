//! Desktop IPC for the Google (Antigravity) account: add and remove. Read
//! docs/architecture/harness-adapter.md first.
//!
//! Desktop-only commands like `ipc::endpoint`: there is no daemon method and no
//! `TRANSPORT_TABLE` row, so a phone or a peer machine can never add one. Adding
//! starts `agy acp` once in a scratch folder, reads the models and efforts the
//! account itself reports (never a list of ours), and saves one `Harness`
//! account. `agy` keeps its own login; nothing here reads or stores a credential.

use crate::accounts::codex_home::codex_home_dir;
use crate::accounts::harness::{create_harness_account_in, HarnessPaths};
use crate::chat_core::drivers::codex::{self, AppServerClient, ChatGptAccount, CodexError, CodexErrorKind, CodexModel, Timeouts as CodexTimeouts};
use crate::accounts::model::{Account, HarnessConfig, HarnessModel, HarnessProvider};
use crate::accounts::{profile, store};
use crate::harness::acp::wire::{PermissionOutcome, SessionSetup};
use crate::harness::acp::{AcpClient, AcpError, AcpErrorKind, PermissionFuture, PermissionHandler, Timeouts};
use crate::harness::shim::error_text;
use crate::settings::paths;
use crate::state::AppState;
use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, State};

/// What an add says when nobody is signed in to `agy`.
pub const SIGN_IN_FIRST: &str = "Run `agy` in a terminal and sign in with your Google account, then add it again.";
/// What a second add says: one Google account per machine.
pub const ALREADY_ADDED: &str = "A Google account is already added. Remove it first to add another.";

/// The account's own model and effort lists, read from `session/new`'s
/// `configOptions` (`model` and `thought_level`). The default is the first model,
/// preferring one whose id names Neon; no model id is hardcoded here.
pub fn config_from_setup(setup: &SessionSetup) -> Result<HarnessConfig, String> {
    let model_opt = setup.config_option("model").ok_or("Antigravity did not list any models for this account.")?;
    let efforts: Vec<String> = setup
        .config_option("thought_level")
        .map(|o| o.choices().into_iter().map(|c| c.value).collect())
        .unwrap_or_default();
    let models: Vec<HarnessModel> = model_opt
        .choices()
        .into_iter()
        .map(|c| HarnessModel {
            label: if c.name.trim().is_empty() { c.value.clone() } else { c.name.clone() },
            id: c.value,
            efforts: efforts.clone(),
        })
        .collect();
    if models.is_empty() {
        return Err("Antigravity did not list any models for this account.".into());
    }
    let default_model = models
        .iter()
        .find(|m| m.id.to_lowercase().contains("neon"))
        .or_else(|| models.first())
        .map(|m| m.id.clone());
    let tier = setup
        .meta
        .get("antigravity")
        .and_then(|a| a.get("tier"))
        .and_then(|t| t.as_str())
        .filter(|t| !t.is_empty())
        .map(str::to_string);
    Ok(HarnessConfig { models, default_model, tier, ..HarnessConfig::default() })
}

fn add_error_text(e: &AcpError) -> String {
    match e.kind {
        AcpErrorKind::AuthRequired => SIGN_IN_FIRST.to_string(),
        _ => error_text(e),
    }
}

/// Starts the agent from `cmd` (ready-built: the caller owns argv, env and cwd),
/// runs `initialize` and `session/new`, and reads the account's config from the
/// answer. Every permission request is declined: nothing here runs a tool.
pub async fn probe_account(cmd: tokio::process::Command, cwd: &Path, timeouts: Timeouts) -> Result<HarnessConfig, String> {
    let handler: PermissionHandler = Arc::new(|_| -> PermissionFuture { Box::pin(async { PermissionOutcome::Cancelled }) });
    let (client, _updates) = AcpClient::spawn(cmd, handler, timeouts)
        .map_err(|e| format!("Could not start Antigravity (agy): {e}. Is it installed?"))?;
    let outcome = async {
        client.initialize().await.map_err(|e| add_error_text(&e))?;
        let setup = client.new_session(&cwd.to_string_lossy(), &[], None).await.map_err(|e| add_error_text(&e))?;
        config_from_setup(&setup)
    }
    .await;
    client.kill().await;
    outcome
}

/// Saves the one Google account. A second add is refused before anything is made.
pub fn save_google_account(p: &HarnessPaths, config: HarnessConfig) -> Result<Account, String> {
    if store::load(&p.accounts_file).iter().any(is_google) {
        return Err(ALREADY_ADDED.to_string());
    }
    let id = uuid::Uuid::new_v4().to_string();
    create_harness_account_in(p, &id, "Google", config).map_err(|e| format!("{e:#}"))
}

/// Drops the Google account: its folder first (the junction is unlinked, the shared
/// transcripts are never touched), then the registry row, so a locked folder keeps
/// the account visible instead of leaving a row-less folder behind.
pub fn remove_google_in(accounts_file: &Path) -> Result<(), String> {
    remove_harness_in(accounts_file, is_google, "No Google account to remove.")
}

/// Drops the ChatGPT (Codex) account, the same way. Its folder, `codex-home` with the login file
/// Codex wrote there, goes with it (never opened), so a re-add signs in again; the user's own
/// `~/.codex` is not touched.
pub fn remove_codex_in(accounts_file: &Path) -> Result<(), String> {
    remove_harness_in(accounts_file, is_codex, "No ChatGPT account to remove.")
}

/// A Google account is the Harness account that drives `agy`; a Codex one is told apart by its
/// provider, so removing one never takes the other.
fn is_google(a: &Account) -> bool {
    a.is_harness() && a.harness.as_ref().map_or(true, |h| h.provider != HarnessProvider::Codex)
}

fn is_codex(a: &Account) -> bool {
    a.is_harness() && a.harness.as_ref().is_some_and(|h| h.provider == HarnessProvider::Codex)
}

fn remove_harness_in(accounts_file: &Path, which: fn(&Account) -> bool, none: &str) -> Result<(), String> {
    let mut accounts = store::load(accounts_file);
    let idx = accounts.iter().position(which).ok_or(none)?;
    profile::delete_profile_dir(&accounts[idx].config_dir)
        .map_err(|e| format!("could not delete the account folder {}: {e}", accounts[idx].config_dir.display()))?;
    accounts.remove(idx);
    store::save(accounts_file, &accounts).map_err(|e| format!("{e:#}"))
}

fn google_paths(id_hint: &str) -> Result<HarnessPaths, String> {
    let home = dirs::home_dir().ok_or("could not resolve the home folder")?;
    Ok(HarnessPaths {
        home_claude_dir: home.join(".claude"),
        accounts_file: paths::accounts_file().map_err(|e| e.to_string())?,
        data_dir: paths::data_dir().map_err(|e| e.to_string())?,
        chrome_profile_dir: paths::account_chrome_profile_dir(id_hint).map_err(|e| e.to_string())?,
    })
}

/// Whether the `agy` program is on this machine: the Settings row to add a Google
/// account is drawn only when it is.
#[tauri::command]
pub async fn harness_agy_installed() -> bool {
    crate::util::agy_bin::resolve().is_ok()
}

/// Adds the Google account: one `agy acp` run in a scratch folder, the subscription
/// guard first (so a metered variable or setting refuses before agy starts).
#[tauri::command]
pub async fn harness_add_google(state: State<'_, AppState>, app: AppHandle) -> Result<Account, String> {
    let account = add_google_in(&google_paths("google")?).await?;
    super::api_credit::emit_settings_changed(&state, &app);
    Ok(account)
}

/// The whole add, minus the window events: the command above and the billed live
/// check (`tests::live`) both run exactly this.
pub async fn add_google_in(paths: &HarnessPaths) -> Result<Account, String> {
    if store::load(&paths.accounts_file).iter().any(is_google) {
        return Err(ALREADY_ADDED.to_string());
    }
    let bin = crate::util::agy_bin::resolve().map_err(|_| "Antigravity (agy) is not installed.".to_string())?;
    let scratch = paths.data_dir.join("harness").join("probe");
    std::fs::create_dir_all(&scratch).map_err(|e| format!("could not make the scratch folder: {e}"))?;
    let ambient = std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()));
    let child_env = crate::chat::billing::harness_child_env(ambient, &[]);
    let home = dirs::home_dir().unwrap_or_default();
    crate::chat::billing::guard_before_spawn(&home, &scratch, &child_env)?;
    let mut std_cmd = crate::chat::billing::agent_command(&bin, &["acp"], &child_env);
    std_cmd.current_dir(&scratch);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        std_cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let config = probe_account(tokio::process::Command::from(std_cmd), &scratch, Timeouts::default()).await?;
    save_google_account(paths, config)
}

/// Removes the Google account (not `agy`'s own login, which is `agy`'s).
#[tauri::command]
pub async fn harness_remove_google(state: State<'_, AppState>, app: AppHandle) -> Result<(), String> {
    let file = paths::accounts_file().map_err(|e| e.to_string())?;
    remove_google_in(&file)?;
    super::api_credit::emit_settings_changed(&state, &app);
    Ok(())
}

/// Whether the Codex program is on this machine (`CC_CODEX_BIN`, the PATH, npm's and nvm's
/// folders): the Settings row to add a ChatGPT account is the dim "coming later" one until it is.
#[tauri::command]
pub async fn harness_codex_installed() -> bool {
    crate::util::codex_bin::resolve().is_ok()
}

/// What a second ChatGPT add says: one per machine.
pub const CODEX_ALREADY_ADDED: &str = "A ChatGPT account is already added. Remove it first to add another.";

/// The account's id, fixed so its Codex folder is the same one across a failed add and a retry:
/// a sign-in made in it between the two is kept.
const CODEX_ACCOUNT_ID: &str = "codex";

/// What an add says when Codex has no ChatGPT sign-in in the account's folder.
fn codex_add_error_text(e: &CodexError, home: &Path) -> String {
    match e.kind {
        CodexErrorKind::Auth => format!(
            "{} Sign in with ChatGPT first: set CODEX_HOME to {} and run `codex login`, then add the account again.",
            e.message,
            home.display()
        ),
        _ => e.message.clone(),
    }
}

/// Starts `codex app-server` from `cmd` (ready-built and guarded: the caller owns argv, env and
/// cwd), runs `initialize`, `account/read` and `model/list`, and returns the ChatGPT account it
/// names with the models it offers. Nothing else is asked: no thread starts, so nothing runs and
/// nothing bills. A model list that cannot be read is empty, not an error: the add still works and
/// the usage poll fills the list in on its next read.
pub async fn probe_codex_account(cmd: tokio::process::Command, timeouts: CodexTimeouts) -> Result<(ChatGptAccount, Vec<CodexModel>), CodexError> {
    let (client, _notes) = AppServerClient::spawn(cmd, codex::decline_all(), timeouts)
        .map_err(|e| CodexError::other(format!("Could not start Codex: {e}. Is it installed?")))?;
    let outcome = async {
        client.initialize().await?;
        let account = client.account_read().await?;
        let models = client.model_list().await.unwrap_or_default();
        Ok((account, models))
    }
    .await;
    client.kill().await;
    outcome
}

/// Saves the one ChatGPT account (the plan Codex reports is its tier, the models it offers are
/// its model list).
pub fn save_codex_account(p: &HarnessPaths, plan: Option<String>, models: &[CodexModel]) -> Result<Account, String> {
    if store::load(&p.accounts_file).iter().any(is_codex) {
        return Err(CODEX_ALREADY_ADDED.to_string());
    }
    let mut config = HarnessConfig { provider: HarnessProvider::Codex, tier: plan, ..HarnessConfig::default() };
    crate::daemon::provider_usage::codex::apply_models(&mut config, models);
    create_harness_account_in(p, CODEX_ACCOUNT_ID, "ChatGPT", config).map_err(|e| format!("{e:#}"))
}

/// How long the browser sign-in may take before the add gives up and ends `codex login`.
const CODEX_LOGIN_WAIT: std::time::Duration = std::time::Duration::from_secs(300);

/// Runs `codex login` (the command is ready-built and guarded by the caller) until it exits: the
/// program opens the browser itself and writes the login into the account's own folder, which
/// Conductor never opens. Ends the process tree if the wait runs out. An exit with a failure is
/// the program's own last words.
pub async fn run_codex_login(mut cmd: tokio::process::Command, wait: std::time::Duration) -> Result<(), String> {
    use std::process::Stdio;
    use tokio::io::AsyncReadExt;
    cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::piped()).kill_on_drop(true);
    let mut child = cmd.spawn().map_err(|e| format!("Could not start Codex: {e}. Is it installed?"))?;
    let mut stderr = child.stderr.take();
    let reader = async move {
        let mut text = String::new();
        if let Some(s) = stderr.as_mut() {
            let mut bytes = Vec::new();
            let _ = s.read_to_end(&mut bytes).await;
            text = String::from_utf8_lossy(&bytes).into_owned();
        }
        text
    };
    let reader = tokio::spawn(reader);
    match tokio::time::timeout(wait, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => {
            let said = reader.await.unwrap_or_default();
            let last = said.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim().to_string();
            Err(format!("ChatGPT sign-in did not finish ({status}){}", if last.is_empty() { String::new() } else { format!(": {last}") }))
        }
        Ok(Err(e)) => Err(format!("ChatGPT sign-in failed: {e}")),
        Err(_) => {
            crate::util::kill::kill_child_tree(&mut child).await;
            Err("ChatGPT sign-in was not finished in time. Press Add again and approve it in the browser window that opens.".to_string())
        }
    }
}

/// The add with the commands left to the caller (`make_cmd` and `make_login` get the account's
/// config dir and a scratch working folder): the production add and the tests run exactly this.
/// A sign-in that is missing starts `make_login`'s command once (the browser flow) and asks again;
/// with no `make_login` the refusal is the add's error, naming how to sign in by hand.
pub async fn add_codex_signing_in_with(
    paths: &HarnessPaths,
    timeouts: CodexTimeouts,
    mut make_cmd: impl FnMut(&Path, &Path) -> Result<tokio::process::Command, String> + Send,
    mut make_login: Option<&mut (dyn FnMut(&Path, &Path) -> Result<tokio::process::Command, String> + Send)>,
    login_wait: std::time::Duration,
) -> Result<Account, String> {
    if store::load(&paths.accounts_file).iter().any(is_codex) {
        return Err(CODEX_ALREADY_ADDED.to_string());
    }
    let config_dir = crate::accounts::harness::harness_config_dir(&paths.data_dir, CODEX_ACCOUNT_ID);
    let scratch = paths.data_dir.join("harness").join("probe-codex");
    std::fs::create_dir_all(&scratch).map_err(|e| format!("could not make the scratch folder: {e}"))?;
    let cmd = make_cmd(&config_dir, &scratch)?;
    let first = probe_codex_account(cmd, timeouts).await;
    let outcome = match (first, make_login.as_mut()) {
        (Err(e), Some(login)) if e.kind == CodexErrorKind::Auth => {
            run_codex_login(login(&config_dir, &scratch)?, login_wait).await?;
            let again = make_cmd(&config_dir, &scratch)?;
            probe_codex_account(again, timeouts).await
        }
        (other, _) => other,
    };
    let (account, models) = outcome.map_err(|e| codex_add_error_text(&e, &codex_home_dir(&config_dir)))?;
    save_codex_account(paths, account.plan, &models)
}

/// The add without a sign-in step: a missing sign-in is the error, with the manual way.
pub async fn add_codex_with(
    paths: &HarnessPaths,
    timeouts: CodexTimeouts,
    make_cmd: impl FnOnce(&Path, &Path) -> Result<tokio::process::Command, String> + Send,
) -> Result<Account, String> {
    let mut once = Some(make_cmd);
    add_codex_signing_in_with(paths, timeouts, move |c, s| (once.take().expect("one probe only"))(c, s), None, CODEX_LOGIN_WAIT).await
}

/// The whole add on this machine: the locator, then the billing guard on exactly the env and
/// files each child gets, before `codex` starts. When nobody is signed in to ChatGPT in the
/// account's folder it runs `codex login` there (the browser opens) and probes again.
pub async fn add_codex_in(paths: &HarnessPaths) -> Result<Account, String> {
    let bin = crate::util::codex_bin::resolve().map_err(|_| "Codex is not installed.".to_string())?;
    let ambient = || std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()));
    let mut login = |config_dir: &Path, scratch: &Path| crate::chat_core::drivers::codex::guarded_login_command(&bin, config_dir, scratch, ambient());
    add_codex_signing_in_with(
        paths,
        CodexTimeouts::default(),
        |config_dir, scratch| crate::chat_core::drivers::codex::guarded_command(&bin, config_dir, scratch, ambient()),
        Some(&mut login),
        CODEX_LOGIN_WAIT,
    )
    .await
}

/// Adds the ChatGPT account: one `codex app-server` run that only reads who is signed in, under
/// the account's own `CODEX_HOME`, refused unless that sign-in is ChatGPT's. Not signed in yet:
/// `codex login` opens the browser for it first.
#[tauri::command]
pub async fn harness_add_codex(state: State<'_, AppState>, app: AppHandle) -> Result<Account, String> {
    let account = add_codex_in(&google_paths(CODEX_ACCOUNT_ID)?).await?;
    super::api_credit::emit_settings_changed(&state, &app);
    Ok(account)
}

/// Removes the ChatGPT account and its own `codex-home` login (not the user's `~/.codex`).
#[tauri::command]
pub async fn harness_remove_codex(state: State<'_, AppState>, app: AppHandle) -> Result<(), String> {
    let file = paths::accounts_file().map_err(|e| e.to_string())?;
    remove_codex_in(&file)?;
    super::api_credit::emit_settings_changed(&state, &app);
    Ok(())
}

#[cfg(test)]
mod tests;
