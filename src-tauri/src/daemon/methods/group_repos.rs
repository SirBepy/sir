//! The one rule for "this chat reads a project group's repos as one list"
//! (docs/architecture/project-groups.md). Drafts and Your Todos both merge on
//! read through it; storage stays per repo. Only the group's main chat sees the
//! merge (the same rule as the merged Backlog), so a plain chat in a member repo
//! keeps listing that repo alone.

use crate::types::Settings;

/// One member repo of the group a chat reads for.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct GroupRepo {
    pub id: String,
    pub name: String,
}

/// The repos a chat's panel merges, or `None` for every chat that is not a
/// group's main chat (or whose group has fewer than two repos on this machine).
/// The group's main chat is the home repo project's `main_chat_id`.
pub(super) fn merged_repos(settings: &Settings, project_id: &str, session_id: &str) -> Option<Vec<GroupRepo>> {
    let home = settings.projects.iter().find(|p| p.id == project_id)?;
    if home.main_chat_id.as_deref() != Some(session_id) {
        return None;
    }
    let group = settings.repo_groups.iter().find(|g| g.home_repo_id == project_id)?;
    // Home first, then the group's own order; a repo with no project here is skipped (ids are machine-local).
    let ordered = std::iter::once(&group.home_repo_id).chain(group.repos.iter().filter(|r| **r != group.home_repo_id));
    let repos: Vec<GroupRepo> = ordered
        .filter_map(|id| settings.projects.iter().find(|p| p.id == *id))
        .map(|p| GroupRepo { id: p.id.clone(), name: p.name.clone() })
        .collect();
    (repos.len() > 1).then_some(repos)
}
