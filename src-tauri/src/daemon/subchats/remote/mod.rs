//! Subs whose main chat lives on another paired machine: the home owns the
//! family, the host runs the sub's process. Design, trust rules, wire and the
//! build steps: `docs/cross-machine-subchats.md`.

pub mod actions;
pub mod after;
pub mod events;
pub mod git_sync;
pub mod held_events;
pub mod land;
pub mod home;
pub mod host;
pub mod host_actions;
pub mod host_land;
pub mod outbox;
pub mod project_match;
pub mod offload;
pub mod records;
pub mod scratch;
pub mod snapshot;
pub mod spawn;
pub mod watch;
#[cfg(test)]
mod hold_tests;
#[cfg(test)]
mod loopback_tests;
#[cfg(test)]
pub(crate) mod test_support;

/// How a paired machine is named on a card: its label from the registry, cut to plain
/// characters (it comes from the peer's own profile). `None` when the machine is not paired
/// or has no usable label.
pub fn machine_label(state: &crate::daemon::state::DaemonState, machine_id: &str) -> Option<String> {
    let label = state.machines.get()?.peer(machine_id)?.label;
    Some(crate::daemon::subchats::wake::safe_name(&label)).filter(|l| !l.is_empty())
}

/// Daemon start: clears the scratch refs and bundle files a crash can leave, in
/// every repo this daemon makes or imports a bundle in: the ones its remote-subs
/// records name (it is the home) and the ones its visiting subs work in (it is the
/// host), and in every project repo `registered` names: a daemon killed in the middle of
/// taking a copy for an offloaded sub leaves its `refs/cc-bundle/*` ref and temp index in a
/// repo no record names yet (pc-1782). Nothing is making or importing a bundle yet.
pub fn sweep_at_start(registered: &[std::path::PathBuf]) {
    records::sweep_at_start();
    host::sweep_at_start();
    for repo in registered.iter().filter(|r| r.is_dir()) {
        // `sweep_leftovers` touches only `refs/cc-bundle/*` and `*.bundle` under `.git/cc-bundles`.
        git_sync::sweep_leftovers(repo);
    }
}

pub use home::recover_finish_steps;

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use crate::daemon::subchats::{HomeRef, SubchatBrief, TempDataDir, WorktreeInfo};

    #[test]
    fn a_daemon_start_sweeps_the_repos_of_its_remote_subs_and_of_its_visiting_subs() {
        let _data = TempDataDir::new();
        let pair = pair();
        let leftover = |repo: &std::path::Path| git(repo, &["update-ref", "refs/cc-bundle/leftover", "HEAD"]);
        let gone = |repo: &std::path::Path| git_sync::resolve_commit(repo, "refs/cc-bundle/leftover").is_none();
        // This daemon is the home of a sub recorded against `pair.home`...
        records::record(records::RemoteSub { sub_id: "s".into(), machine_id: "mac".into(), repo: pair.home.clone(), ..Default::default() }).unwrap();
        // ...and the host of a visiting sub whose tree belongs to `pair.host`.
        let mut visiting: SubchatBrief = serde_json::from_value(brief(true, "m")).unwrap();
        visiting.home = Some(HomeRef { machine_id: "pc".into(), main_id: "m".into() });
        visiting.worktree_at = Some(WorktreeInfo {
            cwd: String::new(),
            path: String::new(),
            branch: "sub/x".into(),
            target: "t".into(),
            repo: pair.host.to_string_lossy().into_owned(),
            base: None,
            tip: None,
        });
        crate::sessions::chat_config::set_subchat("visitor", Some(visiting));
        leftover(&pair.home);
        leftover(&pair.host);
        sweep_at_start(&[]);
        assert!(gone(&pair.home), "the home's side");
        assert!(gone(&pair.host), "the host's side");
    }

    /// pc-1782: a repo no remote-sub record or visiting brief names still has its crash
    /// leftovers swept when a registered project points at it, and nothing else in it moves.
    #[test]
    fn a_daemon_start_sweeps_the_stale_bundle_ref_and_index_of_every_registered_repo() {
        let _data = TempDataDir::new();
        let pair = pair();
        let repo = pair.home.clone();
        git(&repo, &["update-ref", "refs/cc-bundle/stale", "HEAD"]);
        git(&repo, &["update-ref", "refs/heads/keep-me", "HEAD"]);
        let dir = repo.join(".git").join("cc-bundles");
        std::fs::create_dir_all(&dir).unwrap();
        let index = dir.join("index-0123456789abcdef.bundle");
        let other = dir.join("notes.txt");
        std::fs::write(&index, b"stale index").unwrap();
        std::fs::write(&other, b"not ours").unwrap();
        assert!(git_sync::resolve_commit(&repo, "refs/cc-bundle/stale").is_some());

        sweep_at_start(&[repo.clone(), repo.join("no-such-folder")]);

        assert!(git_sync::resolve_commit(&repo, "refs/cc-bundle/stale").is_none(), "the stale ref is swept");
        assert!(!index.exists(), "the stale index is swept");
        assert!(git_sync::resolve_commit(&repo, "refs/heads/keep-me").is_some(), "another ref stays");
        assert!(other.exists(), "a file that is not a bundle scratch file stays");
    }
}
