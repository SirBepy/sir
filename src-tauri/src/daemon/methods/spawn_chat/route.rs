//! Routing rules (`crate::routing`) for an ordinary chat's spawn: the account,
//! model and effort a plain `spawn_chat`, a `respawn` of a main chat or a
//! scheduled new chat opens on.

use super::resolve_model_effort;
use crate::daemon::state::DaemonState;
use crate::routing::{self, Applied, Explicit};
use crate::sessions::chat_config::ChatConfig;
use std::sync::Arc;

/// The kind of a new chat: `main_chat` when it becomes a subchats-mode main chat
/// (a `respawn` of one, or a scheduled chat that turns the mode on), else
/// `new_chat`.
pub(crate) fn plain_kind(becomes_main_chat: bool) -> &'static str {
    if becomes_main_chat { "main_chat" } else { "new_chat" }
}

pub(crate) struct PlainRoute {
    pub model: String,
    pub effort: String,
    /// The account a rule picked; `None` keeps the caller's own.
    pub account_id: Option<String>,
    pub applied: Option<Applied>,
}

/// `model` and `effort` are what the caller named; a `respawn` also counts its own
/// (it continues the same work), so a rule can move a successor's account but not
/// override the model it was already running. With no rule for `kind` this is
/// `resolve_model_effort` and nothing else, and the accounts file is read only
/// when the inherited account is an Endpoint one - its model must come from the
/// account's own list, never the Claude tier default (pc-1836).
///
/// `explicit_account` is an account the caller picked by hand (the new-chat picker):
/// it beats a rule, where `inherited.account_id` is only what the chat would run on
/// anyway. A rule never moves a chat onto an API-credit account (`routing::drop_unroutable`);
/// a Google or ChatGPT account it names is used.
pub(crate) fn route_plain(
    state: &Arc<DaemonState>,
    cwd: &std::path::Path,
    kind: &str,
    inherited: &ChatConfig,
    explicit_account: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    respawn: bool,
) -> Result<PlainRoute, String> {
    let settings = state.settings.snapshot();
    let project = routing::project_for(&settings, cwd);
    if !routing::has_rules(&settings, project, kind) {
        let (mut model, effort) = resolve_model_effort(state, cwd, model, effort, inherited, respawn);
        if let Some(id) = Some(inherited.account_id.as_str()).filter(|a| !a.trim().is_empty()) {
            let accounts = crate::accounts::load_registry();
            if let Some(list) = accounts
                .iter()
                .find(|a| a.id == id)
                .and_then(|a| a.endpoint.as_ref())
                .map(|e| &e.models)
                .filter(|l| !l.is_empty())
            {
                if !list.iter().any(|m| m == &model) {
                    model = list[0].clone();
                }
            }
        }
        return Ok(PlainRoute { model, effort, account_id: None, applied: None });
    }
    let accounts = crate::accounts::load_registry();
    fn nonblank(v: &str) -> Option<&str> {
        Some(v).filter(|s| !s.trim().is_empty())
    }
    let own = |named: Option<&'_ str>, inherited: &str| -> Option<String> {
        named.and_then(nonblank).or_else(|| nonblank(inherited).filter(|_| respawn)).map(str::to_string)
    };
    let (m, e) = (own(model, &inherited.model), own(effort, &inherited.effort));
    let base = nonblank(&inherited.account_id);
    let probe = routing::limits::prober(state, settings.poll_interval_secs);
    let mut r = routing::resolve_with(&settings, project, &accounts, kind, base, Explicit { account_id: explicit_account, model: m.as_deref(), effort: e.as_deref(), ..Default::default() }, &probe);
    routing::drop_unroutable(&mut r, &accounts);
    // A rule that put the chat on a Google or ChatGPT account: the Claude tier the app would default
    // to is no model there, so the account's own default model and an effort it offers are used.
    let harness = r.account_id.as_deref().filter(|_| r.sources.account != routing::Source::Explicit).and_then(|id| accounts.iter().find(|a| a.id == id && a.is_harness()));
    // Its Err is the spawn's: an account with no usable model must not fall back to a Claude tier id.
    let (model, effort) = match harness {
        Some(a) => {
            let (model, effort, notes) = crate::daemon::subchats::spawn::harness_launch(a, r.model.as_deref(), r.effort.as_deref(), r.sources.model, false)?;
            r.notes.extend(notes);
            (model, effort)
        }
        None => resolve_model_effort(state, cwd, r.model.as_deref(), r.effort.as_deref(), inherited, respawn),
    };
    let applied = Applied::of(kind, &r, &model, &effort, Vec::new());
    Ok(PlainRoute { model, effort, account_id: r.account_id, applied })
}

/// [`route_plain`] for a chat the app starts itself (`start_session`'s new chat, "Turn
/// into a project"): `None` when no rule exists for `kind`, so the caller keeps its own
/// account, model and effort untouched, as it did before routing was wired in.
pub(crate) fn route_started(
    state: &Arc<DaemonState>,
    cwd: &std::path::Path,
    kind: &str,
    inherited: &ChatConfig,
    explicit_account: Option<&str>,
    model: Option<&str>,
    effort: Option<&str>,
    respawn: bool,
) -> Result<Option<PlainRoute>, String> {
    let settings = state.settings.snapshot();
    let project = routing::project_for(&settings, cwd);
    if !routing::has_rules(&settings, project, kind) {
        return Ok(None);
    }
    route_plain(state, cwd, kind, inherited, explicit_account, model, effort, respawn).map(Some)
}

#[cfg(test)]
mod tests;
