//! Feed contract R3: every daemon alert leaves a card-log row with its kind, and takes it down when
//! the problem is over. One case per source; the retries and vault cases live beside their code
//! (`net_retry/tests.rs`, `brain/vault_commit_tests.rs`) under the same `alert_sources_leave_a_card` name.

use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::{cards, pending_merges, stall, TempDataDir};
use crate::types::Settings;

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

/// A main chat and a sub of it, both in one folder (so one project). Ids carry `tag`.
fn world(st: &DaemonState, tag: &str) -> (String, String) {
    let (main, sub) = (format!("{tag}-main"), format!("{tag}-sub"));
    st.registry.upsert_interactive(&main, Path::new("."), "proj", "2026-11-05T00:00:00Z");
    st.registry.upsert_interactive(&sub, Path::new("."), "proj", "2026-11-05T00:00:00Z");
    st.registry.set_subchat_of(&sub, Some(main.clone()));
    st.registry.set_name(&sub, "header".to_string());
    (main, sub)
}

/// The open (not retracted) alert rows of `alert` in `parent`'s log.
fn open_rows(parent: &str, alert: Alert) -> Vec<CardEntry> {
    read(parent).into_iter().filter(|e| e.alert.as_deref() == Some(alert.slug()) && !e.retracted).collect()
}

/// Exactly one open row, drawn by the app, a `blocker`, tagged with `alert` and about `sub`.
fn assert_one_row(parent: &str, alert: Alert, sub: Option<&str>) -> CardEntry {
    let rows = open_rows(parent, alert);
    assert_eq!(rows.len(), 1, "{alert:?}: one open row in {parent}'s log, got {rows:?}");
    let row = rows.into_iter().next().unwrap();
    assert_eq!(row.kind, KIND_BLOCKER, "{alert:?} is a blocker row");
    assert!(row.by_app, "{alert:?} is drawn by the app");
    assert_eq!(row.sub_id.as_deref(), sub);
    assert!(!row.verdict.trim().is_empty() && !row.text.trim().is_empty(), "{alert:?} says something: {row:?}");
    row
}

/// The row is gone from the open ones but kept in the log as retracted, which is how the Feed drops it.
fn assert_retracted(parent: &str, alert: Alert) {
    assert!(open_rows(parent, alert).is_empty(), "{alert:?}: no open row after it resolved");
    assert!(read(parent).iter().any(|e| e.alert.as_deref() == Some(alert.slug()) && e.retracted), "{alert:?}: the row is retracted, not deleted");
}

#[test]
fn every_alert_has_its_own_slug_that_reads_back_and_a_contract_kind() {
    let mut seen = std::collections::HashSet::new();
    for a in Alert::ALL {
        assert!(seen.insert(a.slug()), "{a:?} shares a slug");
        assert_eq!(Alert::from_slug(a.slug()), Some(a));
        assert!(matches!(a.feed_kind(), "problem" | "app_problem"), "{a:?}: {}", a.feed_kind());
    }
    assert_eq!(Alert::Vault.feed_kind(), "app_problem");
    assert_eq!(Alert::from_slug("not-an-alert"), None);
}

mod alert_sources_leave_a_card {
    use super::*;

