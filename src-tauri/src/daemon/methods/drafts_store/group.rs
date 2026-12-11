//! Drafts in a project group (docs/architecture/project-groups.md, step 6).
//! Drafts stay stored per repo; a group's main chat reads every member repo's
//! drafts as one list, each tagged with its repo. Which repos merge is
//! `group_repos::merged_repos`, shared with Your Todos.

use super::{list_for, MessageDraft};
use crate::daemon::methods::group_repos::merged_repos;
use crate::types::Settings;
use std::path::Path;

/// The repo that stores draft `id`: the caller's own project, else the sibling
/// repo of its group that holds it. An id found nowhere falls back to the
/// caller's project, so the usual "no such draft" error names it.
pub(super) fn owner_project(
    root: Option<&Path>,
    settings: &Settings,
    project_id: &str,
    session_id: &str,
    id: &str,
) -> String {
    let own = list_for(root, project_id);
    if own.iter().any(|d: &MessageDraft| d.id == id) {
        return project_id.to_string();
    }
    let Some(repos) = merged_repos(settings, project_id, session_id) else { return project_id.to_string() };
    repos
        .into_iter()
        .find(|r| r.id != project_id && list_for(root, &r.id).iter().any(|d| d.id == id))
        .map(|r| r.id)
        .unwrap_or_else(|| project_id.to_string())
}
