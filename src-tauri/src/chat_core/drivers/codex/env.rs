//! What the in-process Codex driver needs from the outside to start `codex app-server`: the
//! account's folder (the session map lives under it), the working folder, the command and the
//! timeouts. The command comes from [`super::launch::guarded_command`], which runs the billing
//! guard on exactly the env and files the child gets, so a refusal leaves no command. The fields
//! are private to this folder: code outside it can only get a real-server env through
//! [`CodexEnv::guarded_from_process`], and this folder's tests build one that points at the fake.

use std::path::PathBuf;

use tokio::process::Command;

use super::client::Timeouts;

pub struct CodexEnv {
    pub(super) config_dir: PathBuf,
    pub(super) cwd: PathBuf,
    /// Builds the server's command each time it is asked for, so the guard runs right before the
    /// spawn it clears.
    pub(super) command: Box<dyn Fn() -> Result<Command, String> + Send + Sync>,
    pub(super) timeouts: Timeouts,
}

impl CodexEnv {
    /// The env of a real spawn, from the daemon's own process env (only allowlisted names survive
    /// it). `config_dir` is the Codex account's folder: its own `CODEX_HOME` is made under it.
    pub fn guarded_from_process(config_dir: PathBuf, cwd: PathBuf) -> Result<CodexEnv, String> {
        let bin = crate::util::codex_bin::resolve().map_err(|_| "Codex is not installed.".to_string())?;
        let (account, folder) = (config_dir.clone(), cwd.clone());
        Ok(CodexEnv {
            config_dir,
            cwd,
            command: Box::new(move || {
                // `vars_os` with a lossy copy: `vars` panics on a name or value that is not UTF-8.
                let ambient = std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()));
                super::launch::guarded_command(&bin, &account, &folder, ambient)
            }),
            timeouts: Timeouts::default(),
        })
    }

    /// An env whose server is whatever `make` builds, for a test that points the spawn at the
    /// fake app-server. No guard runs: nothing here starts a real `codex`.
    #[cfg(test)]
    pub(crate) fn with_command(config_dir: PathBuf, cwd: PathBuf, make: Box<dyn Fn() -> Command + Send + Sync>) -> CodexEnv {
        let timeouts = Timeouts { request: std::time::Duration::from_secs(20) };
        CodexEnv { config_dir, cwd, command: Box::new(move || Ok(make())), timeouts }
    }
}
