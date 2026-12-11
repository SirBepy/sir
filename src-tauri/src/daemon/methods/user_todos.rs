//! "Your Todos" RPCs and the shared handlers behind them. Same trust model as
//! `methods::channel`: the project comes from the CALLER'S OWN registry entry,
//! never an argument. `pub(crate)` because `hooks_server::user_todos` also
//! calls these directly, with no Router in scope.

use super::channel::{caller_project, display_name};
use super::group_repos::{merged_repos, GroupRepo};
use super::injection_util::{append_capped, short};
use crate::daemon::rpc::{Router, RpcError};
use crate::daemon::state::DaemonState;
use crate::sessions::user_todos::{TodoState, UserTodo};
use crate::sessions::{chat_config, user_todos};
use serde_json::{json, Value};
use std::sync::Arc;

/// Hard ceiling: this text is rebuilt into EVERY turn of every session here.
const MAX_INJECTED: usize = 20;

/// Tells every window this project's cards moved. The panel also refetches on
/// open and on window focus, per `project_daemon_notifier_broadcast_lossy` -
/// this broadcast is the fast path, never the only one.
fn publish_changed(state: &Arc<DaemonState>, project_id: &str) {
    state.notifier.publish("user_todos_changed", json!({"project_id": project_id}));
}

fn parse_state(s: &str) -> Result<TodoState, String> {
    match s {
        "open" => Ok(TodoState::Open),
        "done" => Ok(TodoState::Done),
        "archived" => Ok(TodoState::Archived),
        other => Err(format!("unknown todo state: {other} (want open|done|archived)")),
    }
}

/// The repos whose cards a chat reads and writes: its own project, and for a
/// group's main chat every member repo (home first), the same rule Drafts use
/// (`group_repos::merged_repos`). `merged` is `Some` only in that second case,
/// which is also when each card is tagged with its repo.
struct Scope {
    own: String,
    merged: Option<Vec<GroupRepo>>,
}

impl Scope {
    fn of(state: &Arc<DaemonState>, session_id: &str) -> Result<Scope, String> {
        let own = caller_project(state, session_id)?;
        let merged = merged_repos(&state.settings.snapshot(), &own, session_id);
        Ok(Scope { own, merged })
    }

    fn project_ids(&self) -> Vec<String> {
        match &self.merged {
            Some(repos) => repos.iter().map(|r| r.id.clone()).collect(),
            None => vec![self.own.clone()],
        }
    }

    /// Every card in scope, oldest first within each repo, with its repo's name
    /// when the scope is a group's.
    fn cards(&self) -> Vec<(UserTodo, Option<GroupRepo>)> {
        match &self.merged {
            Some(repos) => repos
                .iter()
                .flat_map(|r| user_todos::list(&r.id).into_iter().map(move |t| (t, Some(r.clone()))))
                .collect(),
            None => user_todos::list(&self.own).into_iter().map(|t| (t, None)).collect(),
        }
    }
}

/// Accepts a full uuid or any unambiguous prefix of one, so the model can echo
/// back the short id it was given in the injected block. Returns the repo that
/// stores the card with its full id: with several repos in scope, an exact id
/// wins in the first repo that has it, else the prefix must be unique across all.
fn resolve_id(project_ids: &[String], id: &str) -> Result<(String, String), String> {
    if id.is_empty() {
        return Err("id is required".to_string());
    }
    let per_repo: Vec<(&String, Vec<UserTodo>)> = project_ids.iter().map(|p| (p, user_todos::list(p))).collect();
    if let Some((p, _)) = per_repo.iter().find(|(_, todos)| todos.iter().any(|t| t.id == id)) {
        return Ok(((*p).clone(), id.to_string()));
    }
    let mut hits = per_repo.iter().flat_map(|(p, todos)| todos.iter().filter(|t| t.id.starts_with(id)).map(move |t| (*p, &t.id)));
    match (hits.next(), hits.next()) {
        (Some((p, full)), None) => Ok((p.clone(), full.clone())),
        (Some(_), Some(_)) => Err(format!("ambiguous todo id: {id}")),
        _ => Err(format!("no such todo: {id}")),
    }
}

