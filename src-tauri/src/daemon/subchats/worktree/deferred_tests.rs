//! A waiting sub's worktree is made when it launches, not when it is spawned (R5 of
//! docs/design/worktree-storage/plan.md). Every folder here is a temp dir.

use super::tests::{commit_file, g, state};
use super::*;
use crate::daemon::subchats::git::test_repo;
use crate::daemon::subchats::held::Held;
use crate::daemon::subchats::TempDataDir;
use crate::sessions::chat_config;

const TS: &str = "2026-12-23T00:00:00Z";

fn brief(writes: bool, gate: bool) -> SubchatBrief {
    let mut b: SubchatBrief =
        serde_json::from_str(&format!(r#"{{"parent":"m","task":"t","goal":"g","done_when":"d","writes":{writes},"files":["a.txt"]}}"#)).unwrap();
    b.gate = gate;
    b
}

/// A held sub of a main chat at `root`: a row in the project's own folder, a stored brief
/// that defers its tree, and no folder or branch of its own.
fn deferred_sub(st: &Arc<DaemonState>, tag: &str, root: &Path) -> String {
    let id = uuid::Uuid::new_v4().to_string();
    let parent = format!("{tag}-main");
    st.registry.upsert_interactive(&parent, root, "proj", TS);
    st.registry.upsert_interactive(&id, root, "proj", TS);
    st.registry.set_subchat_of(&id, Some(parent.clone()));
    let mut b = brief(true, false);
    b.parent = parent;
    assert!(plan_deferred(&b, root, &id).unwrap(), "a scratch repo can have a worktree");
    b.tree_at_launch = true;
    chat_config::set_subchat(&id, Some(b));
    id
}

fn holder_of_id(root: &Path, id: &str) -> PathBuf {
    root.join(".claude").join("worktrees").join(format!("sub-{}", short_id(id)))
}

#[test]
fn planning_a_deferred_tree_makes_no_folder_branch_or_registration() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let sid = uuid::Uuid::new_v4().to_string();
    assert!(plan_deferred(&brief(true, false), &root, &sid).unwrap());
    assert!(!root.join(".claude").exists(), "nothing is made for a sub that has not started");
    assert!(!branch_exists(&root, &format!("sub/{}", short_id(&sid))));
    assert!(!run(&root, &["worktree", "list", "--porcelain"]).out.contains("sub-"));
    let note = take_note(&sid).expect("the spawn result says when the tree comes");
    assert!(note.contains("made when it starts") && note.contains(&format!("sub/{}", short_id(&sid))), "{note}");
}

#[test]
fn a_read_only_sub_and_a_gate_defer_nothing() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    assert!(!plan_deferred(&brief(false, false), &root, "ro-sub").unwrap());
    assert!(!plan_deferred(&brief(true, true), &root, "gate-sub").unwrap());
    assert!(take_note("ro-sub").is_none() && take_note("gate-sub").is_none());
}

#[test]
fn a_folder_that_cannot_have_a_worktree_says_so_at_spawn_and_defers_nothing() {
    let _data = TempDataDir::new();
    let plain = tempfile::tempdir().unwrap();
    assert!(!plan_deferred(&brief(true, false), plain.path(), "plain-sub").unwrap());
    let note = take_note("plain-sub").unwrap();
    assert!(note.contains("No worktree was made") && note.contains("takes the writer slot"), "{note}");
}

#[test]
fn a_waiting_sub_that_never_starts_leaves_nothing_on_disk() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let id = deferred_sub(&st, "never", &root);
    // Joe drops it, or its main chat goes: the same hook every end calls.
    on_ended(&st, &id);
    assert!(!root.join(".claude").exists());
    assert!(!branch_exists(&root, &format!("sub/{}", short_id(&id))));
}

