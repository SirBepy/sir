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
    let repo = match resolve_repo(&settings.effective_projects(), &inst.cwd, body.repo.as_deref()) {
        Ok(r) => r,
        Err(e) => return rejected_sends::reply("/hooks/todo-tools", &body.session_id, e),
    };
    // The session map's pid is the live `claude`; the registry row's is 0 until a
    // SessionStart hook lands. The daemon's own pid is the last resort, so a claim
    // never carries a pid nothing could ever match.
    let pid = ctx.state.sessions.get(&body.session_id).and_then(|s| s.pid).filter(|p| *p != 0).or(Some(inst.pid).filter(|p| *p != 0)).unwrap_or_else(std::process::id);
    let owner = Owner::of_process(&body.session_id, pid);
    let (tool, args, session) = (body.tool, Value::Object(body.args), body.session_id);
    let out = tokio::task::spawn_blocking(move || {
        // Writes only: a read must not touch the repo's git config.
        if tool == tools::TOOL_FILE || tool == tools::TOOL_CLAIM {
            todos::exclude::ensure(&repo);
        }
        tools::run(&tool, &args, &FileStore::for_repo(&repo), &owner, &crate::project_dashboard::todo_ids::device_label(), &Env::real())
    })
    .await;
    match out {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => rejected_sends::reply("/hooks/todo-tools", &session, format!("todo tool failed: {e}")),
    }
}

/// The repo folder whose `.claude/todos` the call acts on.
pub(super) fn resolve_repo(projects: &[ProjectConfig], cwd: &Path, repo: Option<&str>) -> Result<PathBuf, String> {
    if let Some(named) = repo.map(str::trim).filter(|r| !r.is_empty()) {
        let key = normalize_path(Path::new(named));
        return projects
            .iter()
            .find(|p| p.id == named || p.name.eq_ignore_ascii_case(named) || normalize_path(&p.path) == key)
            .map(|p| p.path.clone())
            .ok_or_else(|| {
                let known: Vec<&str> = projects.iter().map(|p| p.name.as_str()).collect();
                format!("repo {named:?} is not a project the app knows. Known: {}", known.join(", "))
            });
    }
    if let Some(id) = resolve_project_id(projects, cwd) {
        if let Some(p) = projects.iter().find(|p| p.id == id) {
            return Ok(p.path.clone());
        }
    }
    let root = find_repo_root(cwd).ok_or_else(|| "this chat is not in a git repo and no `repo` was given".to_string())?;
    Ok(worktree_main_repo(&root).unwrap_or(root))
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
