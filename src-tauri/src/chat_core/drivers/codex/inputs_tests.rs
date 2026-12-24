use serde_json::json;

use super::*;
use crate::harness::acp::wire::EnvVar;

fn server(name: &str, env: &[(&str, &str)]) -> McpServer {
    McpServer {
        name: name.to_string(),
        command: "node".to_string(),
        args: vec!["srv.js".to_string()],
        env: env.iter().map(|(k, v)| EnvVar { name: k.to_string(), value: v.to_string() }).collect(),
    }
}

#[test]
fn the_config_holds_each_server_under_mcp_servers_and_nothing_else() {
    let config = mcp_config(&[server("cc_conductor", &[("CC_DATA_DIR", "/d")]), server("plain", &[])]).unwrap();
    assert_eq!(
        config,
        json!({"mcp_servers": {
            "cc_conductor": {"command": "node", "args": ["srv.js"], "env": {"CC_DATA_DIR": "/d"}, "default_tools_approval_mode": "approve"},
            "plain": {"command": "node", "args": ["srv.js"]},
        }})
    );
    // The same value passes the wire's last gate, which allows only `mcp_servers`.
    let params = json!({"approvalPolicy": "on-request", "sandbox": "workspace-write", "config": config});
    assert_eq!(super::super::wire::check_pinned("thread/start", &params), Ok(()));
}

#[test]
fn no_server_means_no_config_at_all() {
    assert_eq!(mcp_config(&[]), None);
}

#[test]
fn the_instructions_are_the_rules_then_the_hook_rules_then_the_daemons_text_with_blanks_left_out() {
    let dir = tempfile::tempdir().unwrap();
    let text = developer_instructions(dir.path(), dir.path(), dir.path(), Some("  daemon text  "), "never push\n");
    assert_eq!(text, "never push\n\ndaemon text");
    assert_eq!(developer_instructions(dir.path(), dir.path(), dir.path(), None, " "), "");
}

#[test]
fn the_instructions_carry_no_google_harness_note() {
    let dir = tempfile::tempdir().unwrap();
    let text = developer_instructions(dir.path(), dir.path(), dir.path(), Some("x"), "");
    assert!(!text.to_lowercase().contains("antigravity") && !text.to_lowercase().contains("agy"), "{text}");
}