#[test]
fn the_tree_is_made_from_the_head_of_the_launch_not_of_the_spawn() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let id = deferred_sub(&st, "head", &root);
    // What the sub it waited for merged while this one waited.
    commit_file(&root, "merged-later.txt", "from the target\n");
    let tree = make_tree_at_launch(&id, &root).unwrap().expect("a deferred sub gets its tree");
    assert!(tree.cwd.join("merged-later.txt").is_file(), "it starts from what its target gained");
    assert_eq!(path_key(&tree.cwd.to_string_lossy()), path_key(&holder_of_id(&root, &id).join(TREE_DIR).to_string_lossy()));
    let info = info_of(&id).expect("the brief names the tree now");
    assert_eq!(info.base.as_deref(), Some(run(&root, &["rev-parse", "HEAD"]).out.trim()));
    assert_eq!(info.target, current_branch(&root).unwrap());
    assert!(branch_exists(&root, &info.branch));
    assert!(holder_of_id(&root, &id).join(".cargo").join("config.toml").is_file(), "its own build folder, as a spawn-time tree has");
    assert!(tree.note.contains(&info.path) && tree.note.contains(&info.branch), "the first message names the right folder: {}", tree.note);
    assert!(chat_config::get(&id).unwrap().subchat.unwrap().tree_at_launch, "every launch tells the sub about its tree");
}

#[test]
fn a_second_launch_reuses_the_tree_and_still_describes_a_linked_node_modules() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    std::fs::create_dir_all(root.join("node_modules").join("pkg")).unwrap();
    std::fs::write(root.join("node_modules").join("pkg").join("index.js"), "1\n").unwrap();
    let st = state();
    let id = deferred_sub(&st, "again", &root);
    let first = make_tree_at_launch(&id, &root).unwrap().unwrap();
    ensure_setup(&info_of(&id).unwrap()).unwrap();
    let second = make_tree_at_launch(&id, &root).unwrap().unwrap();
    assert_eq!(first.cwd, second.cwd);
    assert_eq!(run(&root, &["worktree", "list", "--porcelain"]).out.matches("sub-").count(), 1, "one tree, not two");
    assert!(second.note.contains("Your node_modules is a link"), "{}", second.note);
}

#[test]
fn a_retry_before_the_setup_ran_still_says_the_link_is_coming() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    std::fs::create_dir_all(root.join("node_modules").join("pkg")).unwrap();
    std::fs::write(root.join("node_modules").join("pkg").join("index.js"), "1\n").unwrap();
    let st = state();
    let id = deferred_sub(&st, "early", &root);
    make_tree_at_launch(&id, &root).unwrap().unwrap();
    // A pause or a setup error stopped that launch before `ensure_setup`; the retry is the next.
    let again = make_tree_at_launch(&id, &root).unwrap().unwrap();
    assert!(again.note.contains("Your node_modules is a link"), "{}", again.note);
}

/// A launch that made the tree and died before the brief recorded it would otherwise refuse
/// forever ("already exists") while no sweep clears the tree of a held sub.
#[test]
fn a_tree_made_by_a_launch_that_died_before_recording_it_is_taken_over() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let id = deferred_sub(&st, "crash", &root);
    let Found::Usable(at) = locate(&root, None).unwrap() else { panic!("a scratch repo can have a worktree") };
    let first = make(at, &id).unwrap();
    assert!(info_of(&id).is_none(), "the brief never heard of it");
    let tree = make_tree_at_launch(&id, &root).unwrap().expect("taken over, not refused");
    assert_eq!(path_key(&tree.info.path), path_key(&first.info.path));
    assert_eq!(info_of(&id).unwrap().branch, first.info.branch);
    assert_eq!(run(&root, &["worktree", "list", "--porcelain"]).out.matches("sub-").count(), 1);
}

