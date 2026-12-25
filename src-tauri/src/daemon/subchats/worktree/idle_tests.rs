//! The idle-tree removal, the rebuild at the same path, and the rowless build sweep
//! (R3 of docs/design/worktree-storage/plan.md). Every folder here is a temp dir.

use super::tests::{commit_file, fill_build_folder, g, new_sub, read, state};
use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::finish::{write_record_in, FinishRecord};
use crate::daemon::subchats::git::test_repo;
use crate::daemon::subchats::TempDataDir;
use crate::types::Settings;
use chrono::{DateTime, Utc};

fn hours(h: i64) -> chrono::Duration {
    chrono::Duration::hours(h)
}

/// A finished sub whose finish record is `finished` and whose row says it is done.
fn finish_at(st: &DaemonState, data: &Path, id: &str, finished: DateTime<Utc>) {
    let record = FinishRecord { sub_id: id.to_string(), finished_at: finished.to_rfc3339(), ..Default::default() };
    write_record_in(data, &record).unwrap();
    st.registry.set_subchat_finished(id, true);
}

/// A merged finished sub: one commit landed in the target, record written `age` ago.
fn merged_sub(st: &Arc<DaemonState>, data: &Path, root: &Path, tag: &str, age: chrono::Duration) -> (String, WorktreeInfo, DateTime<Utc>) {
    let (id, info) = new_sub(st, tag, root);
    commit_file(Path::new(&info.path), &format!("{tag}.txt"), "work\n");
    assert_eq!(land(&id, &info), Landing::Merged);
    let now = Utc::now();
    finish_at(st, data, &id, now - age);
    (id, info, now)
}

#[test]
fn an_idle_merged_clean_tree_goes_after_twelve_hours_and_its_branch_stays() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let (id, info, now) = merged_sub(&st, data.path(), &root, "idle-a", hours(0));
    let target = fill_build_folder(&info);
    sweep_idle_trees(&st, data.path(), now + hours(11));
    assert!(Path::new(&info.path).is_dir(), "eleven hours is not twelve");
    sweep_idle_trees(&st, data.path(), now + hours(13));
    assert!(!Path::new(&info.path).exists(), "the tree is gone though its row is open");
    assert!(!target.exists() && !holder_of(&info).unwrap().exists(), "its build folder goes with it");
    assert!(branch_exists(&root, &info.branch), "the branch stays so a continue can rebuild");
    assert!(state_row_open(&st, &id), "the sub itself is not ended");
}

fn state_row_open(st: &DaemonState, id: &str) -> bool {
    st.registry.get(id).is_some_and(|i| i.ended_at.is_none())
}

#[test]
fn the_idle_age_is_a_setting_with_twelve_hours_as_the_default_and_zero_as_off() {
    let with = |hours: Option<u64>| {
        let settings = Settings { sub_tree_idle_hours: hours, ..Settings::default() };
        crate::daemon::state::DaemonState::new(new_session_map(), SettingsCache::new(settings))
    };
    assert_eq!(tree_idle_age(&with(None)), Some(Duration::from_secs(12 * 3600)));
    assert_eq!(tree_idle_age(&with(Some(2))), Some(Duration::from_secs(2 * 3600)));
    assert_eq!(tree_idle_age(&with(Some(0))), None, "zero turns the removal off");

    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = with(Some(2));
    let (_id, info, now) = merged_sub(&st, data.path(), &root, "idle-set", hours(0));
    sweep_idle_trees(&st, data.path(), now + hours(3));
    assert!(!Path::new(&info.path).exists(), "two hours was set, three passed");
    let off = with(Some(0));
    let (_id, kept, now) = merged_sub(&off, data.path(), &root, "idle-off", hours(0));
    sweep_idle_trees(&off, data.path(), now + hours(500));
    assert!(Path::new(&kept.path).is_dir(), "off keeps every tree");
}