    /// A sub that ended its turn without finishing, also the ended turn with no finish the stuck sweep names.
    #[tokio::test]
    async fn stalled_sub_ended_its_turn_with_no_finish() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-stalled");
        assert!(stall::raise(&st, &sub, stall::Stall::Unfinished).await.is_some());
        let row = assert_one_row(&main, Alert::Stalled, Some(&sub));
        assert_eq!(row.tone.as_deref(), Some("bad"));
        // The card is already open: a second ask (a sweep, a restart) adds no second row.
        stall::raise(&st, &sub, stall::Stall::Unfinished).await;
        assert_one_row(&main, Alert::Stalled, Some(&sub));
        // The stall resolves (the sub went on and finished): the card and its row come down together.
        stall::withdraw(&st, &sub, stall::Stall::Unfinished).await;
        assert_retracted(&main, Alert::Stalled);
        assert!(st.list_prompts().await.is_empty());
    }

    #[tokio::test]
    async fn stuck_sub_silent_with_a_turn_open() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-stuck");
        assert!(stall::raise(&st, &sub, stall::Stall::Stuck).await.is_some());
        assert_one_row(&main, Alert::Stuck, Some(&sub));
        // A finish ends the sub's stall: `finished_rest` calls this.
        assert_eq!(settle_sub_stalls(&st, &sub), 1);
        assert_retracted(&main, Alert::Stuck);
    }

    #[tokio::test]
    async fn died_mid_turn() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-died");
        assert!(stall::raise_as(&st, &sub, stall::Stall::Unfinished, Some("Its process ended."), false, Alert::Died).await.is_some());
        assert_one_row(&main, Alert::Died, Some(&sub));
        assert!(open_rows(&main, Alert::Stalled).is_empty(), "a death is its own alert, not a stall");
        // The card is answered or taken down: the row follows it.
        let card = cards::open_card_for(&st, "subchat_unfinished", &sub).await.expect("the card is open");
        assert!(cards::withdraw_card(&st, &card).await);
        assert_retracted(&main, Alert::Died);
    }

    #[tokio::test]
    async fn childless_sub_with_a_turn_open() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-childless");
        assert!(stall::raise_as(&st, &sub, stall::Stall::Unfinished, Some("No process."), true, Alert::Childless).await.is_some());
        assert_one_row(&main, Alert::Childless, Some(&sub));
        // The sub ended while the card was up: dropping its prompts takes its rows too.
        st.registry.mark_ended(&sub, crate::types::EndReason::Moved, "2026-12-16T00:00:00Z");
        cards::drop_prompts_of_sub(&st, &sub).await;
        assert_retracted(&main, Alert::Childless);
    }

    #[tokio::test]
    async fn held_merge_waiting_on_files_in_the_main_checkout() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-held");
        pending_merges::store(&sub, pending_merges::Cause::DirtyFiles, vec!["src/a.rs".into()]);
        crate::daemon::subchats::merge_card::raise(&st, &sub, &main).await;
        let row = assert_one_row(&main, Alert::HeldMerge, Some(&sub));
        assert!(row.text.contains("src/a.rs"), "the row names the files: {}", row.text);
        crate::daemon::subchats::merge_card::raise(&st, &sub, &main).await;
        assert_one_row(&main, Alert::HeldMerge, Some(&sub));
        // The merge lands (the tick, or Joe's answer): the pending entry goes and the card with it.
        pending_merges::remove(&sub);
        crate::daemon::subchats::merge_card::withdraw_settled(&st).await;
        assert_retracted(&main, Alert::HeldMerge);
    }

    /// The merge belongs to a sub that has finished: the finish must not take its row down, only the merge landing.
    #[tokio::test]
    async fn a_held_merge_row_outlives_the_finish_and_goes_when_the_merge_lands() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-held-finished");
        let root = crate::settings::paths::data_dir().unwrap();
        pending_merges::store(&sub, pending_merges::Cause::DirtyFiles, vec!["src/a.rs".into()]);
        crate::daemon::subchats::merge_card::raise(&st, &sub, &main).await;
        st.registry.set_subchat_finished(&sub, true);
        assert_eq!(settle_sub_stalls(&st, &sub), 0, "a finish ends the stall alerts, not the held merge");
        assert_eq!(reconcile_alerts_in(&root, &st), 0, "the merge is still held");
        assert_one_row(&main, Alert::HeldMerge, Some(&sub));
        pending_merges::remove(&sub);
        assert_eq!(reconcile_alerts_in(&root, &st), 1, "the merge landed");
        assert_retracted(&main, Alert::HeldMerge);
    }

    /// A plain chat that ran out of retries has no sub: its row is found by the chat's own id.
    #[tokio::test]
    async fn a_retries_row_of_a_plain_chat_is_reconciled_by_the_chat() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, _sub) = world(&st, "al-retries-plain");
        let root = crate::settings::paths::data_dir().unwrap();
        raise_alert_in(&root, &st, &main, None, Alert::RetriesRanOut, AlertText { verdict: "Cannot reach the API".into(), text: "t".into(), points: Vec::new() }).expect("written");
        assert_one_row(&main, Alert::RetriesRanOut, None);
        // The chat is not parked as given up any more (it recovered, or the daemon restarted since).
        assert_eq!(reconcile_alerts_in(&root, &st), 1);
        assert_retracted(&main, Alert::RetriesRanOut);
    }

    /// An orphan promoted when its main chat closed still names that chat as its parent: nobody opens its log.
    #[tokio::test]
    async fn refused_merge_naming_a_dead_parent_goes_to_the_projects_live_main_chat() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-refused-dead");
        let dead = "al-refused-dead-gone";
        st.registry.upsert_interactive(dead, Path::new("."), "proj", "2026-11-05T00:00:00Z");
        st.registry.mark_ended(dead, crate::types::EndReason::Moved, "2026-12-16T00:00:00Z");
        crate::sessions::chat_config::set_subchats_on(&main, true);
        let root = crate::settings::paths::data_dir().unwrap();
        assert_eq!(raise_or_hold_in(&root, &st, Some(dead), &sub, Alert::RefusedMerge, refused()).as_deref(), Some(main.as_str()));
        assert_one_row(&main, Alert::RefusedMerge, Some(&sub));
        assert!(open_rows(dead, Alert::RefusedMerge).is_empty());
    }

    fn refused() -> AlertText {
        AlertText { verdict: "Merge refused".into(), text: "The branch did not merge.".into(), points: Vec::new() }
    }

    #[tokio::test]
    async fn refused_merge_with_a_parent_goes_to_the_parent() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-refused-parent");
        let root = crate::settings::paths::data_dir().unwrap();
        assert_eq!(raise_or_hold_in(&root, &st, Some(&main), &sub, Alert::RefusedMerge, refused()).as_deref(), Some(main.as_str()));
        assert_one_row(&main, Alert::RefusedMerge, Some(&sub));
        assert_eq!(settle_sub_alerts(&st, &sub), 1);
        assert_retracted(&main, Alert::RefusedMerge);
    }

    #[tokio::test]
    async fn refused_merge_with_no_parent_goes_to_the_projects_live_main_chat() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-refused-project");
        // The sub left the sub role: it has no parent now, but its project has a live main chat.
        st.registry.set_subchat_of(&sub, None);
        crate::sessions::chat_config::set_subchats_on(&main, true);
        let root = crate::settings::paths::data_dir().unwrap();
        assert_eq!(raise_or_hold_in(&root, &st, None, &sub, Alert::RefusedMerge, refused()).as_deref(), Some(main.as_str()));
        assert_one_row(&main, Alert::RefusedMerge, Some(&sub));
        assert!(!held_path(&root).exists(), "nothing was held: a chat could show it");
        // Reconcile takes it down once the sub is gone.
        st.registry.mark_ended(&sub, crate::types::EndReason::Moved, "2026-12-16T00:00:00Z");
        assert_eq!(reconcile_alerts_in(&root, &st), 1);
        assert_retracted(&main, Alert::RefusedMerge);
    }

    /// A scratch repo on `main` with branch `sub/x` one commit ahead, and the tree info a move keeps for it.
    fn branch_ahead() -> (tempfile::TempDir, PathBuf, crate::daemon::subchats::brief::WorktreeInfo) {
        use crate::daemon::subchats::git::test_repo;
        let (dir, repo) = test_repo::init();
        test_repo::git(&repo, &["branch", "-M", "main"]);
        test_repo::git(&repo, &["checkout", "-q", "-b", "sub/x"]);
        std::fs::write(repo.join("work.txt"), "work\n").unwrap();
        test_repo::git(&repo, &["add", "work.txt"]);
        test_repo::git(&repo, &["commit", "-q", "-m", "work"]);
        test_repo::git(&repo, &["checkout", "-q", "main"]);
        let info = serde_json::from_value(json!({ "repo": repo.to_string_lossy(), "path": "x", "branch": "sub/x", "target": "main" })).unwrap();
        (dir, repo, info)
    }

    /// pc-2014 item 1: the sub left the sub role, so its brief (and `info_of`) is gone. The row settles from the
    /// branch kept beside it once that branch is merged by hand, and stays while the branch is still ahead.
    #[tokio::test]
    async fn a_refused_merge_row_settles_once_its_kept_branch_is_merged_by_hand() {
        let _data = TempDataDir::new();
        let st = state();
        let (main, sub) = world(&st, "al-refused-hand");
        let root = crate::settings::paths::data_dir().unwrap();
        let (_dir, repo, info) = branch_ahead();
        raise_or_hold_in(&root, &st, Some(&main), &sub, Alert::RefusedMerge, refused());
        keep_refused_branch_in(&root, &sub, &info);

        assert_eq!(settle_merged_refusals_in(&root, &st).await, 0, "the branch is still ahead: a live refused row stays");
        assert_one_row(&main, Alert::RefusedMerge, Some(&sub));
        assert_eq!(read_branches(&root).unwrap().len(), 1, "its branch is still kept");

        crate::daemon::subchats::git::test_repo::git(&repo, &["merge", "-q", "--ff-only", "sub/x"]);
        assert_eq!(settle_merged_refusals_in(&root, &st).await, 1);
        assert_retracted(&main, Alert::RefusedMerge);
        assert!(!branches_path(&root).exists(), "the branch is forgotten once its row is down");
    }

    /// A row still held for want of a main chat goes from the hold when its branch lands, and a branch that is gone
    /// (or that git cannot count) is no proof the work landed, so its row stays.
    #[tokio::test]
    async fn a_held_refused_merge_goes_when_merged_and_a_deleted_branch_settles_nothing() {
        let _data = TempDataDir::new();
        let st = state();
        let root = crate::settings::paths::data_dir().unwrap();
        let (held_sub, gone_sub) = ("al-refused-held-hand", "al-refused-gone");
        st.registry.upsert_interactive(held_sub, Path::new("."), "proj", "2026-11-05T00:00:00Z");
        let (_dir, repo, info) = branch_ahead();
        assert_eq!(raise_or_hold_in(&root, &st, None, held_sub, Alert::RefusedMerge, refused()), None, "held: no main chat yet");
        keep_refused_branch_in(&root, held_sub, &info);

        let (main, sub) = world(&st, gone_sub);
        let (_dir2, repo2, info2) = branch_ahead();
        raise_or_hold_in(&root, &st, Some(&main), &sub, Alert::RefusedMerge, refused());
        keep_refused_branch_in(&root, &sub, &info2);
        crate::daemon::subchats::git::test_repo::git(&repo2, &["branch", "-D", "sub/x"]);

        crate::daemon::subchats::git::test_repo::git(&repo, &["merge", "-q", "--ff-only", "sub/x"]);
        assert_eq!(settle_merged_refusals_in(&root, &st).await, 0, "the held row has no log line to retract");
        assert!(!read_held(&root).unwrap().iter().any(|h| h.sub_id == held_sub), "the merged branch's hold is gone");
        assert_one_row(&main, Alert::RefusedMerge, Some(&sub));
        let kept: Vec<String> = read_branches(&root).unwrap().into_iter().map(|b| b.sub_id).collect();
        assert_eq!(kept, vec![sub.clone()], "only the open row's branch is still kept");
    }

    fn tip_of(repo: &Path, branch: &str) -> String {
        let out = std::process::Command::new("git").arg("-C").arg(repo).args(["rev-parse", branch]).output().unwrap();
        String::from_utf8(out.stdout).unwrap().trim().to_string()
    }

    /// A refused-merge branch merged by hand and then deleted settles its row when the move kept its tip and the
    /// target holds that tip. A row kept with no tip (an older build) stays, the way it did before tips were kept,
    /// and so does a kept tip the target never got (the branch was deleted unmerged).
    #[tokio::test]
    async fn a_deleted_branch_settles_only_when_its_kept_tip_is_in_the_target() {
        let _data = TempDataDir::new();
        let st = state();
        let root = crate::settings::paths::data_dir().unwrap();
        let mut rows = Vec::new();
        for (name, with_tip, merge) in [("al-tip-merged", true, true), ("al-tip-old-row", false, true), ("al-tip-unmerged", true, false)] {
            let (main, sub) = world(&st, name);
            let (dir, repo, mut info) = branch_ahead();
            if with_tip {
                info.tip = Some(tip_of(&repo, "sub/x"));
            }
            raise_or_hold_in(&root, &st, Some(&main), &sub, Alert::RefusedMerge, refused());
            keep_refused_branch_in(&root, &sub, &info);
            if merge {
                crate::daemon::subchats::git::test_repo::git(&repo, &["merge", "-q", "--ff-only", "sub/x"]);
            }
            crate::daemon::subchats::git::test_repo::git(&repo, &["branch", "-D", "sub/x"]);
            rows.push((main, sub, dir));
        }
        assert_eq!(settle_merged_refusals_in(&root, &st).await, 1, "only the merged branch with a kept tip settles");
        assert_retracted(&rows[0].0, Alert::RefusedMerge);
        assert_one_row(&rows[1].0, Alert::RefusedMerge, Some(&rows[1].1));
        assert_one_row(&rows[2].0, Alert::RefusedMerge, Some(&rows[2].1));
        let mut kept: Vec<String> = read_branches(&root).unwrap().into_iter().map(|b| b.sub_id).collect();
        kept.sort();
        assert_eq!(kept, vec![rows[1].1.clone(), rows[2].1.clone()]);
    }

    /// A refused-merge row kept before `tip` existed still loads, with no tip.
    #[test]
    fn a_kept_branch_written_before_tips_loads_with_none() {
        let old: RefusedBranch = serde_json::from_value(json!({ "sub_id": "s", "info": { "repo": "r", "branch": "sub/s", "target": "main" } })).unwrap();
        assert_eq!(old.info.unwrap().tip, None);
    }

    #[tokio::test]
    async fn refused_merge_with_no_parent_and_no_main_chat_is_held_until_one_launches() {
        let _data = TempDataDir::new();
        let st = state();
        let sub = "al-refused-held-sub";
        st.registry.upsert_interactive(sub, Path::new("."), "proj", "2026-11-05T00:00:00Z");
        let root = crate::settings::paths::data_dir().unwrap();
        assert_eq!(raise_or_hold_in(&root, &st, None, sub, Alert::RefusedMerge, refused()), None, "no chat to show it in yet");
        assert!(read_held(&root).unwrap().iter().any(|h| h.sub_id == sub && h.alert == "refused_merge"));
        // A second refusal of the same sub keeps one held row.
        raise_or_hold_in(&root, &st, None, sub, Alert::RefusedMerge, refused());
        assert_eq!(read_held(&root).unwrap().len(), 1);
        assert_eq!(flush_held_alerts_in(&root, &st), 0, "still no main chat: it stays held");
        // A main chat of the project launches.
        let main = "al-refused-held-main";
        st.registry.upsert_interactive(main, Path::new("."), "proj", "2026-11-05T00:00:01Z");
        crate::sessions::chat_config::set_subchats_on(main, true);
        assert_eq!(flush_held_alerts_in(&root, &st), 1);
        assert_one_row(main, Alert::RefusedMerge, Some(sub));
        assert!(!held_path(&root).exists(), "the hold file is gone once everything in it is drawn");
        assert_eq!(flush_held_alerts_in(&root, &st), 0);
        assert_one_row(main, Alert::RefusedMerge, Some(sub));
    }
}

