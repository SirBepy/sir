//! `/hooks/todo-tools`: HTTP half of `file_todo`, `claim_todo`, `release_todo`,
//! `complete_todo` and `list_todos`. The route owns what a pure store cannot know:
//! which repo's backlog the call is for and who the caller is. The rules themselves
//! live in `daemon::todos`.
//!
//! The repo is the caller's own project's main checkout, or a project the app
//! already knows named by `repo` (id, name or path), never a path of the model's
//! choosing and never a worktree: the backlog is gitignored, so a worktree has
//! none. The owner of a claim is the caller's session id plus its claude process,
//! taken from the daemon's own session map, never from the body.

use super::rejected_sends;
use super::validated_json::ValidatedJson;
use super::HookCtx;
use crate::daemon::todos::{self, tools, Env, FileStore, Owner};
use crate::settings::identity::{find_repo_root, normalize_path, resolve_project_id, worktree_main_repo};
use crate::types::ProjectConfig;
use axum::{extract::State as AxState, http::StatusCode, response::IntoResponse, Json};
use serde::Deserialize;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::Arc;

#[derive(Deserialize)]
pub(super) struct TodoToolsBody {
    session_id: String,
    /// Set by the MCP dispatch arm from the tool's own name.
    tool: String,
    /// A known project to act on instead of the caller's own.
    #[serde(default)]
    repo: Option<String>,
    /// Everything else the tool was called with.
    #[serde(flatten)]
    args: serde_json::Map<String, Value>,
}

pub(super) async fn on_todo_tools(
    AxState(ctx): AxState<Arc<HookCtx>>,
    ValidatedJson(body): ValidatedJson<TodoToolsBody>,
) -> impl IntoResponse {
    super::mark_mcp_tool_used(&ctx, &body.session_id);
    if !tools::TOOLS.contains(&body.tool.as_str()) {
        return rejected_sends::reply("/hooks/todo-tools", &body.session_id, format!("unknown todo tool {}", body.tool));
    }
    // The claimed session id is untrusted: the project and the owner come from what
    // the daemon holds for it.
    let Some(inst) = ctx.state.registry.get(&body.session_id) else {
        return rejected_sends::reply("/hooks/todo-tools", &body.session_id, "unknown caller");
    };
    let settings = ctx.state.settings.snapshot();
    // A guide read touches no backlog, so a chat outside any repo can still read one.
    let repo = if is_guide_read(&body.tool, &body.args) {
        PathBuf::new()
    } else {
        match resolve_repo(&settings.effective_projects(), &inst.cwd, body.repo.as_deref()) {
            Ok(r) => r,
            Err(e) => return rejected_sends::reply("/hooks/todo-tools", &body.session_id, e),
        }
    };
    // The daemon's own pid is never a fallback: it outlives every chat, so a claim
    // stamped with it would look held forever.
    // Only a call that writes a claim file stamps the pid; the others compare the session id.
    let session_pid = ctx.state.sessions.get(&body.session_id).map(|s| s.pid);
    let pid = match stamp_pid(session_pid, inst.pid, stamps_pid(&body.tool)) {
        Some(p) => p,
        None => return rejected_sends::reply("/hooks/todo-tools", &body.session_id, "this chat's claude process is not known yet; retry in a moment"),
    };
    let mut owner = Owner::of_process(&body.session_id, pid);
    // From the registry row, never the body: a sub completes the todos its own main chat claimed.
    if crate::daemon::subchats::is_sub(&inst) {
        owner.on_behalf_of = inst.subchat_of.clone();
    }
    let (tool, args, session) = (body.tool, Value::Object(body.args), body.session_id);
    let device = match device_for(&tool, &args, crate::project_dashboard::todo_ids::device_label_for_write) {
        Ok(d) => d,
        Err(e) => return rejected_sends::reply("/hooks/todo-tools", &session, e),
    };
    let state = ctx.state.clone();
    let out = tokio::task::spawn_blocking(move || {
        // Writes only: a read must not touch the repo's git config.
        if tool == tools::TOOL_FILE || tool == tools::TOOL_CLAIM {
            todos::exclude::ensure(&repo);
        }
        // A chat holds its claim while its session runs, whatever claude pid wrote the file.
        let live = |s: &str| holds_claims(state.sessions.contains_key(s), state.registry.get(s).as_ref());
        tools::run(&tool, &args, &FileStore::for_repo(&repo), &owner, &device, &Env::real_with_sessions(&live))
    })
    .await;
    match out {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => rejected_sends::reply("/hooks/todo-tools", &session, format!("todo tool failed: {e}")),
    }
}