/// Everything that is not merged and clean, or not plainly finished, keeps the tree.
#[test]
fn a_tree_with_work_in_it_or_a_sub_not_plainly_idle_keeps_its_tree() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let old = hours(30);
    let mut kept = Vec::new();

    let (_, unmerged, _) = merged_sub(&st, data.path(), &root, "k-unmerged", old);
    commit_file(Path::new(&unmerged.path), "more.txt", "not landed\n");
    kept.push(("unmerged commit", unmerged));

    let (_, dirty, _) = merged_sub(&st, data.path(), &root, "k-dirty", old);
    std::fs::write(Path::new(&dirty.path).join("scratch.txt"), "mine\n").unwrap();
    kept.push(("uncommitted file", dirty));

    let (id, busy, _) = merged_sub(&st, data.path(), &root, "k-busy", old);
    st.registry.set_busy(&id, true);
    kept.push(("busy turn", busy));

    let (id, task, _) = merged_sub(&st, data.path(), &root, "k-task", old);
    st.registry.set_turn_activity(&id, crate::sessions::registry_turn::TurnActivity::Working);
    kept.push(("background task", task));

    let (id, unfinished, _) = merged_sub(&st, data.path(), &root, "k-running", old);
    st.registry.set_subchat_finished(&id, false);
    kept.push(("not finished", unfinished));

    let (id, norecord, _) = merged_sub(&st, data.path(), &root, "k-norecord", old);
    std::fs::remove_file(data.path().join("subchats").join(format!("{id}.finish.json"))).unwrap();
    kept.push(("no finish record", norecord));

    let (id, corrupt, _) = merged_sub(&st, data.path(), &root, "k-corrupt", old);
    std::fs::write(data.path().join("subchats").join(format!("{id}.finish.json")), "{ not json").unwrap();
    kept.push(("unreadable finish record", corrupt));

    let (id, ended, _) = merged_sub(&st, data.path(), &root, "k-ended", old);
    st.registry.mark_ended(&id, crate::types::EndReason::Manual, &Utc::now().to_rfc3339());
    kept.push(("ended (the sweep of ended subs owns it)", ended));

    let (id, shared, _) = merged_sub(&st, data.path(), &root, "k-shared", old);
    st.registry.upsert_interactive("someone-else", Path::new(&shared.path), "proj", "2026-11-05T00:00:00Z");
    let _ = id;
    kept.push(("another chat works inside it", shared));

    let (id, merging, _) = merged_sub(&st, data.path(), &root, "k-merging", old);
    super::super::pending_merges::store(&id, super::super::pending_merges::Cause::DirtyFiles, vec!["x.txt".into()]);
    kept.push(("a merge of it waits", merging));

    sweep_idle_trees(&st, data.path(), Utc::now());
    super::super::pending_merges::remove(&id);
    for (why, info) in &kept {
        assert!(Path::new(&info.path).is_dir(), "{why}: the tree must stay");
        assert!(branch_exists(&root, &info.branch), "{why}: the branch must stay");
    }
}

#[test]
fn a_continue_makes_the_removed_tree_again_at_the_same_path_from_its_branch() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let (id, info, now) = merged_sub(&st, data.path(), &root, "rebuild", hours(0));
    sweep_idle_trees(&st, data.path(), now + hours(13));
    assert!(!Path::new(&info.path).exists());
    commit_file(&root, "peer.txt", "moved on\n");

    rt.block_on(before_continue(&st, &id));

    let wt = Path::new(&info.path);
    assert!(wt.join(".git").exists(), "the tree is back at {}", info.path);
    assert_eq!(read(&wt.join("rebuild.txt")), "work\n", "with the sub's own commit");
    assert_eq!(read(&wt.join("peer.txt")), "moved on\n", "brought up to date like any continue");
    assert_eq!(current_branch(wt).as_deref(), Some(info.branch.as_str()));
    assert!(holder_of(&info).unwrap().join(".cargo").join("config.toml").is_file(), "its own build folder is configured again");
    assert_eq!(info_of(&id).unwrap().path, info.path, "the brief still names the same path");
    assert!(plumbing_quiet(&id), "no problem is reported to the main chat");
}

fn plumbing_quiet(id: &str) -> bool {
    super::super::plumbing::current(id).is_none()
}

/// The branch can be gone (a sweep of an older build, a manual delete): the target holds
/// all its work, so the tree restarts there on a branch of the same name.
#[test]
fn a_continue_rebuilds_from_the_target_when_the_branch_is_gone() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let (id, info, now) = merged_sub(&st, data.path(), &root, "nobranch", hours(0));
    sweep_idle_trees(&st, data.path(), now + hours(13));
    g(&root, &["branch", "-D", &info.branch]);
    rt.block_on(before_continue(&st, &id));
    let wt = Path::new(&info.path);
    assert_eq!(current_branch(wt).as_deref(), Some(info.branch.as_str()));
    assert_eq!(read(&wt.join("nobranch.txt")), "work\n");
}

