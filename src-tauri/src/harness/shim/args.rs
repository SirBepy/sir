//! The argv subset the shim reads. The daemon builds the same argv it gives
//! `claude` (`daemon/claude_config/args.rs` `base_claude_args` through
//! `endpoint_trim::chat_args`, plus `--mcp-config` from `lifecycle/spawn.rs`),
//! so only the flags that mean something to an ACP agent are read and every
//! other flag is dropped on purpose.

use std::path::PathBuf;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ShimArgs {
    /// `--session-id`: the id the daemon pinned for a new chat (and, with
    /// `--fork-session`, the id the fork lands on).
    pub session_id: Option<String>,
    /// `--resume <id>`.
    pub resume_id: Option<String>,
    pub fork: bool,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub append_system_prompt: Option<String>,
    /// Read in S1c2 (the MCP servers); kept so the flag is not mistaken for noise.
    pub mcp_config: Option<PathBuf>,
}

impl ShimArgs {
    /// `argv` is the chat's Claude-style flags (`spawn_harness::driver_argv`).
    pub fn parse(argv: &[String]) -> ShimArgs {
        let mut out = ShimArgs::default();
        let mut i = 0;
        while i < argv.len() {
            let arg = &argv[i];
            i += 1;
            if !arg.starts_with('-') {
                continue;
            }
            // `--flag=value` and `--flag value` both occur (`--input-format=stream-json`).
            let (flag, inline) = match arg.split_once('=') {
                Some((f, v)) => (f, Some(v.to_string())),
                None => (arg.as_str(), None),
            };
            if flag == "--fork-session" {
                out.fork = true;
                continue;
            }
            // Every other flag may carry a value in the next token: a flag with
            // none (`-p`, `--verbose`) is followed by another flag or the end, so
            // taking a non-flag next token never swallows a flag we need.
            let value = inline.or_else(|| {
                let next = argv.get(i).filter(|n| !n.starts_with("--"))?;
                i += 1;
                Some(next.clone())
            });
            let Some(value) = value else { continue };
            match flag {
                "--session-id" => out.session_id = Some(value),
                "--resume" => out.resume_id = Some(value),
                "--model" => out.model = Some(value),
                "--effort" => out.effort = Some(value),
                "--append-system-prompt" => out.append_system_prompt = Some(value),
                "--mcp-config" => out.mcp_config = Some(PathBuf::from(value)),
                _ => {}
            }
        }
        out
    }

    /// The Conductor session id every file and line is named by: the pinned id,
    /// else the one resumed.
    pub fn effective_session_id(&self) -> Option<&str> {
        self.session_id.as_deref().or(self.resume_id.as_deref())
    }

    /// True for a plain `--resume` (a fork lands on a new id, which Slice 1 refuses).
    pub fn is_plain_resume(&self) -> bool {
        self.resume_id.is_some() && !self.fork
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::claude_config::endpoint_trim::chat_args;

    fn argv(args: &[&str]) -> Vec<String> {
        args.iter().map(|s| s.to_string()).collect()
    }

    /// The real argv the daemon builds for a new chat parses to the flags the
    /// shim needs, and the claude-only flags vanish.
    #[test]
    fn reads_what_the_daemon_passes_for_a_new_chat() {
        let mut a = chat_args(None, "sid-1", "gemini-4-hydrogen", "high", false, false, false);
        a.extend(argv(&["--mcp-config", "C:/x/mcp.json", "--strict-mcp-config", "--settings", "C:/x/s.json"]));
        let p = ShimArgs::parse(&a);
        assert_eq!(p.session_id.as_deref(), Some("sid-1"));
        assert_eq!(p.resume_id, None);
        assert_eq!(p.model.as_deref(), Some("gemini-4-hydrogen"));
        assert_eq!(p.effort.as_deref(), Some("high"));
        assert!(p.append_system_prompt.as_deref().is_some_and(|t| !t.is_empty()));
        assert_eq!(p.mcp_config, Some(PathBuf::from("C:/x/mcp.json")));
        assert!(!p.fork);
    }

    #[test]
    fn a_resume_reads_the_resumed_id() {
        let a = chat_args(Some("sid-2"), "sid-2", "m", "low", false, false, false);
        let p = ShimArgs::parse(&a);
        assert_eq!(p.resume_id.as_deref(), Some("sid-2"));
        assert_eq!(p.session_id, None);
        assert_eq!(p.effective_session_id(), Some("sid-2"));
        assert!(p.is_plain_resume());
    }

    #[test]
    fn a_fork_is_not_a_plain_resume() {
        let a = chat_args(Some("old"), "new", "m", "low", true, false, false);
        let p = ShimArgs::parse(&a);
        assert!(p.fork);
        assert_eq!(p.resume_id.as_deref(), Some("old"));
        assert_eq!(p.session_id.as_deref(), Some("new"));
        assert!(!p.is_plain_resume());
    }

    #[test]
    fn a_flag_with_no_value_never_swallows_the_next_flag() {
        let p = ShimArgs::parse(&argv(&["-p", "--verbose", "--model", "m1", "--include-partial-messages", "--effort=low"]));
        assert_eq!(p.model.as_deref(), Some("m1"));
        assert_eq!(p.effort.as_deref(), Some("low"));
    }
}
