//! `cli_permissions_get` / `cli_permissions_add` / `cli_permissions_remove`: the `claude` CLI's own
//! `permissions.allow` list, the one its auto mode classifier and its tool prompts read. It is a
//! different list from the remembered "Always Allow" rules in `projectPermissionRules`, which only
//! Conductor's own permission card consults, so a rule added here is what a classifier refusal
//! ("the user can add a permission rule for mcp__x__y to their settings") asks for.
//!
//! Two scopes: `global` is `~/.claude/settings.json` (every account profile symlinks to it, see
//! `accounts/profile.rs`), `project` is `<cwd>/.claude/settings.local.json`, the uncommitted file, so
//! a rule never lands in a repo's shared settings. Desktop-pipe only: absent from
//! `remote_transport_table::TRANSPORT_TABLE`, so a phone can never write a file on this PC.

use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

/// The longest rule string accepted: a generous Bash prefix fits, a pasted blob does not.
const MAX_RULE_LEN: usize = 400;

/// `~/.claude/settings.json`, or the file a symlink there points at, so the atomic write below
/// replaces the real file and never the link.
fn global_path(home: &Path) -> PathBuf {
    let p = home.join(".claude").join("settings.json");
    std::fs::canonicalize(&p).unwrap_or(p)
}

fn project_path(cwd: &Path) -> PathBuf {
    let p = cwd.join(".claude").join("settings.local.json");
    std::fs::canonicalize(&p).unwrap_or(p)
}

/// A rule is `Tool`, `Tool(specifier)` or an `mcp__server__tool` name: the shapes `claude` itself
/// parses. Anything else (spaces in the name, a stray newline, an unclosed paren) would be written
/// into the settings file and then ignored or rejected by the CLI, so it is refused here.
pub(crate) fn validate_rule(raw: &str) -> Result<String, String> {
    let rule = raw.trim();
    if rule.is_empty() {
        return Err("Type a tool name, like mcp__cc_conductor__spawn_chat or Bash(git status*).".into());
    }
    if rule.len() > MAX_RULE_LEN || rule.contains('\n') || rule.contains('\r') {
        return Err("A rule is one short line.".into());
    }
    let name_end = rule.find('(').unwrap_or(rule.len());
    let name = &rule[..name_end];
    let name_ok = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.' | '*'));
    if !name_ok {
        return Err("The tool name may only hold letters, digits, _ - . and *.".into());
    }
    if name_end < rule.len() {
        let rest = &rule[name_end..];
        if !rest.ends_with(')') || rest.len() < 3 {
            return Err("A rule with a pattern looks like Bash(git status*): close the bracket and put something inside.".into());
        }
    }
    Ok(rule.to_string())
}

fn read_settings(path: &Path) -> Result<Value, String> {
    match std::fs::read_to_string(path) {
        Ok(raw) if raw.trim().is_empty() => Ok(json!({})),
        // A file that does not parse is never rewritten: the rest of it would be lost.
        Ok(raw) => serde_json::from_str::<Value>(&raw)
            .map_err(|e| format!("{} is not valid JSON ({e}), so it was left alone.", path.display()))
            .and_then(|v| if v.is_object() { Ok(v) } else { Err(format!("{} is not a JSON object.", path.display())) }),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(json!({})),
        Err(e) => Err(format!("Could not read {}: {e}", path.display())),
    }
}

/// The strings in `permissions.allow`, in file order.
pub(crate) fn allow_rules(settings: &Value) -> Vec<String> {
    settings
        .pointer("/permissions/allow")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect())
        .unwrap_or_default()
}

/// `settings` with `rule` appended to `permissions.allow` (once); every other field is kept.
pub(crate) fn with_rule(settings: &Value, rule: &str) -> Result<Value, String> {
    let mut next = settings.clone();
    let obj = next.as_object_mut().ok_or("settings is not a JSON object")?;
    let perms = obj.entry("permissions").or_insert_with(|| json!({}));
    let perms = perms.as_object_mut().ok_or("`permissions` is not an object, so it was left alone.")?;
    let allow = perms.entry("allow").or_insert_with(|| json!([]));
    let allow = allow.as_array_mut().ok_or("`permissions.allow` is not a list, so it was left alone.")?;
    if !allow.iter().any(|v| v.as_str() == Some(rule)) {
        allow.push(json!(rule));
    }
    Ok(next)
}