/// An alert state file written before the `alert` field existed must keep loading: a card-log line
/// with no `alert` key, a held-alerts file with fields missing or extra.
#[test]
fn old_shaped_state_still_loads() {
    let line = r#"{"id":"c1","ts":5,"parent_id":"main","kind":"blocker","sub_id":"s","verdict":"v","text":"t","by_app":true}"#;
    let e: CardEntry = serde_json::from_str(line).unwrap();
    assert_eq!(e.alert, None);
    assert!(e.by_app);
    // An entry with no alert serializes with no `alert` key, so an older build reads a newer log unchanged.
    assert!(!serde_json::to_string(&e).unwrap().contains("\"alert\""));
    // An entry from a build that has an alert this one does not know reads as no known alert, never a failure.
    let future: CardEntry = serde_json::from_str(r#"{"id":"c2","ts":6,"parent_id":"main","kind":"blocker","alert":"from_the_future"}"#).unwrap();
    assert_eq!(Alert::from_slug(future.alert.as_deref().unwrap()), None);

    let _data = TempDataDir::new();
    let root = crate::settings::paths::data_dir().unwrap();
    std::fs::create_dir_all(root.join("subchats")).unwrap();
    std::fs::write(held_path(&root), r#"[{"sub_id":"s"},{"sub_id":"t","alert":"refused_merge","new_field":1}]"#).unwrap();
    let held = read_held(&root).unwrap();
    assert_eq!(held.len(), 2);
    assert_eq!(held[0], HeldAlert { sub_id: "s".into(), ..HeldAlert::default() });
    assert_eq!(held[1].alert, "refused_merge");
    // A file nobody can parse is set aside as `.bad`, never read as an empty list a writer would then replace.
    std::fs::write(held_path(&root), "{not json").unwrap();
    let kept_aside = |dir: &Path| std::fs::read_dir(dir).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("held-alerts.json.bad"));
    assert!(!kept_aside(&root.join("subchats")));
    let _ = read_held(&root);
    assert!(kept_aside(&root.join("subchats")), "the unreadable bytes are kept");

    // The refused-merge branch file: an entry with no tree info loads and settles nothing.
    std::fs::write(branches_path(&root), r#"[{"sub_id":"s"},{"sub_id":"t","info":{"branch":"b"},"new_field":1}]"#).unwrap();
    let kept = read_branches(&root).unwrap();
    assert_eq!(kept[0], RefusedBranch { sub_id: "s".into(), info: None });
    assert_eq!(kept[1].info.as_ref().map(|i| i.branch.as_str()), Some("b"));
}
