//! The host half of a sub spawned from a main chat on a paired machine
//! (`docs/cross-machine-subchats.md`, "Wire"): `sub_git_have` and `sub_spawn`.
//!
//! The home asks which of its commits this clone already has, ships a bundle of
//! the rest (a writing sub only), and then asks for the sub. Here the sub gets its
//! own worktree at the home's commit, a row (`subchat_of` the home's main chat, a
//! chat that is not in this registry), a brief whose [`HomeRef`] names the home
//! machine from the transport of the call, and a launch through the same held
//! launch every worktree sub uses. Both methods are machine-only (`M`): the caller
//! is `ctx.transport`'s machine, never anything a payload says.
//!
//! A read-only sub runs in the matched project folder itself, as a local one does,
//! so it needs no commits shipped. A scratch sub (`SubSpawn.scratch`, an offloaded
//! reader) runs in an empty folder of its own instead, and `sub_host_info` (registered
//! beside these through `scratch`) tells the home whether and how much room there is.

use super::{git_sync, project_match};
use crate::daemon::rpc::{ConnectionContext, Router, RpcError, Transport};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::spawn::SubPlan;
use crate::daemon::subchats::{held, worktree, HomeRef, SubchatBrief};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;

mod spawn;
use spawn::*;

/// Longest first message a peer may hand a sub. A brief and its extra context fit
/// far inside it; it only stops a peer filling the chat-config with megabytes.
const MAX_FIRST_MESSAGE: usize = 200_000;
const MAX_NAME: usize = 200;
const MAX_ID: usize = 100;

/// How a registered sub is started: production runs the held launch in the
/// background (a bootstrap script can take minutes, and the home's call must not
/// wait on it); a test passes one that starts no `claude`.
pub type Starter = Arc<dyn Fn(&Arc<DaemonState>, &str) + Send + Sync>;

pub fn production_starter() -> Starter {
    Arc::new(|state, sub_id| {
        let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
        let (state, sub_id) = (state.clone(), sub_id.to_string());
        handle.spawn(async move { crate::daemon::subchats::writers::run_start(&state, crate::daemon::subchats::writers::Start::Launch { sub_id }).await });
    })
}

/// Registers the two methods with the production starter.
pub fn register(router: &mut Router, state: Arc<DaemonState>) {
    register_with(router, state, production_starter());
}

/// [`register`] with the way a sub is started passed in.
pub fn register_with(router: &mut Router, state: Arc<DaemonState>, start: Starter) {
    router.register("sub_git_have", {
        let state = state.clone();
        move |params, ctx| {
            let state = state.clone();
            async move {
                let req: HaveParams = decode(params)?;
                have(&state, &ctx, req).await
            }
        }
    });
    super::scratch::register(router);
    router.register("sub_spawn", move |params, ctx| {
        let (state, start) = (state.clone(), start.clone());
        async move {
            let req: SubSpawn = decode(params)?;
            spawn(&state, &start, &ctx, req).await
        }
    });
}

fn decode<T: for<'de> Deserialize<'de>>(params: Option<Value>) -> Result<T, RpcError> {
    serde_json::from_value(params.unwrap_or(Value::Null)).map_err(|e| RpcError::invalid_params(e.to_string()))
}

/// The caller's machine, from the transport. A phone, the desktop pipe or anything
/// else is refused.
pub(super) fn peer_of(ctx: &ConnectionContext, method: &str) -> Result<String, RpcError> {
    match &ctx.transport {
        Transport::PeerMachine(id) => Ok(id.clone()),
        _ => Err(RpcError::invalid_params(format!("{method} is only callable by a peer machine"))),
    }
}

/// Which folder on this machine a sub's repository is.
#[derive(Debug, Default, Deserialize)]
pub struct RepoSel {
    /// The home's normalised origin URL (`project_match::origin_of`, never the raw
    /// URL, which can carry a token).
    #[serde(default)]
    pub origin: Option<String>,
    /// A folder on this machine the main chat named after the origin match failed.
    #[serde(default)]
    pub machine_cwd: Option<String>,
}

#[derive(Debug, Deserialize)]
struct HaveParams {
    repo: RepoSel,
    #[serde(default)]
    candidates: Vec<String>,
}

