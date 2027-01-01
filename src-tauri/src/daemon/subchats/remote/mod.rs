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
/// repo no record names yet (pc-1782). This process is making or importing nothing yet, but
/// another daemon sharing the projects (a test rig, a `-dev` build) may be mid-offload in a
/// registered repo, so that pass removes only what is older than `STALE_AFTER`; the repos
/// this daemon's own records name are swept whole.
pub fn sweep_at_start(registered: &[std::path::PathBuf]) {
    sweep_recorded();
    sweep_registered(registered);
}

/// The record-named half of [`sweep_at_start`]: a handful of repos, swept whole.
fn sweep_recorded() {
    records::sweep_at_start();
    host::sweep_at_start();
}

fn sweep_registered(registered: &[std::path::PathBuf]) {
    for repo in registered.iter().filter(|r| r.is_dir()) {
        // Touches only `refs/cc-bundle/*` and `*.bundle` under `.git/cc-bundles`, never another ref.
        git_sync::sweep_stale_leftovers(repo, git_sync::STALE_AFTER);
    }
}

/// [`sweep_at_start`] for the daemon's boot path: the record-named repos are swept before
/// it returns, the all-registered-repos pass runs on its own thread. That pass spawns two
/// git processes per project (about 100 on a real install, 6 s idle and far more under a
/// build), and the daemon binds its pipe only after boot returns, so running it inline made
/// a fresh daemon unreachable for longer than a client waits for it. The pass only removes
/// leftovers older than `STALE_AFTER`, so it needs no ordering against the rest of boot.
pub fn sweep_at_start_off_the_boot_path(registered: Vec<std::path::PathBuf>) -> std::thread::JoinHandle<()> {
    sweep_recorded();
    std::thread::spawn(move || sweep_registered(&registered))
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
        age(&repo.join(".git").join("refs").join("cc-bundle").join("stale"));
        age(&index);

        sweep_at_start(&[repo.clone(), repo.join("no-such-folder")]);

        assert!(git_sync::resolve_commit(&repo, "refs/cc-bundle/stale").is_none(), "the stale ref is swept");
        assert!(!index.exists(), "the stale index is swept");
        assert!(git_sync::resolve_commit(&repo, "refs/heads/keep-me").is_some(), "another ref stays");
        assert!(other.exists(), "a file that is not a bundle scratch file stays");
    }

    /// The boot-path variant sweeps the same registered repos, on a thread the daemon does not wait for.
    #[test]
    fn the_boot_path_sweep_clears_a_registered_repo_on_its_own_thread() {
        let _data = TempDataDir::new();
        let pair = pair();
        let repo = pair.home.clone();
        git(&repo, &["update-ref", "refs/cc-bundle/stale", "HEAD"]);
        age(&repo.join(".git").join("refs").join("cc-bundle").join("stale"));

        sweep_at_start_off_the_boot_path(vec![repo.clone()]).join().unwrap();

        assert!(git_sync::resolve_commit(&repo, "refs/cc-bundle/stale").is_none());
    }

    /// Finding 6: another daemon sharing the projects may be mid-offload in a registered repo,
    /// so the all-repos pass leaves a young bundle file and its ref alone.
    #[test]
    fn a_daemon_start_leaves_a_young_bundle_and_ref_of_a_registered_repo_alone() {
        let _data = TempDataDir::new();
        let pair = pair();
        let repo = pair.home.clone();
        git(&repo, &["update-ref", "refs/cc-bundle/live", "HEAD"]);
        git(&repo, &["update-ref", "refs/cc-bundle/old", "HEAD"]);
        age(&repo.join(".git").join("refs").join("cc-bundle").join("old"));
        let dir = repo.join(".git").join("cc-bundles");
        std::fs::create_dir_all(&dir).unwrap();
        let young = dir.join("make-live.bundle");
        let old = dir.join("make-old.bundle");
        std::fs::write(&young, b"in flight").unwrap();
        std::fs::write(&old, b"left by a crash").unwrap();
        age(&old);

        sweep_at_start(&[repo.clone()]);

        assert!(git_sync::resolve_commit(&repo, "refs/cc-bundle/live").is_some(), "the young ref stays");
        assert!(young.exists(), "the young bundle stays");
        assert!(git_sync::resolve_commit(&repo, "refs/cc-bundle/old").is_none(), "the old ref goes");
        assert!(!old.exists(), "the old bundle goes");
    }

    /// A gc or maintenance run by another tool can pack a young scratch ref, leaving no loose
    /// file to date it by; the age-gated pass keeps it rather than guess.
    #[test]
    fn a_daemon_start_keeps_a_packed_scratch_ref_whose_age_is_unknown() {
        let _data = TempDataDir::new();
        let pair = pair();
        let repo = pair.home.clone();
        git(&repo, &["update-ref", "refs/cc-bundle/packed", "HEAD"]);
        git(&repo, &["pack-refs", "--all"]);
        assert!(!repo.join(".git").join("refs").join("cc-bundle").join("packed").exists());

        sweep_at_start(&[repo.clone()]);

        assert!(git_sync::resolve_commit(&repo, "refs/cc-bundle/packed").is_some());
    }

    /// Sets a file's modified time two hours back, past `git_sync::STALE_AFTER`.
    fn age(path: &std::path::Path) {
        let file = std::fs::OpenOptions::new().write(true).open(path).unwrap();
        file.set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(2 * 60 * 60)).unwrap();
    }
}