/// Whether a chat still holds the claims it wrote. A running session does; so does a frozen
/// chat that was not ended or finished: an idle freeze kills its child and drops it from the
/// session map, but the chat wakes on the next send and has not let go of its work, so a
/// peer must not take its todo after 4 hours. Like a running chat's, that hold has no time
/// limit: it lasts until the chat is ended or finishes, and only then does the 4-hour stale
/// rule let a peer take the todo.
fn holds_claims(in_session_map: bool, row: Option<&crate::types::Instance>) -> bool {
    in_session_map || row.is_some_and(|i| i.frozen && i.ended_at.is_none() && i.end_reason.is_none() && !i.subchat_finished)
}

/// The device label a call runs under. `file_todo` mints an id from it and a bare-number
/// `claim_todo` resolves against it, so those need the machine's real label (`strict`
/// errors with the fix when it is missing); every other call only reads and keeps the
/// reader fallback.
fn device_for(tool: &str, args: &Value, strict: impl Fn() -> Result<String, String>) -> Result<String, String> {
    use crate::project_dashboard::todo_ids::{parse_wanted, Wanted};
    let named: Vec<&str> = match args.get("ids") {
        Some(Value::Array(a)) => a.iter().filter_map(Value::as_str).collect(),
        Some(Value::String(s)) => vec![s.as_str()],
        _ => Vec::new(),
    };
    let one = args.get("id").and_then(Value::as_str);
    let bare_claim = named.into_iter().chain(one).any(|i| matches!(parse_wanted(i), Some(Wanted::Bare(_))));
    if tool == tools::TOOL_FILE || (tool == tools::TOOL_CLAIM && bare_claim) {
        strict()
    } else {
        Ok(crate::project_dashboard::todo_ids::device_label())
    }
}

/// The live `claude` pid of the caller: the session map's, else the registry row's
/// (0 until a SessionStart hook lands). `None` when neither is known.
fn owner_pid(session_pid: Option<u32>, registry_pid: u32) -> Option<u32> {
    session_pid.filter(|p| *p != 0).or(Some(registry_pid).filter(|p| *p != 0))
}

/// The pid a todo call stamps, `None` meaning refuse. `session` is the session map's entry:
/// `Some(None)` is a running chat with no child of its own (a Google core or Codex chat runs in
/// the daemon), which has no pid to wait for, so it stamps 0 and its claim stays live through
/// its running session alone. A call that writes no claim never needs a pid.
fn stamp_pid(session: Option<Option<u32>>, registry_pid: u32, stamps: bool) -> Option<u32> {
    match owner_pid(session.flatten(), registry_pid) {
        Some(p) => Some(p),
        None if stamps && session != Some(None) => None,
        None => Some(0),
    }
}

/// `file_todo` and `claim_todo` write a claim file carrying the owner's pid.
fn stamps_pid(tool: &str) -> bool {
    tool == tools::TOOL_FILE || tool == tools::TOOL_CLAIM
}

/// `list_todos` with a `guide` reads shipped text and never the repo's backlog.
fn is_guide_read(tool: &str, args: &serde_json::Map<String, Value>) -> bool {
    tool == tools::TOOL_LIST && args.get("guide").and_then(Value::as_str).is_some_and(|g| !g.trim().is_empty())
}