/// `settings` without `rule` in `permissions.allow`; an emptied list stays as `[]`.
pub(crate) fn without_rule(settings: &Value, rule: &str) -> Value {
    let mut next = settings.clone();
    if let Some(allow) = next.pointer_mut("/permissions/allow").and_then(Value::as_array_mut) {
        allow.retain(|v| v.as_str() != Some(rule));
    }
    next
}

fn write_settings(path: &Path, settings: &Value) -> Result<(), String> {
    let out = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    crate::util::write_json_atomic(path, &format!("{out}\n")).map_err(|e| format!("Could not write {}: {e}", path.display()))
}

#[derive(Deserialize)]
struct Target {
    scope: String,
    #[serde(default)]
    cwd: Option<String>,
}

fn target_path(home: &Path, t: &Target) -> Result<PathBuf, String> {
    match t.scope.as_str() {
        "global" => Ok(global_path(home)),
        "project" => {
            let cwd = t.cwd.as_deref().filter(|c| !c.is_empty()).ok_or("Pick a project.")?;
            let dir = Path::new(cwd);
            if !dir.is_dir() {
                return Err(format!("{cwd} is not a folder on this PC."));
            }
            Ok(project_path(dir))
        }
        other => Err(format!("Unknown scope {other}.")),
    }
}

/// One scope's rules for the page: the file they live in and the list (empty when the file is new).
fn scope_view(path: &Path) -> Value {
    match read_settings(path) {
        Ok(v) => json!({ "path": path.to_string_lossy(), "rules": allow_rules(&v) }),
        Err(e) => json!({ "path": path.to_string_lossy(), "rules": [], "error": e }),
    }
}

fn home() -> Result<PathBuf, RpcError> {
    dirs::home_dir().ok_or_else(|| RpcError::internal("no home folder"))
}

fn bad(msg: String) -> RpcError {
    RpcError::invalid_params(msg)
}