/// A respawn that never passes `before_continue` (Joe typing to the sub) needs the folder too.
#[test]
fn a_respawn_finds_the_tree_rebuilt_and_a_tree_that_is_there_is_left_alone() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let (id, info, now) = merged_sub(&st, data.path(), &root, "respawn", hours(0));
    let marker = Path::new(&info.path).join("kept.marker");
    std::fs::write(&marker, "x").unwrap();
    assert!(rt.block_on(ensure_tree(&id)).is_ok());
    assert!(marker.is_file(), "an existing tree is not touched");
    std::fs::remove_file(&marker).unwrap();
    sweep_idle_trees(&st, data.path(), now + hours(13));
    assert!(!Path::new(&info.path).exists());
    assert!(rt.block_on(ensure_tree(&id)).is_ok());
    assert!(Path::new(&info.path).join(".git").exists());
}

/// A rebuild that git refuses says why instead of starting a child in a missing folder.
#[test]
fn a_rebuild_that_git_refuses_reports_the_reason() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let (_id, info, now) = merged_sub(&st, data.path(), &root, "refused", hours(0));
    sweep_idle_trees(&st, data.path(), now + hours(13));
    std::fs::create_dir_all(Path::new(&info.path)).unwrap();
    std::fs::write(Path::new(&info.path).join("stray.txt"), "not git's").unwrap();
    let why = rebuild_tree(&info).unwrap_err();
    assert!(why.contains("git could not rebuild"), "{why}");
    assert!(Path::new(&info.path).join("stray.txt").is_file(), "nothing of the stray folder was deleted");
}

/// A respawn that is starting a child holds the tree (`TreeUse`) until the child is
/// registered: the sweep cannot see that child in `state.sessions` yet.
#[test]
fn a_tree_a_respawn_is_starting_a_child_in_is_never_swept() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
    let (id, info, now) = merged_sub(&st, data.path(), &root, "starting", hours(0));
    let held = rt.block_on(ensure_tree(&id)).unwrap();
    sweep_idle_trees(&st, data.path(), now + hours(13));
    assert!(Path::new(&info.path).is_dir(), "a respawn holds the tree");
    drop(held);
    sweep_idle_trees(&st, data.path(), now + hours(13));
    assert!(!Path::new(&info.path).exists(), "released, it is idle again");
}

// ---- the build sweep over holders no row names ------------------------------------------

/// `<repo>/.claude/worktrees/sub-<tag>/` the way a daemon makes one, with a build folder.
fn rowless_holder(repo: &Path, tag: &str) -> PathBuf {
    let h = repo.join(".claude").join("worktrees").join(format!("sub-{tag}"));
    std::fs::create_dir_all(h.join("tree")).unwrap();
    std::fs::create_dir_all(h.join(".cargo")).unwrap();
    std::fs::write(h.join(".cargo").join("config.toml"), "[build]\n").unwrap();
    let deps = h.join("target").join("debug").join("deps");
    std::fs::create_dir_all(&deps).unwrap();
    std::fs::write(deps.join("libapp.rlib"), vec![0u8; 2048]).unwrap();
    h
}

/// pc-2013 acceptance 3: every sweep logs one size line per repo's worktrees folder, naming the
/// folder count, the checkouts' bytes and the build folders' bytes from the build walk it made.
#[test]
fn the_size_line_names_the_repo_the_sub_folders_and_what_checkouts_and_builds_weigh() {
    let dir = tempfile::tempdir().unwrap();
    let a = rowless_holder(dir.path(), "size0000");
    let b = rowless_holder(dir.path(), "size0001");
    std::fs::write(a.join("tree").join("big.txt"), vec![b'x'; 3000]).unwrap();
    std::fs::write(b.join("tree").join("small.txt"), vec![b'x'; 500]).unwrap();
    let root = dir.path().join(".claude").join("worktrees");
    // A folder that is no sub's is not counted.
    std::fs::create_dir_all(root.join(".build-base")).unwrap();
    let swept = build_target::sweep_idle(&root, std::time::SystemTime::now(), TARGET_IDLE, &|_| false);
    assert_eq!(swept.total, 4096, "the two build folders' bytes, nothing freed");
    let line = size_line(&root, &swept);
    assert!(line.contains(&root.display().to_string()), "{line}");
    assert!(line.contains("2 sub folder(s)") && line.contains("(3500 bytes)") && line.contains("(4096 bytes)"), "{line}");
}