/// The repo folder whose `.claude/todos` the call acts on.
pub(super) fn resolve_repo(projects: &[ProjectConfig], cwd: &Path, repo: Option<&str>) -> Result<PathBuf, String> {
    if let Some(named) = repo.map(str::trim).filter(|r| !r.is_empty()) {
        let key = normalize_path(Path::new(named));
        return projects
            .iter()
            .find(|p| p.id == named || p.name.eq_ignore_ascii_case(named) || normalize_path(&p.path) == key)
            .map(|p| main_checkout(&p.path))
            .ok_or_else(|| {
                let known: Vec<&str> = projects.iter().map(|p| p.name.as_str()).collect();
                format!("repo {named:?} is not a project the app knows. Known: {}", known.join(", "))
            });
    }
    if let Some(id) = resolve_project_id(projects, cwd) {
        if let Some(p) = projects.iter().find(|p| p.id == id) {
            return Ok(main_checkout(&p.path));
        }
    }
    let root = find_repo_root(cwd).ok_or_else(|| "this chat is not in a git repo and no `repo` was given".to_string())?;
    Ok(main_checkout(&root))
}

/// The main checkout of `path` when it is a git worktree (a project can be registered at
/// one), else `path` itself: the backlog is gitignored, so a worktree never has one.
fn main_checkout(path: &Path) -> PathBuf {
    worktree_main_repo(path).unwrap_or_else(|| path.to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::daemon::state::DaemonState;
    use crate::types::Settings;
    use serde_json::json;

    fn project(id: &str, name: &str, path: &Path) -> ProjectConfig {
        serde_json::from_value(json!({"id": id, "path": path, "name": name, "created_at": "2026-12-24"})).unwrap()
    }

    #[test]
    fn a_named_repo_must_be_a_known_project_by_id_name_or_path() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let ps = [project("p-a", "Alpha", a.path()), project("p-b", "Beta", b.path())];
        assert_eq!(resolve_repo(&ps, a.path(), Some("Beta")).unwrap(), b.path());
        assert_eq!(resolve_repo(&ps, a.path(), Some("p-b")).unwrap(), b.path());
        assert_eq!(resolve_repo(&ps, a.path(), Some(b.path().to_str().unwrap())).unwrap(), b.path());
        let e = resolve_repo(&ps, a.path(), Some("C:/Windows")).unwrap_err();
        assert!(e.contains("not a project the app knows") && e.contains("Alpha"), "{e}");
    }

    #[test]
    fn a_worktree_chat_acts_on_its_projects_main_checkout() {
        let dir = tempfile::tempdir().unwrap();
        let main = dir.path().join("main");
        let wt = main.join(".claude").join("worktrees").join("sub-1").join("tree");
        std::fs::create_dir_all(main.join(".git").join("worktrees").join("tree")).unwrap();
        std::fs::create_dir_all(&wt).unwrap();
        std::fs::write(wt.join(".git"), format!("gitdir: {}\n", main.join(".git").join("worktrees").join("tree").display())).unwrap();
        let ps = [project("p-m", "Main", &main)];
        assert_eq!(resolve_repo(&ps, &wt, None).unwrap(), main);
        // And with no registered project the main checkout is still found from the tree.
        assert_eq!(normalize_path(&resolve_repo(&[], &wt, None).unwrap()), normalize_path(&main));
        // pc-1996 (d): a project registered at the worktree itself still acts on the main checkout.
        let at_tree = [project("p-w", "Tree", &wt)];
        assert_eq!(normalize_path(&resolve_repo(&at_tree, &wt, None).unwrap()), normalize_path(&main));
        assert_eq!(normalize_path(&resolve_repo(&at_tree, dir.path(), Some("Tree")).unwrap()), normalize_path(&main));
    }

    #[test]
    fn the_owner_pid_is_never_the_daemons_own() {
        assert_eq!(owner_pid(Some(41), 7), Some(41));
        assert_eq!(owner_pid(Some(0), 7), Some(7));
        assert_eq!(owner_pid(None, 7), Some(7));
        assert_eq!(owner_pid(None, 0), None, "no known pid means refuse, not the daemon's pid");
    }

    #[test]
    fn a_chat_with_no_child_of_its_own_claims_with_pid_zero_and_an_unstarted_one_is_refused() {
        assert_eq!(stamp_pid(Some(None), 0, true), Some(0), "an in-process chat has no pid to wait for");
        assert_eq!(stamp_pid(None, 0, true), None, "a chat whose claude pid is not known yet retries");
        assert_eq!(stamp_pid(Some(Some(0)), 0, true), None);
        assert_eq!(stamp_pid(None, 0, false), Some(0), "a call that writes no claim needs no pid");
        assert_eq!(stamp_pid(Some(Some(41)), 7, true), Some(41));
    }

    /// pc-2043: an idle-frozen chat is out of the session map but keeps its claims; an ended
    /// or finished one does not.
    #[test]
    fn a_frozen_chat_keeps_its_claims_and_an_ended_one_lets_go() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        st.registry.upsert_interactive("tt-frozen", Path::new("."), "proj", "2026-12-25T00:00:00Z");
        let row = || st.registry.get("tt-frozen");
        assert!(holds_claims(true, None), "a running session holds");
        assert!(!holds_claims(false, row().as_ref()), "a row that is neither running nor frozen does not");
        st.registry.set_frozen("tt-frozen", true);
        assert!(holds_claims(false, row().as_ref()), "frozen, not ended: it wakes on the next send");
        st.registry.set_subchat_finished("tt-frozen", true);
        assert!(!holds_claims(false, row().as_ref()), "a finished sub holds nothing");
        assert!(!holds_claims(false, None));
    }

    #[test]
    fn only_the_tools_that_write_a_claim_need_a_known_pid() {
        for (tool, needs) in [("file_todo", true), ("claim_todo", true), ("release_todo", false), ("complete_todo", false), ("list_todos", false)] {
            assert_eq!(stamps_pid(tool), needs, "{tool}");
        }
    }

    #[test]
    fn only_file_and_a_bare_number_claim_need_the_strict_device_label() {
        let missing = || Err("no label".to_string());
        assert!(device_for("file_todo", &json!({}), missing).is_err());
        assert!(device_for("claim_todo", &json!({"ids": ["1407"]}), missing).is_err());
        assert!(device_for("claim_todo", &json!({"id": "1407-slug"}), missing).is_err());
        assert!(device_for("claim_todo", &json!({"ids": ["pc-1407"]}), missing).is_ok());
        assert!(device_for("list_todos", &json!({}), missing).is_ok());
        assert!(device_for("release_todo", &json!({"ids": ["1407"]}), missing).is_ok());
        assert_eq!(device_for("file_todo", &json!({}), || Ok("mac".to_string())).unwrap(), "mac");
    }

    #[test]
    fn only_a_list_with_a_guide_skips_the_repo() {
        let with = |v: Value| v.as_object().unwrap().clone();
        assert!(is_guide_read("list_todos", &with(json!({"guide": "format"}))));
        assert!(!is_guide_read("list_todos", &with(json!({"guide": " "}))));
        assert!(!is_guide_read("list_todos", &with(json!({}))));
        assert!(!is_guide_read("claim_todo", &with(json!({"guide": "format"}))));
    }

    #[test]
    fn a_cwd_outside_any_repo_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        assert!(resolve_repo(&[], dir.path(), None).unwrap_err().contains("not in a git repo"));
    }

    fn ctx() -> Arc<HookCtx> {
        Arc::new(HookCtx { state: DaemonState::new(new_session_map(), SettingsCache::new(Settings::default())) })
    }

    #[tokio::test]
    async fn an_unknown_session_is_refused_not_trusted() {
        let body: TodoToolsBody = serde_json::from_value(json!({"session_id": "nobody", "tool": "list_todos"})).unwrap();
        let resp = on_todo_tools(AxState(ctx()), ValidatedJson(body)).await.into_response();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let v: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["ok"], false);
        assert!(v["error"].as_str().unwrap().contains("unknown caller"));
    }

    #[test]
    fn the_body_keeps_every_tool_argument_beside_its_own_fields() {
        let b: TodoToolsBody =
            serde_json::from_value(json!({"session_id": "s", "tool": "file_todo", "repo": "Alpha", "title": "T", "sections": []})).unwrap();
        assert_eq!(b.repo.as_deref(), Some("Alpha"));
        assert_eq!(b.args["title"], "T");
        assert!(!b.args.contains_key("tool") && !b.args.contains_key("repo"));
    }
}
