//! What the read RPCs need from the running daemon: the stored groups, the
//! known projects, and every live chat with its derived status. Gathered once
//! per call so the pure builders in `project_dashboard::*` see one consistent
//! moment.

use super::ensure_seeded;
use crate::daemon::state::DaemonState;
use crate::project_dashboard::snapshot_parts::{chat_status, parse_ms, prompt_sessions};
use crate::project_dashboard::targets::ProjectInfo;
use crate::project_dashboard::types::cwd_key;
use crate::project_dashboard::{store, GroupDef};
use crate::types::Instance;
use std::collections::HashSet;

pub(super) struct LiveChat {
    pub inst: Instance,
    pub status: &'static str,
}

impl LiveChat {
    pub fn title(&self) -> String {
        self.inst.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| "New chat".to_string())
    }

    /// Last event for a running chat, else when it started: "how long has it
    /// been in this state" is what the row shows.
    pub fn at_ms(&self) -> i64 {
        self.inst
            .last_event_at
            .as_deref()
            .and_then(parse_ms)
            .or_else(|| parse_ms(&self.inst.started_at))
            .unwrap_or(0)
    }
}

pub(super) struct Gathered {
    pub groups: Vec<GroupDef>,
    pub projects: Vec<ProjectInfo>,
    pub live: Vec<LiveChat>,
    pub now_ms: i64,
}

/// Jarvis and its workers live outside the Chats list, so they stay out of the
/// dashboard's counts too, and so does a project main chat's hidden sub: it has no row anywhere.
/// A sub of Jarvis does count: Jarvis is every project's main chat, so its subs are the chats
/// of the projects they run in (Joe, 2026-12-28). A put-away main chat is closed (`hidden_at`),
/// so it is no live chat either; its own subs are subs already.
fn counts_as_live(i: &Instance, jarvis_ids: &HashSet<&str>) -> bool {
    i.end_reason.is_none()
        && i.ended_at.is_none()
        && !i.jarvis
        && i.worker_of.is_none()
        && i.subchat_of.as_deref().is_none_or(|main| jarvis_ids.contains(main))
        && i.hidden_at.is_none()
}

/// The ids of every Jarvis row in `rows`.
fn jarvis_ids(rows: &[Instance]) -> HashSet<&str> {
    rows.iter().filter(|i| i.jarvis).map(|i| i.session_id.as_str()).collect()
}

pub(super) async fn gather(state: &DaemonState) -> Gathered {
    ensure_seeded(state);
    let groups = store::load().groups;
    // Same two exclusions the project pickers apply: Jarvis's home folder and
    // scratch dirs are never something to open a dashboard for.
    let jarvis = crate::settings::paths::data_dir().ok().map(|d| cwd_key(&d.join("jarvis-home").to_string_lossy()));
    let projects: Vec<ProjectInfo> = state
        .settings
        .snapshot()
        .projects
        .iter()
        .filter(|p| !crate::settings::identity::is_ephemeral_root_path(&p.path))
        .filter(|p| jarvis.as_ref().is_none_or(|j| *j != cwd_key(&p.path.to_string_lossy())))
        .map(|p| ProjectInfo {
            id: p.id.clone(),
            path: p.path.to_string_lossy().into_owned(),
            name: p.name.clone(),
            last_active_ms: p.last_active_at.as_deref().and_then(parse_ms).unwrap_or(0),
            exists: p.path.exists(),
        })
        .collect();
    let prompts = prompt_sessions(&state.list_prompts().await);
    let rows = state.registry.list();
    let jarvis_ids = jarvis_ids(&rows);
    let live = rows
        .iter()
        .filter(|i| counts_as_live(i, &jarvis_ids))
        .cloned()
        .map(|inst| {
            let status = chat_status(inst.awaiting.as_deref(), inst.busy, prompts.contains(&inst.session_id));
            LiveChat { inst, status }
        })
        .collect();
    Gathered { groups, projects, live, now_ms: chrono::Utc::now().timestamp_millis() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sessions::registry::Registry;

    #[test]
    fn a_hidden_sub_is_not_counted_as_a_live_chat() {
        let registry = Registry::new();
        let here = std::path::Path::new(".");
        registry.upsert_interactive("main", here, "proj", "2026-11-05T00:00:00Z");
        registry.upsert_interactive("sub", here, "proj", "2026-11-05T00:00:00Z");
        registry.set_subchat_of("sub", Some("main".into()));
        assert_eq!(live_ids(&registry), vec!["main".to_string()]);
    }

    #[test]
    fn a_sub_of_jarvis_is_a_live_chat_of_its_project() {
        let registry = Registry::new();
        let here = std::path::Path::new(".");
        registry.upsert_interactive("jarvis", here, "jarvis-home", "2026-12-28T00:00:00Z");
        registry.set_jarvis("jarvis", true);
        registry.upsert_interactive("sub", here, "proj", "2026-12-28T00:00:00Z");
        registry.set_subchat_of("sub", Some("jarvis".into()));
        assert_eq!(live_ids(&registry), vec!["sub".to_string()]);
    }

    fn live_ids(registry: &Registry) -> Vec<String> {
        let rows = registry.list();
        let jarvis = jarvis_ids(&rows);
        let mut ids: Vec<String> =
            rows.iter().filter(|i| counts_as_live(i, &jarvis)).map(|i| i.session_id.clone()).collect();
        ids.sort();
        ids
    }

    #[test]
    fn a_put_away_main_chat_is_not_counted_as_a_live_chat() {
        let registry = Registry::new();
        let here = std::path::Path::new(".");
        registry.upsert_interactive("open", here, "proj", "2026-11-05T00:00:00Z");
        registry.upsert_interactive("away", here, "proj", "2026-11-05T00:00:00Z");
        registry.set_hidden_at("away", Some("2026-11-23T10:00:00Z".into()));
        assert_eq!(live_ids(&registry), vec!["open".to_string()]);
    }
}