/// The project's cards plus this chat's saved column visibility, one round-trip.
/// Scope is NOT computed here: the frontend derives it from `origin_session_id`,
/// which is the whole point of not storing it. A group's main chat gets every
/// member repo's cards, each carrying extra `repo_id` and `repo_name` keys added
/// at list time (not on the stored `UserTodo`, so no migration and no generated
/// type, the same as a draft); any other chat gets its own repo's, untagged.
pub(crate) fn list_user_todos(state: &Arc<DaemonState>, session_id: &str) -> Result<Value, String> {
    let scope = Scope::of(state, session_id)?;
    let columns = chat_config::get(session_id).map(|c| c.todo_columns).unwrap_or_default();
    let mut todos: Vec<Value> = Vec::new();
    for (todo, repo) in scope.cards() {
        let mut v = serde_json::to_value(&todo).map_err(|e| e.to_string())?;
        if let Some(r) = repo {
            v["repo_id"] = json!(r.id);
            v["repo_name"] = json!(r.name);
        }
        todos.push(v);
    }
    Ok(json!({
        "todos": todos,
        "columns": columns,
    }))
}

/// The single `write_user_todo` MCP tool's four actions. Every one of them is
/// an AI-side change, so none of them clears `seen_by_origin`.
pub(crate) fn write_user_todo(
    state: &Arc<DaemonState>,
    session_id: &str,
    action: &str,
    id: &str,
    text: &str,
    reason: &str,
) -> Result<Value, String> {
    let scope = Scope::of(state, session_id)?;
    let projects = scope.project_ids();
    // A new card always lands in the caller's own repo; the other three reach the
    // repo that stores the card, which for a group's main chat may be a sibling.
    let (project_id, todo) = match action {
        "add" => {
            if text.trim().is_empty() {
                return Err("text is required to add a todo".to_string());
            }
            let label = display_name(state, session_id);
            (scope.own.clone(), user_todos::add(&scope.own, session_id, &label, text))
        }
        "rewrite" => {
            if text.trim().is_empty() {
                return Err("text is required to rewrite a todo".to_string());
            }
            let (owner, full) = resolve_id(&projects, id)?;
            let todo = user_todos::rewrite(&owner, &full, text).ok_or_else(|| format!("no such todo: {id}"))?;
            (owner, todo)
        }
        "done" => {
            let (owner, full) = resolve_id(&projects, id)?;
            let todo = user_todos::set_state(&owner, &full, TodoState::Done, true)
                .ok_or_else(|| format!("no such todo: {id}"))?;
            (owner, todo)
        }
        "drop" => {
            if reason.trim().is_empty() {
                return Err("reason is required to drop a todo".to_string());
            }
            let (owner, full) = resolve_id(&projects, id)?;
            let todo = user_todos::drop_todo(&owner, &full, reason).ok_or_else(|| format!("no such todo: {id}"))?;
            (owner, todo)
        }
        other => return Err(format!("unknown action: {other} (want add|rewrite|done|drop)")),
    };
    publish_changed(state, &project_id);
    Ok(json!({"ok": true, "todo": todo}))
}

/// Joe's own tick/untick from the panel. `by_ai: false` is what clears
/// `seen_by_origin` and therefore raises the notify CTA.
pub(crate) fn set_user_todo_state(
    state: &Arc<DaemonState>,
    session_id: &str,
    id: &str,
    next: &str,
) -> Result<Value, String> {
    let scope = Scope::of(state, session_id)?;
    let next = parse_state(next)?;
    let (owner, full) = resolve_id(&scope.project_ids(), id)?;
    set_state_in(state, &owner, &full, id, next)
}

/// Same tick/untick with the project named outright, for the dashboard, which
/// has no session to resolve one from. Only the desktop pipe reaches it (see
/// `project_dashboard`), so the caller-supplied `project_id` is trusted.
pub(crate) fn set_user_todo_state_for_project(
    state: &Arc<DaemonState>,
    project_id: &str,
    id: &str,
    next: &str,
) -> Result<Value, String> {
    let next = parse_state(next)?;
    let (owner, full) = resolve_id(&[project_id.to_string()], id)?;
    set_state_in(state, &owner, &full, id, next)
}

