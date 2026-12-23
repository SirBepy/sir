//! What a core Google chat hands `agy` when its session opens, besides the guarded command: the
//! MCP servers, the names that split `mcp_<server>_<tool>`, the env those servers need, and the
//! system prompt append. The same texts and server lists the shim builds, from the same library
//! code (`harness::shim::{mcp_servers, tools, rules_text, system_append}`), so a chat on either
//! driver is told the same things.

use std::path::Path;

use crate::harness::acp::wire::McpServer;
use crate::harness::shim::{mcp_servers, rules_text, system_append, tools};

/// The servers agy is given and the names of those (plus `cc_conductor`, always) that tool-call
/// names are split against.
pub struct McpSetup {
    pub servers: Vec<McpServer>,
    pub names: Vec<String>,
}

/// `config` is the daemon's `--mcp-config` file. A connector without a `command` is left out of
/// `servers` (agy runs stdio servers only) but its name still counts in `names`.
pub fn mcp_setup(config: Option<&Path>, own_env: &[(String, String)]) -> McpSetup {
    McpSetup { servers: mcp_servers::from_config(config, own_env), names: tools::server_names(config) }
}

/// The `cc_conductor` child's own `CC_DATA_DIR` and `CC_DAEMON_INSTANCE`, from `get` (the process
/// env in production): whether agy hands its environment on to an MCP child is unknown, and
/// without these the child would read another daemon's port.
pub fn own_env(get: impl Fn(&str) -> Option<String>) -> Vec<(String, String)> {
    ["CC_DATA_DIR", "CC_DAEMON_INSTANCE"]
        .iter()
        .filter_map(|k| get(k).filter(|v| !v.is_empty()).map(|v| (k.to_string(), v)))
        .collect()
}

/// The system prompt append: Joe's rules text (his global and the project's `CLAUDE.md`, imports
/// expanded), what his hook rules will refuse (`rules_in_force`, from the rules engine; empty
/// until that runs in-process), then the daemon's own text, then the harness note.
pub fn system_prompt(home: &Path, config_dir: &Path, cwd: &Path, daemon_append: Option<&str>, rules_in_force: &str) -> String {
    let rules = [rules_text::build(home, config_dir, cwd), rules_in_force.to_string()]
        .into_iter()
        .filter(|s| !s.trim().is_empty())
        .collect::<Vec<_>>()
        .join("\n\n");
    system_append(&rules, daemon_append)
}
