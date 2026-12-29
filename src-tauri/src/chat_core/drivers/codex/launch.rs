//! Building the `codex app-server` command: the one place a Codex child gets its program, its
//! argv, its env and its working folder. Everything goes through the billing guard first
//! (`chat::billing_codex`), so a refusal leaves no command to run.
//!
//! On Windows an npm install of Codex is `codex.cmd`, a batch shim that `CreateProcess` cannot
//! run on its own: it is started through `cmd.exe /d /s /c`, which puts `cmd`, then `node`, then
//! the native binary in the process tree. Ending the top process alone would leave the rest
//! running, which is why `AppServerClient::kill` ends the whole tree (`util::kill`).

use std::collections::BTreeMap;
use std::path::Path;

use crate::accounts::codex_home::{ensure_codex_home, CONFIG_OVERRIDES, FORCED_LOGIN_KEY};

/// Pins the model provider to Codex's built-in OpenAI one (`openai`, which codex 0.180.0
/// accepts and which a bogus id fails to load), so a `model_provider` or `[profiles]` entry in
/// any config file cannot pick another provider: a command-line `-c` wins over every file. The
/// base-URL keys cannot be pinned the same way (no default to pin them to), so the guard's config
/// scan refuses them.
const PINNED_PROVIDER: (&str, &str) = ("model_provider", "openai");

/// The words after the program: the credential store and the provider as `-c` overrides, the
/// subcommand, then the dedicated login-method flag (codex 0.180.0 deprecates
/// `-c forced_login_method` with a warning and says "this server ignores saved credentials that
/// use a different method" for the flag). All are command-line settings, which win over every
/// config file, so a project's own `.codex/config.toml` cannot undo them. Plain words only, so
/// the `codex.cmd` launch line needs no quoting.
pub fn app_server_args() -> Vec<String> {
    let mut args = Vec::new();
    let pinned = CONFIG_OVERRIDES.iter().filter(|(k, _)| *k != FORCED_LOGIN_KEY).chain(std::iter::once(&PINNED_PROVIDER));
    for (k, v) in pinned {
        args.push("-c".to_string());
        args.push(format!("{k}={v}"));
    }
    args.push("app-server".to_string());
    for (k, v) in CONFIG_OVERRIDES.iter().filter(|(k, _)| *k == FORCED_LOGIN_KEY) {
        args.push(format!("--{}", k.replace('_', "-")));
        args.push((*v).to_string());
    }
    args
}

/// True for a batch script, which needs the shell to run.
pub fn is_cmd_script(bin: &Path) -> bool {
    bin.extension().is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"))
}

/// The command line `cmd.exe /d /s /c` gets for a batch script: the script's path in quotes, then
/// each argument, the whole line wrapped in one more pair of quotes that `/s` strips (the form
/// that survives a path with spaces). Arguments are plain words by construction; one with
/// anything else refuses rather than being escaped, because cmd's escaping is not something to
/// trust with a word we did not write.
pub fn windows_shell_line(bin: &Path, args: &[String]) -> Result<String, String> {
    let path = bin.to_string_lossy();
    // `!` expands under delayed expansion, which a registry setting can turn on for `cmd /d`.
    if path.contains(['"', '%', '\r', '\n', '!']) {
        return Err(format!("the Codex path {path} has a character the Windows shell cannot take safely"));
    }
    let mut line = format!("\"\"{path}\"");
    for a in args {
        if a.is_empty() || !a.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '=' | '.' | '/' | ':')) {
            return Err(format!("the Codex argument {a} is not a plain word"));
        }
        line.push(' ');
        line.push_str(a);
    }
    line.push('"');
    Ok(line)
}

/// The command for `bin` with exactly `child_env` (an empty env plus that), run in `cwd`. A
/// batch script goes through `cmd.exe` on Windows; the console window is hidden; on unix the child
/// leads its own process group so ending the group ends its helpers too (macOS).
pub fn launch_command(bin: &Path, args: &[String], child_env: &BTreeMap<String, String>, cwd: &Path) -> Result<tokio::process::Command, String> {
    let mut cmd = std::process::Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if is_cmd_script(bin) {
            let shell = child_env.iter().find(|(k, _)| k.eq_ignore_ascii_case("COMSPEC")).map(|(_, v)| v.clone()).unwrap_or_else(|| "cmd.exe".to_string());
            cmd = std::process::Command::new(shell);
            cmd.args(["/d", "/s", "/c"]).raw_arg(windows_shell_line(bin, args)?);
        } else {
            cmd.args(args);
        }
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        use std::os::unix::process::CommandExt;
        cmd.args(args);
        cmd.process_group(0);
    }
    cmd.env_clear().envs(child_env).current_dir(cwd);
    Ok(tokio::process::Command::from(cmd))
}

/// The whole spawn path for one chat: the account's own `CODEX_HOME` made and written, the env
/// built from the allowlist, the billing guard run on exactly that env and those files, then the
/// command. `ambient` is the daemon's env (only allowlisted names survive it). A refusal is the
/// text the chat shows, and no process was started.
pub fn guarded_command(
    bin: &Path,
    account_config_dir: &Path,
    cwd: &Path,
    ambient: impl IntoIterator<Item = (String, String)>,
) -> Result<tokio::process::Command, String> {
    guarded_with_args(bin, &app_server_args(), account_config_dir, cwd, ambient)
}

/// The words of the sign-in: the plain `codex login` (browser flow). The account's `config.toml`
/// already pins the file credential store and the ChatGPT-only method, so the login lands in the
/// account's own folder and nowhere else.
pub fn login_args() -> Vec<String> {
    vec!["login".to_string()]
}

/// The same guarded path for `codex login`, so the sign-in runs under the account's own
/// `CODEX_HOME` and the same allowlisted env as a chat.
pub fn guarded_login_command(
    bin: &Path,
    account_config_dir: &Path,
    cwd: &Path,
    ambient: impl IntoIterator<Item = (String, String)>,
) -> Result<tokio::process::Command, String> {
    guarded_with_args(bin, &login_args(), account_config_dir, cwd, ambient)
}

fn guarded_with_args(
    bin: &Path,
    args: &[String],
    account_config_dir: &Path,
    cwd: &Path,
    ambient: impl IntoIterator<Item = (String, String)>,
) -> Result<tokio::process::Command, String> {
    let home = ensure_codex_home(account_config_dir).map_err(|e| format!("could not prepare the account's Codex folder: {e}"))?;
    let env = crate::chat::billing::codex_child_env(ambient, &home, &[]);
    let user_home = dirs::home_dir().unwrap_or_default();
    crate::chat::billing::guard_codex_before_spawn(&user_home, &home, cwd, &env)?;
    launch_command(bin, args, &env, cwd)
}
