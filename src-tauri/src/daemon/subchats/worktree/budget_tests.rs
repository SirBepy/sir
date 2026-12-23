//! The real-bytes measure, the per-project cap and "Clean up now" (R4 of
//! docs/design/worktree-storage/plan.md). Every folder here is a temp dir.

use super::tests::{commit_file, fill_build_folder, new_sub};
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

/// A daemon whose settings know the repo at `root` as a project with `cap` set (`None` = unset).
fn state_with_cap(root: &Path, cap: Option<u32>) -> Arc<DaemonState> {
    // Built from the fields a settings.json from before the cap holds, so the same literal
    // proves an old project loads; a temp dir is an ephemeral root `upsert_project_for_cwd`
    // would not persist.
    let mut project = serde_json::json!({"id": "p1", "path": root, "name": "p", "created_at": "2026-11-05T00:00:00Z"});
    if let Some(cap) = cap {
        project["sub_tree_cap"] = cap.into();
    }
    let settings = Settings { projects: vec![serde_json::from_value(project).unwrap()], ..Settings::default() };
    DaemonState::new(new_session_map(), SettingsCache::new(settings))
}

/// A finished sub whose one commit landed, its finish record written `age` before `now`.
fn merged_sub(st: &Arc<DaemonState>, data: &Path, root: &Path, tag: &str, now: DateTime<Utc>, age: chrono::Duration) -> (String, WorktreeInfo) {
    let (id, info) = new_sub(st, tag, root);
    commit_file(Path::new(&info.path), &format!("{tag}.txt"), "work\n");
    assert_eq!(land(&id, &info), Landing::Merged);
    let record = FinishRecord { sub_id: id.clone(), finished_at: (now - age).to_rfc3339(), ..Default::default() };
    write_record_in(data, &record).unwrap();
    st.registry.set_subchat_finished(&id, true);
    (id, info)
}

fn gone(info: &WorktreeInfo) -> bool {
    !Path::new(&info.path).exists()
}

// ---- measure ----------------------------------------------------------------------------

#[test]
fn a_hardlinked_file_counts_once_and_one_linked_from_outside_is_not_exclusive() {
    let dir = tempfile::tempdir().unwrap();
    let inside = dir.path().join("inside");
    let outside = dir.path().join("outside");
    std::fs::create_dir_all(inside.join("deep")).unwrap();
    std::fs::create_dir_all(&outside).unwrap();
    std::fs::write(inside.join("a.bin"), vec![1u8; 100]).unwrap();
    // The second link to `a.bin` lies in the same folder: still one file on disk.
    std::fs::hard_link(inside.join("a.bin"), inside.join("deep").join("a-again.bin")).unwrap();
    // `b.bin` is also linked from outside the measured folder (the shared build base).
    std::fs::write(outside.join("b.bin"), vec![2u8; 50]).unwrap();
    std::fs::hard_link(outside.join("b.bin"), inside.join("b.bin")).unwrap();
    std::fs::write(inside.join("c.bin"), vec![3u8; 10]).unwrap();

    let m = measure(&inside);
    assert_eq!(m.files, 4, "every link is a file entry");
    assert_eq!(m.real_bytes, 160, "100 + 50 + 10: the twice-linked file is counted once");
    assert_eq!(m.exclusive_bytes, 110, "deleting the folder gives back everything but the file the base also holds");
}

#[test]
fn an_empty_or_missing_folder_weighs_nothing() {
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(measure(dir.path()), Measure::default());
    assert_eq!(measure(&dir.path().join("nope")), Measure::default());
}

// ---- the cap ----------------------------------------------------------------------------

#[test]
fn over_the_default_cap_of_four_the_oldest_idle_trees_go_first_and_their_branches_stay() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state_with_cap(&root, None);
    let now = Utc::now();
    let subs: Vec<_> = [60, 50, 40, 30, 20, 10].iter().map(|age| merged_sub(&st, data.path(), &root, &format!("cap-{age}"), now, hours(*age))).collect();

    assert_eq!(sweep_over_cap(&st, data.path(), now, None), 2);
    assert!(gone(&subs[0].1) && gone(&subs[1].1), "the two oldest are removed");
    for (_, info) in &subs[2..] {
        assert!(Path::new(&info.path).is_dir(), "the four newest stay");
    }
    for (_, info) in &subs {
        assert!(branch_exists(&root, &info.branch), "a branch is never deleted");
    }
    assert_eq!(sweep_over_cap(&st, data.path(), now, None), 0, "at the cap there is nothing more to do");
}