/// What this machine calls itself, for the refusal texts a main chat reads.
fn own_label(state: &DaemonState) -> String {
    state.machines.get().and_then(|r| r.self_machine()).map(|m| m.label).filter(|l| !l.trim().is_empty()).unwrap_or_else(|| "that machine".to_string())
}

/// The project folder `sel` names, or why not. A refusal says what this machine
/// has, so the main chat can ask Joe which folder it is.
pub fn resolve_repo(state: &DaemonState, sel: &RepoSel) -> Result<PathBuf, String> {
    let projects = state.settings.snapshot().projects;
    let label = own_label(state);
    if let Some(cwd) = sel.machine_cwd.as_deref().map(str::trim).filter(|c| !c.is_empty()) {
        // Only a registered project, like a plain `spawn_chat` from a peer: `claude`
        // runs with this folder, so an unchecked one would let a peer pick any readable path.
        return crate::daemon::methods::spawn_chat::known_project_root(Path::new(cwd), &projects)
            .ok_or_else(|| format!("{cwd} is not a registered project on {label}; {}", project_list(&projects, &label)));
    }
    // Already the home's normalised form (the wire carries `origin_of`, never the raw URL),
    // which `match_projects` compares the projects' own normalised origins against.
    let Some(want) = sel.origin.as_deref().map(str::trim).filter(|o| !o.is_empty()) else {
        return Err(format!(
            "the main chat's project has no git origin to match a project on {label} by. Ask Joe which folder on {label} it is, then call spawn_chat again with machine_cwd set to it; {}",
            project_list(&projects, &label)
        ));
    };
    let candidates: Vec<(PathBuf, Option<String>)> = projects.iter().map(|p| (p.path.clone(), project_match::origin_url(&p.path))).collect();
    match project_match::match_projects(&want, &candidates) {
        project_match::Match::One(path) => Ok(path),
        project_match::Match::None => Err(format!(
            "No project on {label} has the git origin {want}. Ask Joe which folder on {label} it is (or to set the project up there first), then call spawn_chat again with machine_cwd set to that folder; {}",
            project_list(&projects, &label)
        )),
        project_match::Match::Many(found) => Err(format!(
            "More than one project on {label} has the git origin {want}: {}. Ask Joe which one it is, then call spawn_chat again with machine_cwd set to its folder.",
            found.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join(", ")
        )),
    }
}

fn project_list(projects: &[crate::types::ProjectConfig], label: &str) -> String {
    if projects.is_empty() {
        return format!("{label} has no projects registered.");
    }
    format!("the projects registered on {label} are {}.", projects.iter().map(|p| format!("{} ({})", p.name, p.path.display())).collect::<Vec<_>>().join(", "))
}

async fn have(state: &Arc<DaemonState>, ctx: &ConnectionContext, req: HaveParams) -> Result<Value, RpcError> {
    peer_of(ctx, "sub_git_have")?;
    let repo = resolve_blocking(state, req.repo).await.map_err(RpcError::invalid_params)?;
    let found = tokio::task::spawn_blocking(move || git_sync::first_have(&repo, &req.candidates))
        .await
        .map_err(|e| RpcError::internal(e.to_string()))?;
    Ok(json!({ "ok": true, "have": found }))
}

pub(super) fn plain_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= MAX_ID && id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':'))
}

/// Daemon start, host side: clears the scratch refs and bundle files a crash can
/// leave in every repo a visiting sub works in. The home keeps a record of the
/// repos it ships bundles from (`records::sweep_at_start`); this machine has none,
/// so it reads them off the stored briefs that carry a `home`.
pub fn sweep_at_start() {
    for repo in visiting_repos() {
        if repo.is_dir() {
            git_sync::sweep_leftovers(&repo);
        }
    }
}

/// The distinct repo folders the visiting subs' worktrees belong to.
fn visiting_repos() -> Vec<PathBuf> {
    let mut repos: Vec<PathBuf> = Vec::new();
    for brief in crate::sessions::chat_config::sub_briefs().into_iter().map(|(_, b)| b).filter(|b| b.home.is_some()) {
        if let Some(info) = brief.worktree_at.filter(|i| !i.repo.is_empty()) {
            let repo = PathBuf::from(info.repo);
            if !repos.contains(&repo) {
                repos.push(repo);
            }
        }
    }
    repos
}

#[cfg(test)]
#[path = "host_tests.rs"]
mod tests;
