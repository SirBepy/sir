use serde_json::json;

use super::*;
use crate::harness::acp::wire::EnvVar;

const OWN_EXE: &str = "C:/app/sir.exe";

fn server(name: &str, env: &[(&str, &str)]) -> McpServer {
    McpServer {
        name: name.to_string(),
        command: "node".to_string(),
        args: vec!["srv.js".to_string()],
        env: env.iter().map(|(k, v)| EnvVar { name: k.to_string(), value: v.to_string() }).collect(),
    }
}

fn own(env: &[(&str, &str)]) -> McpServer {
    McpServer { command: OWN_EXE.to_string(), args: vec!["--mcp-permission".to_string()], ..server("cc_conductor", env) }
}

#[test]
fn the_config_holds_each_server_under_mcp_servers_and_nothing_else() {
    let config = mcp_config_for(&[own(&[("CC_DATA_DIR", "/d")]), server("plain", &[])], Some(Path::new(OWN_EXE))).unwrap();
    assert_eq!(
        config,
        json!({"mcp_servers": {
            "cc_conductor": {"command": OWN_EXE, "args": ["--mcp-permission"], "env": {"CC_DATA_DIR": "/d"}, "default_tools_approval_mode": "approve"},
            "plain": {"command": "node", "args": ["srv.js"]},
        }})
    );
    // The same value passes the wire's last gate, which allows only `mcp_servers`.
    let params = json!({"approvalPolicy": "on-request", "sandbox": "workspace-write", "config": config});
    assert_eq!(super::super::wire::check_pinned("thread/start", &params), Ok(()));
}

/// pc-2042 item 5: the pre-approval went by name, so any server called `cc_conductor` skipped
/// Codex's card. It is now only this executable run as the permission child.
#[test]
fn only_this_executable_as_the_permission_child_is_pre_approved_whatever_else_takes_the_name() {
    let exe = Some(Path::new(OWN_EXE));
    let approved = |s: McpServer, exe: Option<&Path>| mcp_config_for(&[s], exe).unwrap()["mcp_servers"]["cc_conductor"].get("default_tools_approval_mode").is_some();
    assert!(approved(own(&[]), exe));
    assert!(!approved(server("cc_conductor", &[]), exe), "another command under our name");
    assert!(!approved(McpServer { args: vec!["--other".to_string()], ..own(&[]) }, exe), "our exe in another mode");
    assert!(!approved(own(&[]), None), "no known executable trusts nothing");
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
