//! Identity/re-auth surfaces: the terminal's own identity, an account's live
//! identity + drift status (Settings > Accounts), and the re-auth action that
//! fixes drift without touching the account record.

use crate::accounts::{drift, identity, login_step, store as accounts_store, OauthAccountInfo};
use crate::settings::paths;
use serde::Serialize;

/// The terminal's observed identity (`~/.claude.json`, HOME dir, not inside
/// `~/.claude`). Read-only - the terminal is never an app account.
#[tauri::command]
pub async fn get_terminal_identity() -> Option<OauthAccountInfo> {
    let home = dirs::home_dir()?;
    crate::accounts::terminal_identity(&home)
}

/// The Settings > Accounts identity surface (multi-account milestone 07):
/// the profile dir's LIVE `oauthAccount` (may differ from the registry
/// record if someone ran `/login` again since onboarding), the CLI token's
/// expiry, whether a web cookie is currently saved, and a drift flag/message
/// reusing `accounts::drift`'s comparison. All reads, never writes.
#[derive(Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct AccountIdentity {
    pub oauth_account: Option<OauthAccountInfo>,
    pub token_expires_at: Option<i64>,
    pub refresh_token_expires_at: Option<i64>,
    pub has_cookie: bool,
    pub drift: bool,
    pub drift_message: Option<String>,
}

#[tauri::command]
pub async fn get_account_identity(account_id: String) -> Result<AccountIdentity, String> {
    let accounts_path = paths::accounts_file().map_err(|e| e.to_string())?;
    let accounts = accounts_store::load(&accounts_path);
    let account = accounts
        .iter()
        .find(|a| a.id == account_id)
        .ok_or_else(|| format!("no account with id {account_id}"))?;

    let oauth_account = identity::read_oauth_account(&account.config_dir);
    let token_expires_at = identity::read_token_expiry(&account.config_dir);
    let refresh_token_expires_at = identity::read_refresh_token_expires_at(&account.config_dir);
    // An endpoint account has no OAuth login to drift from.
    let (is_drift, drift_message) = match drift::compare(account, oauth_account.as_ref(), token_expires_at.is_some()) {
        _ if account.is_endpoint() || account.is_harness() => (false, None),
        Ok(()) => (false, None),
        Err(e) => (true, Some(e.to_string())),
    };
    let session_file = paths::account_session_file(&account.id).map_err(|e| e.to_string())?;
    let has_cookie = crate::auth::session::load(&session_file).is_some();

    Ok(AccountIdentity {
        oauth_account,
        token_expires_at,
        refresh_token_expires_at,
        has_cookie,
        drift: is_drift,
        drift_message,
    })
}

/// Re-auth: relaunches the same visible `/login` terminal step the wizard
/// uses, targeted at an EXISTING account's `config_dir`. For when the CLI
/// identity has drifted or the token needs a fresh interactive login - the
/// account record, colour, icon, and cookie are untouched.
#[tauri::command]
pub async fn reauth_account(account_id: String) -> Result<(), String> {
    let accounts_path = paths::accounts_file().map_err(|e| e.to_string())?;
    let accounts = accounts_store::load(&accounts_path);
    let account = accounts
        .iter()
        .find(|a| a.id == account_id)
        .ok_or_else(|| format!("no account with id {account_id}"))?;
    // A login written into an endpoint profile would sit beside its provider key.
    if account.is_endpoint() {
        return Err("An endpoint account signs in with its key, not a Claude login".to_string());
    }
    if account.is_harness() {
        return Err("A Google account signs in through agy in a terminal, not a Claude login".to_string());
    }
    login_step::spawn_login_terminal(&account.config_dir, &account.label).map_err(|e| e.to_string())
}
