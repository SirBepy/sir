//! The one place a tool name is built or matched across providers. agy names
//! a client MCP tool `mcp_<server>_<tool>` (one underscore); Claude names it
//! `mcp__<server>__<tool>` (two). Newer agy (1.5.26+, UNVERIFIED here) hides
//! client MCP servers behind a proxy tool `call_mcp_tool` whose title is
//! `MCP Tool <tool>` and whose `rawInput` carries `ServerName`, `ToolName` and
//! `Arguments`. Prompts, allow lists and cards that name a tool call these, so a
//! second spelling never grows beside them.

use serde_json::Value;

/// Claude's name for an MCP tool.
pub fn claude_mcp_name(server: &str, tool: &str) -> String {
    format!("mcp__{server}__{tool}")
}

/// A client MCP tool call as agy reports it, split into server and tool.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct McpCall {
    pub server: String,
    pub tool: String,
}

impl McpCall {
    pub fn claude_name(&self) -> String {
        claude_mcp_name(&self.server, &self.tool)
    }
}

/// Splits agy's `mcp_<server>_<tool>`. A server name may hold underscores
/// (`cc_conductor`), so the split is made against the servers the shim handed
/// to agy, longest match first; with none matching, at the first underscore.
pub fn split_agy_mcp_name(name: &str, servers: &[String]) -> Option<McpCall> {
    let rest = name.strip_prefix("mcp_")?;
    let mut best: Option<&String> = None;
    for s in servers {
        let prefix_ok = rest.strip_prefix(s.as_str()).is_some_and(|r| r.starts_with('_') && r.len() > 1);
        if prefix_ok && best.is_none_or(|b| s.len() > b.len()) {
            best = Some(s);
        }
    }
    match best {
        Some(s) => Some(McpCall { server: s.clone(), tool: rest[s.len() + 1..].to_string() }),
        None => {
            let (server, tool) = rest.split_once('_')?;
            (!server.is_empty() && !tool.is_empty()).then(|| McpCall { server: server.to_string(), tool: tool.to_string() })
        }
    }
}

/// The MCP call behind an agy tool call, by either spelling: the direct
/// `mcp_<server>_<tool>` name, or the `call_mcp_tool` proxy (`ServerName` and
/// `ToolName` in `rawInput`, else the title `MCP Tool <tool>`).
pub fn mcp_call(name: Option<&str>, title: Option<&str>, raw_input: Option<&Value>, servers: &[String]) -> Option<McpCall> {
    if let Some(call) = name.and_then(|n| split_agy_mcp_name(n, servers)) {
        return Some(call);
    }
    if name != Some("call_mcp_tool") {
        return None;
    }
    let text = |key: &str| raw_input.and_then(|r| r.get(key)).and_then(Value::as_str).filter(|s| !s.is_empty());
    let tool = text("ToolName").map(str::to_string).or_else(|| title.and_then(|t| t.strip_prefix("MCP Tool ")).map(|t| t.trim().to_string()))?;
    let server = text("ServerName")?.to_string();
    (!tool.is_empty()).then_some(McpCall { server, tool })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn servers() -> Vec<String> {
        // The shorter `cc` is listed first: only a longest-match rule picks `cc_conductor`.
        vec!["cc".into(), "cc_conductor".into(), "probe".into()]
    }

    #[test]
    fn a_direct_name_splits_against_the_known_servers_longest_first() {
        let call = split_agy_mcp_name("mcp_cc_conductor_send_message", &servers()).unwrap();
        assert_eq!((call.server.as_str(), call.tool.as_str()), ("cc_conductor", "send_message"));
        assert_eq!(call.claude_name(), "mcp__cc_conductor__send_message");
        let probe = split_agy_mcp_name("mcp_probe_probe_echo", &servers()).unwrap();
        assert_eq!((probe.server.as_str(), probe.tool.as_str()), ("probe", "probe_echo"));
    }

    #[test]
    fn an_unknown_server_splits_at_the_first_underscore_and_junk_is_none() {
        let call = split_agy_mcp_name("mcp_other_do_thing", &servers()).unwrap();
        assert_eq!((call.server.as_str(), call.tool.as_str()), ("other", "do_thing"));
        assert_eq!(split_agy_mcp_name("run_command", &servers()), None);
        assert_eq!(split_agy_mcp_name("mcp_", &servers()), None);
        assert_eq!(split_agy_mcp_name("mcp_probe_", &["probe".to_string()]), None);
    }

    #[test]
    fn the_proxy_form_reads_its_server_and_tool_from_the_raw_input_or_the_title() {
        let raw = json!({"ServerName": "cc_conductor", "ToolName": "ask_user_question", "Arguments": {}});
        let call = mcp_call(Some("call_mcp_tool"), Some("MCP Tool ask_user_question"), Some(&raw), &servers()).unwrap();
        assert_eq!(call.claude_name(), "mcp__cc_conductor__ask_user_question");
        let only_title = json!({"ServerName": "cc_conductor"});
        let call = mcp_call(Some("call_mcp_tool"), Some("MCP Tool report_turn_status"), Some(&only_title), &servers()).unwrap();
        assert_eq!(call.tool, "report_turn_status");
        assert_eq!(mcp_call(Some("run_command"), Some("MCP Tool x"), Some(&raw), &servers()), None);
    }
}