#[test]
fn the_cap_is_the_projects_own_number_and_zero_turns_it_off() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let now = Utc::now();

    let two = state_with_cap(&root, Some(2));
    let subs: Vec<_> = [30, 20, 10].iter().map(|age| merged_sub(&two, data.path(), &root, &format!("two-{age}"), now, hours(*age))).collect();
    assert_eq!(sweep_over_cap(&two, data.path(), now, None), 1);
    assert!(gone(&subs[0].1) && Path::new(&subs[1].1.path).is_dir() && Path::new(&subs[2].1.path).is_dir());

    let off = state_with_cap(&root, Some(0));
    let kept: Vec<_> = [50, 40, 30, 20, 10].iter().map(|age| merged_sub(&off, data.path(), &root, &format!("off-{age}"), now, hours(*age))).collect();
    assert_eq!(sweep_over_cap(&off, data.path(), now, None), 0, "0 means no cap");
    assert!(kept.iter().all(|(_, info)| Path::new(&info.path).is_dir()));
}

/// A sub that finished minutes ago may still get a reply, so the cap leaves it, and the next
/// oldest goes instead.
#[test]
fn the_cap_leaves_a_sub_that_finished_minutes_ago() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state_with_cap(&root, Some(1));
    let now = Utc::now();
    let (_, old) = merged_sub(&st, data.path(), &root, "g-old", now, hours(5));
    let (_, fresh) = merged_sub(&st, data.path(), &root, "g-fresh", now, chrono::Duration::minutes(10));
    assert_eq!(sweep_over_cap(&st, data.path(), now, None), 1);
    assert!(gone(&old) && Path::new(&fresh.path).is_dir());

    let (_, fresh2) = merged_sub(&st, data.path(), &root, "g-fresh2", now, chrono::Duration::minutes(5));
    assert_eq!(sweep_over_cap(&st, data.path(), now, None), 0, "two live trees over a cap of one, both too new to take");
    assert!(Path::new(&fresh.path).is_dir() && Path::new(&fresh2.path).is_dir());
}

/// Joe's switch for tree removal (`sub_tree_idle_hours` 0) stops every removal, the cap's too.
#[test]
fn the_cap_removes_nothing_while_tree_removal_is_switched_off() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let project = serde_json::json!({"id": "p1", "path": root, "name": "p", "created_at": "2026-11-05T00:00:00Z", "sub_tree_cap": 1});
    let settings = Settings { projects: vec![serde_json::from_value(project).unwrap()], sub_tree_idle_hours: Some(0), ..Settings::default() };
    let st = DaemonState::new(new_session_map(), SettingsCache::new(settings));
    let now = Utc::now();
    let subs: Vec<_> = [30, 20, 10].iter().map(|age| merged_sub(&st, data.path(), &root, &format!("off-sw-{age}"), now, hours(*age))).collect();
    assert_eq!(sweep_over_cap(&st, data.path(), now, None), 0);
    assert!(subs.iter().all(|(_, info)| Path::new(&info.path).is_dir()));
}

/// The cap is a project setting: a repo no project owns has none, not the default of four.
#[test]
fn a_repo_no_project_owns_has_no_cap() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    let now = Utc::now();
    let subs: Vec<_> = [60, 50, 40, 30, 20, 10].iter().map(|age| merged_sub(&st, data.path(), &root, &format!("np-{age}"), now, hours(*age))).collect();
    assert_eq!(tree_cap(&st, &root.to_string_lossy()), None);
    assert_eq!(sweep_over_cap(&st, data.path(), now, None), 0);
    assert!(subs.iter().all(|(_, info)| Path::new(&info.path).is_dir()));
}

/// Work and running chats keep their tree even when that leaves the project over its cap, and
/// the sweep takes the next-oldest clean one instead.
#[test]
fn a_dirty_unmerged_or_running_tree_is_never_removed_to_meet_the_cap() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state_with_cap(&root, Some(1));
    let now = Utc::now();

    let (_, dirty) = merged_sub(&st, data.path(), &root, "w-dirty", now, hours(90));
    std::fs::write(Path::new(&dirty.path).join("scratch.txt"), "mine\n").unwrap();
    let (_, unmerged) = merged_sub(&st, data.path(), &root, "w-unmerged", now, hours(80));
    commit_file(Path::new(&unmerged.path), "more.txt", "not landed\n");
    let (busy_id, busy) = merged_sub(&st, data.path(), &root, "w-busy", now, hours(70));
    st.registry.set_busy(&busy_id, true);
    let (_, clean) = merged_sub(&st, data.path(), &root, "w-clean", now, hours(60));
    let (_, newest) = merged_sub(&st, data.path(), &root, "w-newest", now, hours(5));

    assert_eq!(sweep_over_cap(&st, data.path(), now, None), 2, "only the two clean trees were takeable");
    assert!(gone(&clean) && gone(&newest));
    for (why, info) in [("dirty", &dirty), ("unmerged", &unmerged), ("running", &busy)] {
        assert!(Path::new(&info.path).is_dir(), "{why}: the tree must stay");
        assert!(branch_exists(&root, &info.branch), "{why}: the branch must stay");
    }
    assert!(Path::new(&dirty.path).join("scratch.txt").is_file(), "an uncommitted file is untouched");
}