/// R6: the sweep's second pass frees only the incremental cache of an idle holder whose
/// build folder the first pass keeps (here, written to 20 minutes ago, far under 3 hours).
#[test]
fn the_build_sweep_frees_only_the_incremental_cache_of_an_idle_holder_and_the_setting_turns_it_off() {
    let _data = TempDataDir::new();
    let dir = tempfile::tempdir().unwrap();
    let st = state();
    let idle = rowless_holder(dir.path(), "idle0000");
    let named = rowless_holder(dir.path(), "named000");
    let incremental = |h: &Path| {
        let session = h.join("target/debug/incremental/app-1abc/s-1");
        std::fs::create_dir_all(&session).unwrap();
        std::fs::write(session.join("dep-graph.bin"), vec![1u8; 1024]).unwrap();
        std::fs::write(h.join("target/debug/.cargo-lock"), b"").unwrap();
        h.join("target/debug/incremental")
    };
    let (idle_i, named_i) = (incremental(&idle), incremental(&named));
    st.registry.upsert_interactive("cwd-chat", &named.join("tree"), "proj", "2026-11-05T00:00:00Z");
    let root = dir.path().join(".claude").join("worktrees");
    let soon = std::time::SystemTime::now() + Duration::from_secs(20 * 60);

    let off = DaemonState::new(new_session_map(), SettingsCache::new(Settings { sub_incremental_cleanup: false, ..Settings::default() }));
    sweep_targets(&off, std::slice::from_ref(&root), soon);
    assert!(idle_i.is_dir(), "switched off: nothing is deleted");

    sweep_targets(&st, std::slice::from_ref(&root), soon);
    assert!(!idle_i.exists(), "idle and quiet: its incremental cache is freed");
    assert!(idle.join("target/debug/deps/libapp.rlib").is_file(), "the rest of its build folder is kept");
    assert!(named_i.is_dir(), "a chat works in it, so it is not idle");
}

/// R7: with the setting on, an idle folder is kept (compressed) for a week instead of freed after
/// 3 hours. Windows only, as compression is; the folder has no cargo lock and a file under the
/// compression floor, so the real `compact.exe` is never started.
#[cfg(windows)]
#[test]
fn with_compression_on_an_idle_build_folder_is_kept_for_a_week_then_freed() {
    let _data = TempDataDir::new();
    let dir = tempfile::tempdir().unwrap();
    let on = DaemonState::new(new_session_map(), SettingsCache::new(Settings { sub_compress_idle_builds: true, ..Settings::default() }));
    let held = rowless_holder(dir.path(), "keep0000");
    let root = dir.path().join(".claude").join("worktrees");
    let four_hours = std::time::SystemTime::now() + Duration::from_secs(4 * 3600);
    let eight_days = std::time::SystemTime::now() + Duration::from_secs(8 * 24 * 3600);

    sweep_targets(&on, std::slice::from_ref(&root), four_hours);
    assert!(held.join("target").is_dir(), "on: a folder idle for 4 hours is kept (the off case frees it)");
    sweep_targets(&on, std::slice::from_ref(&root), eight_days);
    assert!(!held.join("target").exists(), "on: freed once it is a week old");
}

#[test]
fn the_build_sweep_frees_a_holder_no_row_names_and_keeps_one_something_still_names() {
    let _data = TempDataDir::new();
    let dir = tempfile::tempdir().unwrap();
    let st = state();
    let free = rowless_holder(dir.path(), "free0000");
    let by_cwd = rowless_holder(dir.path(), "cwd00000");
    let by_merge = rowless_holder(dir.path(), "merge000");
    let fresh = rowless_holder(dir.path(), "fresh000");
    st.registry.upsert_interactive("cwd-chat", &by_cwd.join("tree"), "proj", "2026-11-05T00:00:00Z");
    super::super::pending_merges::store("merge000-rest-of-id", super::super::pending_merges::Cause::DirtyFiles, vec!["x.txt".into()]);
    let root = dir.path().join(".claude").join("worktrees");
    let long_ago = std::time::SystemTime::now() + Duration::from_secs(4 * 3600);

    sweep_targets(&st, std::slice::from_ref(&root), std::time::SystemTime::now());
    assert!(fresh.join("target").is_dir(), "a build folder written to in the last hours is kept whoever names it");
    sweep_targets(&st, std::slice::from_ref(&root), long_ago);

    assert!(!free.join("target").exists(), "no row, no hold, no merge, quiet: freed");
    assert!(free.join("tree").is_dir() && free.join(".cargo").join("config.toml").is_file(), "only the build folder goes");
    assert!(by_cwd.join("target").is_dir(), "a chat works in it");
    assert!(by_merge.join("target").is_dir(), "a merge of that sub still waits");
    super::super::pending_merges::remove("merge000-rest-of-id");
}