#[test]
fn a_recorded_tree_that_was_taken_while_the_sub_waited_is_made_again_at_the_next_launch() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let id = deferred_sub(&st, "gone", &root);
    let first = make_tree_at_launch(&id, &root).unwrap().unwrap();
    std::fs::remove_dir_all(&first.cwd).unwrap();
    let again = make_tree_at_launch(&id, &root).unwrap().expect("a tree again, not a dead path");
    assert_eq!(first.cwd, again.cwd);
    assert!(again.cwd.join(".git").exists());
}

#[test]
fn a_waiting_sub_counts_as_a_worktree_sub_before_its_tree_exists() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let id = deferred_sub(&st, "counts", &root);
    assert!(is_worktree_sub(&id), "no queue treats it as a main-checkout writer");
    assert!(!is_worktree_sub("unknown-sub"));
}

#[test]
fn a_launch_does_not_start_the_sub_on_the_main_checkout_when_a_tree_can_no_longer_be_made() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let id = deferred_sub(&st, "detached", &root);
    g(&root, &["checkout", "-q", "--detach"]);
    let err = make_tree_at_launch(&id, &root).err().expect("no branch to merge into");
    assert!(err.contains("not started on the main checkout"), "{err}");
    assert!(!root.join(".claude").exists());
    assert!(info_of(&id).is_none());
}

#[tokio::test]
async fn the_launch_moves_the_row_into_the_tree_and_keeps_its_project() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let id = deferred_sub(&st, "row", &root);
    let tree = make_tree(&st, &id, &root).await.unwrap().expect("a tree");
    let row = st.registry.get(&id).unwrap();
    assert_eq!(row.cwd, tree.cwd, "its transcript is found where the child runs");
    assert_eq!(row.project_id, "proj");
}

#[tokio::test]
async fn a_sub_that_ended_while_its_tree_was_made_leaves_no_tree() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let id = deferred_sub(&st, "endedmid", &root);
    st.registry.mark_ended(&id, crate::types::EndReason::Manual, "2026-12-23T01:00:00Z");
    let err = make_tree(&st, &id, &root).await.expect_err("an ended sub does not launch");
    assert_eq!(err, crate::daemon::subchats::held::ENDED_BEFORE_START);
    assert!(!holder_of_id(&root, &id).join(TREE_DIR).exists(), "the tree it was given is taken away");
    assert!(!branch_exists(&root, &format!("sub/{}", short_id(&id))));
}

#[tokio::test]
async fn a_sub_with_an_ordinary_tree_or_none_is_left_alone_by_the_launch() {
    let _data = TempDataDir::new();
    let (_d, root) = test_repo::init();
    let st = state();
    let (id, info) = super::tests::new_sub(&st, "eager", &root);
    assert!(make_tree(&st, &id, &root).await.unwrap().is_none());
    assert_eq!(st.registry.get(&id).unwrap().cwd, PathBuf::from(&info.cwd), "its row is not moved");
}

#[test]
fn a_held_entry_and_a_brief_stored_before_this_change_still_load() {
    let held: Held = serde_json::from_str(r#"{"sub_id":"old-hold"}"#).unwrap();
    assert_eq!(held.sub_id, "old-hold");
    assert!(held.after.is_none() && held.launch.first_message.is_empty());
    let full: Held = serde_json::from_str(
        r#"{"sub_id":"s","reason":"waiting for x","after":"a","after_name":"x","cleared":[],"launch":{"cwd":"C:/p","model":"sonnet","effort":"medium","account_id":null,"first_message":"hi"}}"#,
    )
    .unwrap();
    assert_eq!(full.launch.first_message, "hi");
    let old: SubchatBrief = serde_json::from_str(r#"{"parent":"m","task":"t","goal":"g","done_when":"d","writes":true}"#).unwrap();
    assert!(!old.tree_at_launch && old.worktree_at.is_none());
    let new: SubchatBrief = serde_json::from_str(&serde_json::to_string(&{
        let mut b = old.clone();
        b.tree_at_launch = true;
        b
    })
    .unwrap())
    .unwrap();
    assert!(new.tree_at_launch, "the flag survives a store and a read");
}
