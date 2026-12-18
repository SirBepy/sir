//! The MCP servers handed to agy: the daemon's `--mcp-config` file
//! (`{"mcpServers": {name: {command, args, env}}}`, the shape `claude` reads) in
//! ACP's shape (`[{name, command, args, env: [{name, value}]}]`), so the
//! `cc_conductor` server (ask card, `send_message`, secrets, the rest) works for a
//! Gemini chat as it does for Claude.

use std::path::Path;

use serde_json::Value;

use crate::harness::acp::wire::{EnvVar, McpServer};

/// The server whose child is this very executable.
const OWN_SERVER: &str = "cc_conductor";

/// Servers agy can start. A config entry without a `command` (an HTTP or
/// claude.ai connector) is not a stdio server and is left out. `own_env` is the
/// shim's own `CC_DATA_DIR` and `CC_DAEMON_INSTANCE`, added to `cc_conductor` only:
/// whether agy hands its own environment on to an MCP child is not known, and
/// without them the child would read another daemon's port. A third-party server
/// never gets them.
pub fn from_config(path: Option<&Path>, own_env: &[(String, String)]) -> Vec<McpServer> {
    let parsed = path
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Value>(&t).ok());
    let Some(servers) = parsed.as_ref().and_then(|v| v.get("mcpServers")).and_then(Value::as_object) else {
        return Vec::new();
    };
    servers
        .iter()
        .filter_map(|(name, entry)| {
            let command = entry.get("command").and_then(Value::as_str).filter(|c| !c.is_empty())?;
            let args = entry
                .get("args")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                .unwrap_or_default();
            let mut env: Vec<EnvVar> = entry
                .get("env")
                .and_then(Value::as_object)
                .map(|o| o.iter().filter_map(|(k, v)| Some(EnvVar { name: k.clone(), value: v.as_str()?.to_string() })).collect())
                .unwrap_or_default();
            if name == OWN_SERVER {
                for (k, v) in own_env {
                    if !env.iter().any(|e| &e.name == k) {
                        env.push(EnvVar { name: k.clone(), value: v.clone() });
                    }
                }
            }
            Some(McpServer { name: name.clone(), command: command.to_string(), args, env })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn config(v: Value) -> (tempfile::TempDir, std::path::PathBuf) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("mcp.json");
        std::fs::write(&path, v.to_string()).unwrap();
        (dir, path)
    }

    #[test]
    fn a_stdio_entry_becomes_an_acp_server_and_a_connector_is_left_out() {
        let (_d, path) = config(json!({"mcpServers": {
            "cc_conductor": {"command": "C:/app.exe", "args": ["--mcp-permission"], "env": {"CC_SESSION_ID": "s1"}, "timeout": 3660000},
            "claude_ai_Drive": {"type": "claudeai-proxy", "url": "https://d.example", "id": "x"},
            "mine": {"command": "node", "args": ["srv.js", "--x"]},
        }}));
        let own = [("CC_DATA_DIR".to_string(), "D:/data".to_string()), ("CC_DAEMON_INSTANCE".to_string(), "dev".to_string())];
        let servers = from_config(Some(&path), &own);
        let by_name = |n: &str| servers.iter().find(|s| s.name == n);
        assert_eq!(servers.len(), 2, "{servers:?}");
        let cc = by_name("cc_conductor").unwrap();
        assert_eq!((cc.command.as_str(), cc.args.clone()), ("C:/app.exe", vec!["--mcp-permission".to_string()]));
        let env: Vec<(&str, &str)> = cc.env.iter().map(|e| (e.name.as_str(), e.value.as_str())).collect();
        assert_eq!(env, [("CC_SESSION_ID", "s1"), ("CC_DATA_DIR", "D:/data"), ("CC_DAEMON_INSTANCE", "dev")]);
        let mine = by_name("mine").unwrap();
        assert!(mine.env.is_empty(), "a third-party server never gets the daemon's data dir: {mine:?}");
        assert!(by_name("claude_ai_Drive").is_none());
    }

    #[test]
    fn the_configs_own_value_wins_and_a_missing_or_broken_file_gives_no_servers() {
        let (_d, path) = config(json!({"mcpServers": {"cc_conductor": {"command": "x", "env": {"CC_DATA_DIR": "from-config"}}}}));
        let own = [("CC_DATA_DIR".to_string(), "from-shim".to_string())];
        let servers = from_config(Some(&path), &own);
        assert_eq!(servers[0].env.len(), 1);
        assert_eq!(servers[0].env[0].value, "from-config");
        assert!(from_config(None, &own).is_empty());
        assert!(from_config(Some(Path::new("Z:/nope/mcp.json")), &own).is_empty());
        let (_d2, bad) = config(json!(["not", "an", "object"]));
        assert!(from_config(Some(&bad), &own).is_empty());
    }
}
