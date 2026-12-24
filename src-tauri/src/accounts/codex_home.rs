//! The per-account `CODEX_HOME` of a ChatGPT (Codex) account. Read
//! docs/architecture/harness-adapter.md ("Round C2a") first.
//!
//! Codex keeps its login, its config and its session files in one folder, `~/.codex` by default.
//! A ChatGPT account here gets its own, `<account folder>/codex-home`, so the chat never reads or
//! writes the user's own Codex login or settings, and removing the account removes the login the
//! account made. The folder holds a `config.toml` this module writes, and nothing else of ours:
//! the login file Codex puts there (`auth.json`) is never opened by Conductor.
//!
//! The two settings are what make the folder subscription-only: the login is a file inside the
//! folder (not the OS keychain, which every account would share), and Codex refuses any login but
//! ChatGPT's. The spawn passes the same two on the command line too (`CONFIG_OVERRIDES`), which
//! wins over every config file, so a project's own `.codex/config.toml` cannot undo them.

use std::path::{Path, PathBuf};

/// The folder inside the account's config dir.
pub const HOME_DIR: &str = "codex-home";

/// The key that becomes the `--forced-login-method` flag on a spawn (the `-c` form of it is
/// deprecated in codex 0.180.0) and a `config.toml` line.
pub const FORCED_LOGIN_KEY: &str = "forced_login_method";

/// The settings, as the `config.toml` lines and the command-line settings every `codex` spawn
/// gets (`launch::app_server_args`). An unquoted word is read as a string when it is not TOML,
/// which keeps shell quoting out of the `codex.cmd` launch line.
pub const CONFIG_OVERRIDES: [(&str, &str); 2] = [(FORCED_LOGIN_KEY, "chatgpt"), ("cli_auth_credentials_store", "file")];

/// The account's `CODEX_HOME`.
pub fn codex_home_dir(config_dir: &Path) -> PathBuf {
    config_dir.join(HOME_DIR)
}

/// The text of the account's `config.toml`.
pub fn config_toml() -> String {
    let mut text = String::from("# Written by Conductor for this ChatGPT account; changes are overwritten at every start.\n");
    for (k, v) in CONFIG_OVERRIDES {
        text.push_str(&format!("{k} = \"{v}\"\n"));
    }
    text
}

/// Makes the folder and (re)writes its `config.toml`, so a start always runs under the two
/// settings whatever an earlier edit left. Returns the folder.
pub fn ensure_codex_home(config_dir: &Path) -> std::io::Result<PathBuf> {
    let home = codex_home_dir(config_dir);
    std::fs::create_dir_all(&home)?;
    let file = home.join("config.toml");
    let text = config_toml();
    if std::fs::read_to_string(&file).ok().as_deref() != Some(text.as_str()) {
        std::fs::write(&file, text)?;
    }
    Ok(home)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::billing_codex::routing_key_in_toml;

    #[test]
    fn the_home_is_a_folder_inside_the_account_folder_with_both_settings() {
        let dir = tempfile::tempdir().unwrap();
        let home = ensure_codex_home(dir.path()).unwrap();
        assert_eq!(home, dir.path().join("codex-home"));
        let text = std::fs::read_to_string(home.join("config.toml")).unwrap();
        assert!(text.contains("forced_login_method = \"chatgpt\"\n"), "{text}");
        assert!(text.contains("cli_auth_credentials_store = \"file\"\n"), "{text}");
        assert_eq!(std::fs::read_dir(&home).unwrap().count(), 1, "nothing else of ours lives there");
    }

    /// The file the guard reads back must pass the guard's own routing scan.
    #[test]
    fn the_written_config_passes_the_routing_scan() {
        assert_eq!(routing_key_in_toml(&config_toml()), None);
    }

    #[test]
    fn an_edited_config_is_put_back_and_a_second_call_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let home = ensure_codex_home(dir.path()).unwrap();
        let file = home.join("config.toml");
        std::fs::write(&file, "model_provider = \"x\"\n").unwrap();
        ensure_codex_home(dir.path()).unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), config_toml());
        let before = std::fs::metadata(&file).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        ensure_codex_home(dir.path()).unwrap();
        assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), before);
    }

    /// The login file is the account's own and survives a second start untouched.
    #[test]
    fn the_login_file_is_never_touched() {
        let dir = tempfile::tempdir().unwrap();
        let home = ensure_codex_home(dir.path()).unwrap();
        std::fs::write(home.join("auth.json"), "opaque").unwrap();
        ensure_codex_home(dir.path()).unwrap();
        assert_eq!(std::fs::read_to_string(home.join("auth.json")).unwrap(), "opaque");
    }

    #[test]
    fn the_overrides_are_the_two_subscription_only_settings() {
        assert_eq!(CONFIG_OVERRIDES, [("forced_login_method", "chatgpt"), ("cli_auth_credentials_store", "file")]);
    }
}