fn set_state_in(state: &Arc<DaemonState>, owner: &str, full: &str, asked: &str, next: TodoState) -> Result<Value, String> {
    let todo = user_todos::set_state(owner, full, next, false).ok_or_else(|| format!("no such todo: {asked}"))?;
    publish_changed(state, owner);
    Ok(json!({"ok": true, "todo": todo}))
}

/// The `Notify` button and the injection hook share this. Flips every card
/// authored by `origin_session_id` back to seen.
pub(crate) fn mark_todos_seen(
    state: &Arc<DaemonState>,
    session_id: &str,
    origin_session_id: &str,
) -> Result<Value, String> {
    let scope = Scope::of(state, session_id)?;
    let target = if origin_session_id.is_empty() { session_id } else { origin_session_id };
    let mut flipped = 0;
    for project_id in scope.project_ids() {
        let n = user_todos::mark_seen(&project_id, target);
        if n > 0 {
            publish_changed(state, &project_id);
        }
        flipped += n;
    }
    Ok(json!({"ok": true, "flipped": flipped}))
}

pub(crate) fn set_todo_columns(
    state: &Arc<DaemonState>,
    session_id: &str,
    columns: Vec<String>,
) -> Result<Value, String> {
    // Resolve the project purely to reject an unknown caller, same guard as
    // every other method here.
    caller_project(state, session_id)?;
    chat_config::set_todo_columns(session_id, columns.clone());
    Ok(json!({"ok": true, "columns": columns}))
}

pub(crate) fn clear_archived_todos(state: &Arc<DaemonState>, session_id: &str) -> Result<Value, String> {
    let scope = Scope::of(state, session_id)?;
    let mut removed = 0;
    for project_id in scope.project_ids() {
        let n = user_todos::clear_archived(&project_id);
        if n > 0 {
            publish_changed(state, &project_id);
        }
        removed += n;
    }
    Ok(json!({"ok": true, "removed": removed}))
}

/// `repo` names the card's repo, given only in a group's main chat where cards
/// from several repos share one list.
fn line_for(todo: &UserTodo, viewer_session_id: &str, repo: Option<&str>) -> String {
    let mut scope = if todo.origin_session_id == viewer_session_id {
        "this chat".to_string()
    } else {
        format!("chat: {}", todo.origin_label)
    };
    if let Some(repo) = repo {
        scope.push_str(&format!(", repo: {repo}"));
    }
    format!("- [{}] {} ({scope})", short(&todo.id), todo.text)
}

/// The per-turn `UserPromptSubmit` block, or None when nothing is open and
/// nothing changed. Callers MUST treat rendering as consumption: `mark_todos_seen`
/// runs in the same daemon call, which is what lets the notify CTA clear itself
/// without being clicked.
pub(crate) fn render_for_injection(state: &Arc<DaemonState>, session_id: &str) -> Option<String> {
    let scope = Scope::of(state, session_id).ok()?;
    let cards = scope.cards();

    let open: Vec<&(UserTodo, Option<GroupRepo>)> = cards.iter().filter(|(t, _)| t.state == TodoState::Open).collect();
    // Only cards THIS session authored can be "unseen by origin" from here.
    let changed: Vec<&UserTodo> = cards
        .iter()
        .map(|(t, _)| t)
        .filter(|t| !t.seen_by_origin && t.origin_session_id == session_id)
        .collect();
    if open.is_empty() && changed.is_empty() {
        return None;
    }

    let mut out = String::from(
        "[your-todos] Action items YOU owe the user, from this project's shared Todos panel. \
         He ticks them off there himself; you change them with the `write_user_todo` tool \
         (add|rewrite|done|drop), never by asking him to edit a list.\n",
    );
    if scope.merged.is_some() {
        out.push_str("This is a repo group: the list below merges every repo's cards, each line names its repo, and a new card is saved in this chat's own repo.\n");
    }
    if !open.is_empty() {
        out.push_str(&format!("Open ({}):\n", open.len()));
        append_capped(&mut out, &open, MAX_INJECTED, |(t, repo)| {
            line_for(t, session_id, repo.as_ref().map(|r| r.name.as_str()))
        });
    }
    if !changed.is_empty() {
        out.push_str("Changed by him since your last turn:\n");
        for t in changed.iter().take(MAX_INJECTED) {
            let what = match t.state {
                TodoState::Done => "ticked",
                TodoState::Open => "put back",
                TodoState::Archived => "archived",
            };
            out.push_str(&format!("- [{}] {what}: {}\n", short(&t.id), t.text));
        }
    }
    Some(out)
}

