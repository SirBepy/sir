//! Hidden argv modes of the app and daemon executables, checked in ONE place
//! so `main.rs` and `bin/cc_conductor_daemon.rs` cannot drift. Each mode runs
//! to completion and the caller exits with its code; `None` means "start
//! normally". Checked before any tokio runtime exists, because `run_stdio`
//! builds its own and nested runtimes panic.

use super::fake_agent;

/// Env var that turns `<exe> acp` into the scenario-driven fake agent.
pub const FAKE_SCENARIO_ENV: &str = "CC_FAKE_ACP_SCENARIO";

/// `args` is the full argv (program name first), `env` reads an env var.
pub fn run_hidden_mode(args: &[String], env: impl Fn(&str) -> Option<String>) -> Option<i32> {
    if args.iter().any(|a| a == "--mcp-permission") {
        crate::mcp::server::run_stdio();
        return Some(0);
    }
    if let Some(scenario) = fake_agent_scenario(args, &env) {
        return Some(fake_agent::run(&scenario));
    }
    None
}

/// The scenario file when this launch is the fake agent: the variable is set
/// AND the first argument is `acp` (how `agy` is started), so a stray
/// variable never hijacks a normal launch.
pub fn fake_agent_scenario(args: &[String], env: &impl Fn(&str) -> Option<String>) -> Option<String> {
    if args.get(1).map(String::as_str) != Some("acp") {
        return None;
    }
    env(FAKE_SCENARIO_ENV).filter(|p| !p.is_empty())
}

/// The real-environment form both entry points call.
pub fn run_hidden_mode_from_env() -> Option<i32> {
    let args: Vec<String> = std::env::args().collect();
    run_hidden_mode(&args, |k| std::env::var(k).ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every Google chat runs in the daemon, so the retired `--acp-shim` launch (K9) is no
    /// hidden mode any more, wherever it sits in the argv.
    #[test]
    fn the_retired_acp_shim_flag_starts_no_hidden_mode() {
        let argv = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let no_env = |_: &str| None;
        assert_eq!(run_hidden_mode(&argv(&["app", "--acp-shim", "--session-id", "x"]), no_env), None);
        assert_eq!(run_hidden_mode(&argv(&["app", "--daemon", "--acp-shim"]), no_env), None);
    }
}