/// An ended sub whose tree stayed (it holds work) still takes a slot, but is the sweep of
/// ended subs' to remove, never this one's.
#[test]
fn a_kept_tree_of_an_ended_sub_counts_against_the_cap_and_is_left_alone() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state_with_cap(&root, Some(2));
    let now = Utc::now();
    let (ended_id, ended) = merged_sub(&st, data.path(), &root, "e-ended", now, hours(90));
    st.registry.mark_ended(&ended_id, crate::types::EndReason::Manual, &now.to_rfc3339());
    let (_, a) = merged_sub(&st, data.path(), &root, "e-a", now, hours(20));
    let (_, b) = merged_sub(&st, data.path(), &root, "e-b", now, hours(10));

    assert_eq!(sweep_over_cap(&st, data.path(), now, None), 1, "three live trees, cap two: one open one goes");
    assert!(Path::new(&ended.path).is_dir(), "the ended sub's tree is not this sweep's");
    assert!(gone(&a) && Path::new(&b.path).is_dir(), "the oldest open idle tree went");
}

// ---- the hourly sweep and the button -------------------------------------------------------

#[test]
fn the_hourly_sweep_enforces_the_cap() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state_with_cap(&root, Some(1));
    let now = Utc::now();
    let (_, old) = merged_sub(&st, data.path(), &root, "h-old", now, hours(5));
    let (_, new) = merged_sub(&st, data.path(), &root, "h-new", now, hours(1));
    sweep_ended_at(&st, std::time::SystemTime::now());
    assert!(gone(&old), "the sweep that runs at boot and hourly removed the older tree");
    assert!(Path::new(&new.path).is_dir());
}

#[test]
fn clean_up_now_removes_over_cap_and_old_trees_and_reports_the_bytes_freed() {
    let data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state_with_cap(&root, Some(2));
    let now = Utc::now();
    let (_, oldest) = merged_sub(&st, data.path(), &root, "n-oldest", now, hours(30));
    let (_, middle) = merged_sub(&st, data.path(), &root, "n-middle", now, hours(20));
    let (_, newest) = merged_sub(&st, data.path(), &root, "n-newest", now, hours(1));
    for info in [&oldest, &middle, &newest] {
        fill_build_folder(info);
    }

    let report = clean_up_now(&st, &root.to_string_lossy(), std::time::SystemTime::now()).unwrap();
    // The two idle for 12h+ go by age, so the cap had nothing left to take.
    assert_eq!(report.removed_trees, 2);
    assert!(gone(&oldest) && gone(&middle) && Path::new(&newest.path).is_dir());
    assert!(report.freed_bytes >= 2 * 4096, "two build folders and two trees gave back at least their build output: {}", report.freed_bytes);
    assert_eq!(report.live_trees, 1);
    assert_eq!(report.cap, 2);
    assert!(report.real_bytes >= 4096, "the newest build folder is still counted");

    let again = clean_up_now(&st, &root.to_string_lossy(), std::time::SystemTime::now()).unwrap();
    assert_eq!((again.removed_trees, again.freed_bytes), (0, 0), "a second press finds nothing to do");
}

#[test]
fn clean_up_now_only_touches_the_repo_it_was_asked_about() {
    let data = TempDataDir::new();
    let (_d1, root_a) = test_repo::init();
    let (_d2, root_b) = test_repo::init();
    // Both repos are over a cap of one, so only the scoping keeps the button off the other.
    let projects = [(&root_a, "p1"), (&root_b, "p2")]
        .map(|(root, id)| serde_json::from_value(serde_json::json!({"id": id, "path": root, "name": id, "created_at": "2026-11-05T00:00:00Z", "sub_tree_cap": 1})).unwrap());
    let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings { projects: projects.to_vec(), ..Settings::default() }));
    let now = Utc::now();
    let (_, a_old) = merged_sub(&st, data.path(), &root_a, "r-a-old", now, hours(2));
    let (_, a_new) = merged_sub(&st, data.path(), &root_a, "r-a-new", now, hours(1));
    let (_, b_old) = merged_sub(&st, data.path(), &root_b, "r-b-old", now, hours(40));
    let (_, b_new) = merged_sub(&st, data.path(), &root_b, "r-b-new", now, hours(1));

    let report = clean_up_now(&st, &root_a.to_string_lossy(), std::time::SystemTime::now()).unwrap();
    assert_eq!(report.removed_trees, 1);
    assert!(gone(&a_old) && Path::new(&a_new.path).is_dir());
    assert!(Path::new(&b_old.path).is_dir() && Path::new(&b_new.path).is_dir(), "the other repo's trees are not touched by this button");
}

#[test]
fn clean_up_now_refuses_while_another_sweep_runs() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state_with_cap(&root, None);
    let slot = begin_sweep(&st).expect("no sweep runs yet");
    let err = clean_up_now(&st, &root.to_string_lossy(), std::time::SystemTime::now()).unwrap_err();
    assert!(err.contains("already running"), "{err}");
    drop(slot);
    assert!(clean_up_now(&st, &root.to_string_lossy(), std::time::SystemTime::now()).is_ok());
}