pub fn register_user_todos(router: &mut Router, state: Arc<DaemonState>) {
    #[derive(serde::Deserialize)]
    struct SessionOnly {
        session_id: String,
    }

    {
        let state = state.clone();
        router.register("list_user_todos", move |params, _ctx| {
            let state = state.clone();
            async move {
                let p: SessionOnly = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                list_user_todos(&state, &p.session_id).map_err(RpcError::internal)
            }
        });
    }
    {
        let state = state.clone();
        router.register("set_user_todo_state", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    session_id: String,
                    id: String,
                    state: String,
                }
                let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                set_user_todo_state(&state, &p.session_id, &p.id, &p.state).map_err(RpcError::internal)
            }
        });
    }
    {
        let state = state.clone();
        router.register("mark_todos_seen", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    session_id: String,
                    #[serde(default)]
                    origin_session_id: String,
                }
                let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                mark_todos_seen(&state, &p.session_id, &p.origin_session_id).map_err(RpcError::internal)
            }
        });
    }
    {
        let state = state.clone();
        router.register("set_todo_columns", move |params, _ctx| {
            let state = state.clone();
            async move {
                #[derive(serde::Deserialize)]
                struct P {
                    session_id: String,
                    #[serde(default)]
                    columns: Vec<String>,
                }
                let p: P = serde_json::from_value(params.unwrap_or(Value::Null))
                    .map_err(|e| RpcError::invalid_params(e.to_string()))?;
                set_todo_columns(&state, &p.session_id, p.columns).map_err(RpcError::internal)
            }
        });
    }
    router.register("clear_archived_todos", move |params, _ctx| {
        let state = state.clone();
        async move {
            let p: SessionOnly = serde_json::from_value(params.unwrap_or(Value::Null))
                .map_err(|e| RpcError::invalid_params(e.to_string()))?;
            clear_archived_todos(&state, &p.session_id).map_err(RpcError::internal)
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;

    fn test_state() -> Arc<DaemonState> {
        DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
    }

    fn registered() -> Arc<DaemonState> {
        let state = test_state();
        state.registry.upsert_interactive("s1", std::path::Path::new("."), "proj-1", "2026-08-19T00:00:00Z");
        state
    }

    #[test]
    fn every_method_rejects_an_unknown_caller() {
        let state = test_state();
        assert!(list_user_todos(&state, "ghost").is_err());
        assert!(write_user_todo(&state, "ghost", "add", "", "x", "").is_err());
        assert!(set_user_todo_state(&state, "ghost", "id", "done").is_err());
        assert!(mark_todos_seen(&state, "ghost", "").is_err());
        assert!(set_todo_columns(&state, "ghost", vec![]).is_err());
        assert!(clear_archived_todos(&state, "ghost").is_err());
    }

    #[test]
    fn unknown_action_and_state_are_rejected_by_name() {
        let state = registered();
        let err = write_user_todo(&state, "s1", "obliterate", "", "x", "").unwrap_err();
        assert!(err.contains("unknown action"), "got {err}");
        let err = set_user_todo_state(&state, "s1", "any", "sideways").unwrap_err();
        assert!(err.contains("unknown todo state"), "got {err}");
    }

    #[test]
    fn project_keyed_state_change_rejects_a_bad_state_and_an_unknown_todo() {
        let state = test_state();
        let err = set_user_todo_state_for_project(&state, "proj-none", "any", "sideways").unwrap_err();
        assert!(err.contains("unknown todo state"), "got {err}");
        let err = set_user_todo_state_for_project(&state, "proj-none", "no-such-id", "done").unwrap_err();
        assert!(err.contains("no such todo"), "got {err}");
    }

    #[test]
    fn add_requires_text_and_drop_requires_reason() {
        let state = registered();
        assert!(write_user_todo(&state, "s1", "add", "", "   ", "").is_err());
        assert!(write_user_todo(&state, "s1", "drop", "some-id", "", "  ").is_err());
    }

    #[test]
    fn parse_state_covers_every_variant() {
        assert_eq!(parse_state("open").unwrap(), TodoState::Open);
        assert_eq!(parse_state("done").unwrap(), TodoState::Done);
        assert_eq!(parse_state("archived").unwrap(), TodoState::Archived);
        assert!(parse_state("").is_err());
    }

    #[test]
    fn injected_line_marks_scope_from_the_viewer_not_a_stored_field() {
        let todo = UserTodo {
            id: "abcdef1234".to_string(),
            text: "grab a token".to_string(),
            origin_session_id: "s1".to_string(),
            origin_label: "push-notifs".to_string(),
            state: TodoState::Open,
            dropped: false,
            drop_reason: String::new(),
            previous_text: String::new(),
            by_ai: true,
            created_at: "2026-08-19T00:00:00Z".to_string(),
            updated_at: "2026-08-19T00:00:00Z".to_string(),
            seen_by_origin: true,
        };
        // Same card, two viewers, two different scopes - nothing stored changed.
        assert_eq!(line_for(&todo, "s1", None), "- [abcdef12] grab a token (this chat)");
        assert_eq!(line_for(&todo, "s2", None), "- [abcdef12] grab a token (chat: push-notifs)");
        assert_eq!(line_for(&todo, "s2", Some("zng-api")), "- [abcdef12] grab a token (chat: push-notifs, repo: zng-api)");
    }

    /// Two repos in one group (home "proj-1", sibling "proj-2") with the group's main chat "main" in the home.
    fn group_state() -> Arc<DaemonState> {
        let mut s = Settings::default();
        let mk = |id: &str, name: &str, main: Option<&str>| {
            let mut tmp = Settings::default();
            let (pid, _) = crate::settings::upsert_project_for_cwd(&mut tmp, std::path::Path::new("."), "2026-12-11T00:00:00Z");
            let mut p = tmp.projects.into_iter().find(|p| p.id == pid).unwrap();
            p.id = id.into();
            p.name = name.into();
            p.main_chat_id = main.map(str::to_string);
            p
        };
        s.projects = vec![mk("proj-1", "zng-app", Some("main")), mk("proj-2", "zng-api", None)];
        s.repo_groups = vec![crate::types::RepoGroup {
            id: "g1".into(),
            name: "Zirtue".into(),
            repos: vec!["proj-1".into(), "proj-2".into()],
            home_repo_id: "proj-1".into(),
            ..Default::default()
        }];
        let state = DaemonState::new(new_session_map(), SettingsCache::new(s));
        let at = std::path::Path::new(".");
        state.registry.upsert_interactive("main", at, "proj-1", "2026-12-11T00:00:00Z");
        state.registry.upsert_interactive("plain", at, "proj-1", "2026-12-11T00:00:00Z");
        state.registry.upsert_interactive("sib", at, "proj-2", "2026-12-11T00:00:00Z");
        state
    }

    fn texts(v: &Value) -> Vec<String> {
        v["todos"].as_array().unwrap().iter().map(|t| t["text"].as_str().unwrap().to_string()).collect()
    }

    #[test]
    fn the_group_main_chat_lists_every_repos_cards_tagged_and_a_plain_chat_lists_its_own_alone() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = group_state();
        write_user_todo(&state, "sib", "add", "", "from api", "").unwrap();
        write_user_todo(&state, "plain", "add", "", "from app", "").unwrap();

        let merged = list_user_todos(&state, "main").unwrap();
        let card = |text: &str| merged["todos"].as_array().unwrap().iter().find(|t| t["text"] == text).unwrap().clone();
        assert_eq!(card("from api")["repo_name"], "zng-api");
        assert_eq!(card("from api")["repo_id"], "proj-2");
        assert_eq!(card("from app")["repo_name"], "zng-app");

        let plain = list_user_todos(&state, "plain").unwrap();
        assert_eq!(texts(&plain), vec!["from app"]);
        assert!(plain["todos"][0].get("repo_id").is_none(), "a plain chat's cards carry no repo");
        assert_eq!(texts(&list_user_todos(&state, "sib").unwrap()), vec!["from api"]);
    }

    #[test]
    fn the_group_main_chat_ticks_and_rewrites_a_sibling_repos_card_in_that_repo() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = group_state();
        let added = write_user_todo(&state, "sib", "add", "", "from api", "").unwrap();
        let id = added["todo"]["id"].as_str().unwrap().to_string();

        // Joe's tick in the group main chat's panel lands in the sibling's own store.
        set_user_todo_state(&state, "main", &id, "done").unwrap();
        assert_eq!(user_todos::list("proj-2")[0].state, TodoState::Done);
        assert!(user_todos::list("proj-1").is_empty(), "nothing was copied into the home repo");

        // The model's own writes from the main chat reach it too, by short id.
        write_user_todo(&state, "main", "rewrite", &short(&id), "from api, reworded", "").unwrap();
        assert_eq!(user_todos::list("proj-2")[0].text, "from api, reworded");
        write_user_todo(&state, "main", "drop", &id, "", "not needed").unwrap();
        assert!(user_todos::list("proj-2")[0].dropped);

        // A card added from the main chat stays in the home repo.
        write_user_todo(&state, "main", "add", "", "home card", "").unwrap();
        assert_eq!(user_todos::list("proj-1").len(), 1);

        // A chat that is not the group's main chat cannot reach the sibling's card.
        let err = set_user_todo_state(&state, "plain", &id, "open").unwrap_err();
        assert!(err.contains("no such todo"), "got {err}");
        assert_eq!(user_todos::list("proj-2")[0].state, TodoState::Archived);
    }

    #[test]
    fn mark_seen_and_clear_archived_reach_every_repo_of_the_group_main_chat() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = group_state();
        let a = write_user_todo(&state, "sib", "add", "", "from api", "").unwrap();
        let id = a["todo"]["id"].as_str().unwrap().to_string();
        set_user_todo_state(&state, "main", &id, "done").unwrap();
        assert!(!user_todos::list("proj-2")[0].seen_by_origin, "Joe's tick raised the notify bar");
        let seen = mark_todos_seen(&state, "main", "sib").unwrap();
        assert_eq!(seen["flipped"], 1);
        assert!(user_todos::list("proj-2")[0].seen_by_origin);

        set_user_todo_state(&state, "main", &id, "archived").unwrap();
        let cleared = clear_archived_todos(&state, "main").unwrap();
        assert_eq!(cleared["removed"], 1);
        assert!(user_todos::list("proj-2").is_empty());
    }

    #[test]
    fn the_prompt_block_of_a_group_main_chat_names_every_repos_cards_and_a_plain_chats_does_not() {
        let _data = crate::daemon::subchats::TempDataDir::new();
        let state = group_state();
        write_user_todo(&state, "sib", "add", "", "from api", "").unwrap();
        write_user_todo(&state, "plain", "add", "", "from app", "").unwrap();

        let block = render_for_injection(&state, "main").unwrap();
        assert!(block.contains("from api") && block.contains("repo: zng-api"), "{block}");
        assert!(block.contains("from app") && block.contains("repo: zng-app"), "{block}");
        assert!(block.contains("Open (2)"), "{block}");

        let plain = render_for_injection(&state, "plain").unwrap();
        assert!(plain.contains("from app") && !plain.contains("from api") && !plain.contains("repo:"), "{plain}");
    }
}
