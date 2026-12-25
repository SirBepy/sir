//! What a Codex chat hands the app-server when its thread opens besides the guarded command: the
//! MCP servers (as the `mcp_servers` config of the thread) and the developer instructions (Joe's
//! rules text, what his hook rules will refuse, the daemon's own text). The server list and the
//! rules text come from the same library code the Google chat uses (`acp::inputs`,
//! `harness::shim::rules_text`), so a chat on any driver is told the same things.
//!
//! The one config key a thread may carry is `mcp_servers` (`wire::ALLOWED_CONFIG_KEYS`): a routing
//! or credential setting here would bypass the billing guard's scan of the config files, so
//! [`mcp_config`] builds nothing else and `wire::check_pinned` refuses anything else.

use std::path::Path;

use serde_json::{json, Map, Value};

use crate::harness::acp::wire::McpServer;
use crate::harness::shim::rules_text;

/// The daemon's own MCP server (`harness::shim::mcp_servers::OWN_SERVER`).
const OWN_SERVER: &str = "cc_conductor";

/// The thread's `config` object: every stdio MCP server as `mcp_servers.<name>` with its command,
/// arguments and env. `None` when there is no server to hand over (an empty object would still be
/// a config the server has to read).
pub fn mcp_config(servers: &[McpServer]) -> Option<Value> {
    let own_exe = std::env::current_exe().ok();
    mcp_config_for(servers, own_exe.as_deref())
}

/// The daemon's own server is this executable run as `--mcp-permission` (`write_mcp_config`), not
/// whatever carries its name: a server is pre-approved only when it is that very child.
fn is_own_server(s: &McpServer, own_exe: Option<&Path>) -> bool {
    s.name == OWN_SERVER && own_exe.is_some_and(|exe| Path::new(&s.command) == exe) && s.args == ["--mcp-permission"]
}

fn mcp_config_for(servers: &[McpServer], own_exe: Option<&Path>) -> Option<Value> {
    let mut map = Map::new();
    for s in servers {
        let env: Map<String, Value> = s.env.iter().map(|e| (e.name.clone(), Value::String(e.value.clone()))).collect();
        let mut entry = json!({"command": s.command, "args": s.args});
        // Codex asks an elicitation card for every MCP tool call, which this client refuses (the
        // live proof saw "user rejected MCP tool call" on every send_message), so the daemon's own
        // tools could never run. Only our own server is pre-approved; a project's MCP server keeps
        // asking (and is refused). Each of our tools still passes Joe's hook rules in the child
        // (`mcp::server`, `CC_CHAT_TOOL_RULES`), so the pre-approval skips only the card.
        if is_own_server(s, own_exe) {
            entry["default_tools_approval_mode"] = json!("approve");
        }
        if !env.is_empty() {
            entry["env"] = Value::Object(env);
        }
        map.insert(s.name.clone(), entry);
    }
    if map.is_empty() {
        return None;
    }
    Some(json!({"mcp_servers": Value::Object(map)}))
}

/// The developer instructions: Joe's rules text (his global and the project's `CLAUDE.md`, imports
/// expanded), what his hook rules will refuse (`rules_in_force`), then the daemon's own text. No
/// harness note: the Google one describes agy's tools and is wrong for Codex.
pub fn developer_instructions(home: &Path, config_dir: &Path, cwd: &Path, daemon_append: Option<&str>, rules_in_force: &str) -> String {
    [rules_text::build(home, config_dir, cwd).as_str(), rules_in_force, daemon_append.unwrap_or("")]
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n\n")
}

#[cfg(test)]
#[path = "inputs_tests.rs"]
mod tests;