pub fn register_cli_permissions(router: &mut Router, _state: Arc<DaemonState>) {
    router.register("cli_permissions_get", move |params, _ctx| async move {
        #[derive(Deserialize, Default)]
        struct P {
            #[serde(default)]
            cwds: Vec<String>,
        }
        let p: P = serde_json::from_value(params.unwrap_or(Value::Null)).unwrap_or_default();
        let home = home()?;
        let projects: serde_json::Map<String, Value> =
            p.cwds.iter().map(|cwd| (cwd.clone(), scope_view(&project_path(Path::new(cwd))))).collect();
        Ok(json!({ "global": scope_view(&global_path(&home)), "projects": projects }))
    });

    router.register("cli_permissions_add", move |params, _ctx| async move {
        #[derive(Deserialize)]
        struct P {
            #[serde(flatten)]
            target: Target,
            rule: String,
        }
        let p: P = serde_json::from_value(params.unwrap_or(Value::Null)).map_err(|e| RpcError::invalid_params(e.to_string()))?;
        let rule = validate_rule(&p.rule).map_err(bad)?;
        let path = target_path(&home()?, &p.target).map_err(bad)?;
        let next = read_settings(&path).and_then(|cur| with_rule(&cur, &rule)).map_err(bad)?;
        write_settings(&path, &next).map_err(RpcError::internal)?;
        Ok(scope_view(&path))
    });

    router.register("cli_permissions_remove", move |params, _ctx| async move {
        #[derive(Deserialize)]
        struct P {
            #[serde(flatten)]
            target: Target,
            rule: String,
        }
        let p: P = serde_json::from_value(params.unwrap_or(Value::Null)).map_err(|e| RpcError::invalid_params(e.to_string()))?;
        let path = target_path(&home()?, &p.target).map_err(bad)?;
        let next = read_settings(&path).map(|cur| without_rule(&cur, &p.rule)).map_err(bad)?;
        write_settings(&path, &next).map_err(RpcError::internal)?;
        Ok(scope_view(&path))
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_tool_name_and_a_tool_with_a_pattern_are_valid_rules() {
        assert_eq!(validate_rule("  mcp__cc_conductor__spawn_chat ").unwrap(), "mcp__cc_conductor__spawn_chat");
        assert_eq!(validate_rule("Bash(git status*)").unwrap(), "Bash(git status*)");
        assert_eq!(validate_rule("mcp__cc_conductor__*").unwrap(), "mcp__cc_conductor__*");
    }

    #[test]
    fn a_malformed_rule_is_refused() {
        for bad in ["", "   ", "two words", "Bash(git status", "Bash()", "Bash(a)\nBash(b)", "(x)"] {
            assert!(validate_rule(bad).is_err(), "{bad:?} must be refused");
        }
        assert!(validate_rule(&"a".repeat(MAX_RULE_LEN + 1)).is_err());
    }

    #[test]
    fn adding_a_rule_keeps_every_other_setting_and_never_duplicates() {
        let cur = json!({"env": {"A": "1"}, "permissions": {"allow": ["Workflow"], "deny": ["Read(x)"]}});
        let once = with_rule(&cur, "mcp__cc_conductor__spawn_chat").unwrap();
        let twice = with_rule(&once, "mcp__cc_conductor__spawn_chat").unwrap();
        assert_eq!(allow_rules(&twice), vec!["Workflow", "mcp__cc_conductor__spawn_chat"]);
        assert_eq!(twice["env"]["A"], json!("1"));
        assert_eq!(twice["permissions"]["deny"], json!(["Read(x)"]));
    }

    #[test]
    fn a_file_with_no_permissions_block_gets_one() {
        let next = with_rule(&json!({}), "Workflow").unwrap();
        assert_eq!(allow_rules(&next), vec!["Workflow"]);
    }

    #[test]
    fn a_permissions_block_of_the_wrong_shape_is_not_overwritten() {
        assert!(with_rule(&json!({"permissions": []}), "Workflow").is_err());
        assert!(with_rule(&json!({"permissions": {"allow": "x"}}), "Workflow").is_err());
    }

    #[test]
    fn removing_a_rule_drops_only_that_one() {
        let cur = json!({"permissions": {"allow": ["a", "b", "c"]}});
        assert_eq!(allow_rules(&without_rule(&cur, "b")), vec!["a", "c"]);
        assert_eq!(allow_rules(&without_rule(&cur, "zzz")), vec!["a", "b", "c"]);
    }

    #[test]
    fn a_global_rule_is_written_through_a_symlinked_settings_file_without_replacing_the_link() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        let real = tmp.path().join("real-settings.json");
        std::fs::write(&real, r#"{"env":{"A":"1"},"permissions":{"allow":["Workflow"]}}"#).unwrap();
        let link = home.join(".claude").join("settings.json");
        #[cfg(unix)]
        std::os::unix::fs::symlink(&real, &link).unwrap();
        #[cfg(windows)]
        if std::os::windows::fs::symlink_file(&real, &link).is_err() {
            // Creating a symlink needs Developer Mode on Windows; the plain-file case below still runs.
            std::fs::copy(&real, &link).unwrap();
        }
        let path = global_path(&home);
        let next = with_rule(&read_settings(&path).unwrap(), "mcp__cc_conductor__spawn_chat").unwrap();
        write_settings(&path, &next).unwrap();
        let through_link = allow_rules(&read_settings(&link).unwrap());
        assert_eq!(through_link, vec!["Workflow", "mcp__cc_conductor__spawn_chat"]);
        if std::fs::symlink_metadata(&link).unwrap().file_type().is_symlink() {
            assert_eq!(allow_rules(&read_settings(&real).unwrap()), through_link, "the real file took the write");
        }
    }

    #[test]
    fn a_project_rule_goes_to_the_uncommitted_local_settings_file() {
        let tmp = tempfile::tempdir().unwrap();
        let t = Target { scope: "project".into(), cwd: Some(tmp.path().to_string_lossy().into()) };
        let path = target_path(tmp.path(), &t).unwrap();
        assert!(path.ends_with(Path::new(".claude").join("settings.local.json")), "{path:?}");
        write_settings(&path, &with_rule(&read_settings(&path).unwrap(), "Bash(git status*)").unwrap()).unwrap();
        assert_eq!(allow_rules(&read_settings(&path).unwrap()), vec!["Bash(git status*)"]);
    }

    #[test]
    fn a_project_scope_needs_a_real_folder() {
        let t = Target { scope: "project".into(), cwd: Some("Z:/no/such/folder".into()) };
        assert!(target_path(Path::new("."), &t).is_err());
        assert!(target_path(Path::new("."), &Target { scope: "project".into(), cwd: None }).is_err());
    }

    #[test]
    fn a_settings_file_that_is_not_json_is_left_alone() {
        let tmp = tempfile::tempdir().unwrap();
        let p = tmp.path().join("s.json");
        std::fs::write(&p, "{ not json").unwrap();
        assert!(read_settings(&p).is_err());
    }
}
