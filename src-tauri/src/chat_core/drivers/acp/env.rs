//! What the in-process ACP driver needs from the outside to start `agy acp`: the folders, the
//! agent command and the timeouts. The command is built here, behind the subscription-only
//! guard (`chat::billing_harness`). The fields are private to this folder, so code outside it can only
//! get an `AcpEnv` for a real agent through [`AcpEnv::guarded`]; this folder's tests build one
//! directly to point the agent at a fake.

use std::collections::BTreeMap;
use std::path::PathBuf;

use tokio::process::Command;

use crate::chat::billing::{agent_command, guard_before_spawn, harness_child_env};
use crate::harness::acp::Timeouts;

pub struct AcpEnv {
    /// The account's `CLAUDE_CONFIG_DIR`: the session map lives under it.
    pub(super) config_dir: PathBuf,
    pub(super) cwd: PathBuf,
    /// A ready-built command for the agent; the ACP client owns its stdio.
    pub(super) agent: Box<dyn Fn() -> Command + Send + Sync>,
    pub(super) timeouts: Timeouts,
}

/// Where `agy` is and how it is started: a test points `args` at a fake agent.
pub struct AgentLaunch {
    pub bin: std::ffi::OsString,
    pub args: Vec<String>,
}

impl AgentLaunch {
    /// `agy acp`, located the way the shim locates it (`util::agy_bin`).
    pub fn agy() -> AgentLaunch {
        AgentLaunch { bin: crate::util::agy_bin::resolve().unwrap_or_else(|_| "agy".into()), args: vec!["acp".to_string()] }
    }
}

impl AcpEnv {
    /// The env of a real spawn: from `ambient` (the daemon's own) only the allowlisted names,
    /// then `set` on top, then the guard (env, agy's settings files, `.env` files, the working
    /// folder) before anything is built. The refusal text is what the chat shows; no command
    /// exists after one. The child starts from an EMPTY env plus exactly what the guard saw.
    pub fn guarded(
        config_dir: PathBuf,
        cwd: PathBuf,
        home: PathBuf,
        launch: AgentLaunch,
        ambient: impl IntoIterator<Item = (String, String)>,
        set: &[(&str, &str)],
    ) -> Result<AcpEnv, String> {
        let child_env = harness_child_env(ambient, set);
        guard_before_spawn(&home, &cwd, &child_env)?;
        Ok(AcpEnv::with_child_env(config_dir, cwd, launch, child_env))
    }

    /// `guarded` for the daemon's process: its env as ambient, `CLAUDE_CONFIG_DIR` and
    /// `CC_SESSION_ID` set, the OS home.
    pub fn guarded_from_process(config_dir: PathBuf, cwd: PathBuf, cc_session_id: &str) -> Result<AcpEnv, String> {
        let config = config_dir.to_string_lossy().into_owned();
        let set = [("CLAUDE_CONFIG_DIR", config.as_str()), ("CC_SESSION_ID", cc_session_id)];
        // `vars_os` with a lossy copy: `vars` panics on a name or value that is not UTF-8, and
        // only allowlisted names are kept anyway.
        let ambient = std::env::vars_os().map(|(k, v)| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()));
        let home = dirs::home_dir().unwrap_or_default();
        AcpEnv::guarded(config_dir, cwd, home, AgentLaunch::agy(), ambient, &set)
    }

    /// An env whose agent is whatever `agent` builds, for a test outside this folder that points
    /// the daemon's spawn at the fake agent. No guard runs: nothing here starts a real `agy`.
    #[cfg(test)]
    pub(crate) fn with_agent(config_dir: PathBuf, cwd: PathBuf, agent: Box<dyn Fn() -> Command + Send + Sync>) -> AcpEnv {
        let timeouts = Timeouts { setup: std::time::Duration::from_secs(20), cancel: std::time::Duration::from_secs(5) };
        AcpEnv { config_dir, cwd, agent, timeouts }
    }

    fn with_child_env(config_dir: PathBuf, cwd: PathBuf, launch: AgentLaunch, child_env: BTreeMap<String, String>) -> AcpEnv {
        let AgentLaunch { bin, args } = launch;
        let child_cwd = cwd.clone();
        AcpEnv {
            config_dir,
            cwd,
            agent: Box::new(move || {
                let args: Vec<&str> = args.iter().map(String::as_str).collect();
                let mut cmd = Command::from(agent_command(&bin, &args, &child_env));
                // The guard scanned this folder's `.env`; the shim's child runs there too
                // (`spawn_harness` sets it), so the daemon's own folder is never what agy sees.
                cmd.current_dir(&child_cwd);
                cmd
            }),
            timeouts: Timeouts::default(),
        }
    }
}
