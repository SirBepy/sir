//! What Joe can do to a queued sub from its menu on the dashboard: start it now,
//! or drop it. "Queued" means the daemon holds the sub without a child (`held`):
//! it waits for the sub named in `after`, for the writer slot, or for its worktree.
//! A sub that already started is not queued, so both actions refuse it.

use super::{held, lost_hold, writers};
use crate::daemon::state::DaemonState;
use std::sync::Arc;

/// The name Joe sees for `sub_id`, for the messages below.
fn name_of(state: &DaemonState, sub_id: &str) -> String {
    state.registry.get(sub_id).map(|i| super::tool::label(&i)).unwrap_or_else(|| sub_id.chars().take(8).collect())
}

/// Checks that `sub_id` is a live sub the daemon is holding without a child.
fn check_queued(state: &DaemonState, sub_id: &str) -> Result<(), String> {
    let inst = state.registry.get(sub_id).ok_or_else(|| format!("unknown session: {sub_id}"))?;
    if !super::is_sub(&inst) {
        return Err(format!("{} is not a sub.", name_of(state, sub_id)));
    }
    if inst.ended_at.is_some() || inst.end_reason.is_some() {
        return Err(format!("{} has already ended.", name_of(state, sub_id)));
    }
    let has = |id: &str| crate::context_status::resolve_transcript(&state.registry, id).is_some();
    if !lost_hold::never_started(state, &inst, &has) {
        return Err(format!(
            "{} has started, so it is not queued: only a sub that never ran can be dropped or started now. Ask Joe to end it from its card or the chat menu.",
            name_of(state, sub_id)
        ));
    }
    Ok(())
}

/// The record of the sub `sub_id` when it runs on a paired machine (it has no row here),
/// checked as `check_queued` checks a local one: only a sub registered on its host and
/// still waiting can be started or dropped from the menu.
fn queued_remote(state: &DaemonState, sub_id: &str) -> Option<Result<super::remote::records::RemoteSub, String>> {
    use super::remote::records::{self, RemoteState};
    if state.registry.get(sub_id).is_some() {
        return None;
    }
    let rec = records::get(sub_id)?;
    let name = super::remote::actions::name_of(&rec);
    Some(match rec.state {
        RemoteState::Held => Ok(rec),
        RemoteState::Ended => Err(format!("{name} has already ended.")),
        RemoteState::Running | RemoteState::Finished => Err(format!(
            "{name} has started, so it is not queued: only a sub that never ran can be dropped or started now. Ask Joe to end it from its card or the chat menu."
        )),
    })
}

/// [`drop_now`] for a menu that may name a sub on a paired machine: its host decides
/// whether it ever ran, so this is a call and the host's refusal is the answer.
pub async fn drop_any(state: &Arc<DaemonState>, sub_id: &str) -> Result<String, String> {
    match queued_remote(state, sub_id) {
        Some(rec) => super::remote::actions::drop_never_started(state, &rec?).await,
        None => drop_now(state, sub_id),
    }
}

/// Ends a sub that never started, for a job nobody wants any more. It ran nothing, so
/// nothing is lost, and it stops counting toward the cap. Returns its name. This is
/// `subchat drop`, shared with Joe's menu.
pub fn drop_now(state: &Arc<DaemonState>, sub_id: &str) -> Result<String, String> {
    check_queued(state, sub_id)?;
    let name = name_of(state, sub_id);
    held::drop_held(state, sub_id);
    Ok(name)
}

/// [`drop_now`] for the main chat's own `subchat drop`: the queued subs waiting behind
/// the dropped one are marked first (`dropped_targets`), so they raise no card for Joe
/// and the main chat is told about them once, in one line. Joe's menu drop stays
/// [`drop_any`]: that drop is his own decision and has no main chat to tell.
pub fn drop_by_main_chat(state: &Arc<DaemonState>, sub_id: &str) -> Result<String, String> {
    check_queued(state, sub_id)?;
    super::dropped_targets::note_drop(sub_id);
    let dropped = drop_now(state, sub_id);
    if dropped.is_err() {
        // A drop that did not happen leaves the target alive: its waiters must not stay quiet if it later ends on its own.
        super::dropped_targets::unmark_target(sub_id);
    }
    dropped
}

/// What `end` answers: the sub is closed and its place in the writer line is free.
pub(super) const ENDED_NOTE: &str = "ended; its writer slot, if it held one, is released and the next queued sub starts. Its commits stay on its own branch. A sub queued behind it by after stays queued and Joe is not asked: you get one line naming such subs, and drop or re-create them";

/// `subchat end`: closes a sub of the caller's family that is not mid-turn, for one that
/// sits idle holding the writer slot or that no one needs any more. Joe's own "End it" is
/// the same `resume::end_sub`; a sub that never started is dropped as `subchat drop` does
/// it. Refused for a working sub (its turn is not the main chat's to cut), a finished one
/// (it holds nothing, and ending it would turn the subs waiting on it into blocked waits)
/// and one on a paired machine (its host decides). The caller scopes `sub_id` to its own
/// subs; this checks `is_sub` as every action here does.
pub fn end_by_main_chat(state: &Arc<DaemonState>, sub_id: &str) -> Result<String, String> {
    end_by_main_chat_with(state, sub_id, crate::context_status::resolve_transcript(&state.registry, sub_id))
}

/// [`end_by_main_chat`] with the sub's transcript given, so a test names its own.
pub(super) fn end_by_main_chat_with(state: &Arc<DaemonState>, sub_id: &str, transcript: Option<std::path::PathBuf>) -> Result<String, String> {
    let inst = state.registry.get(sub_id).ok_or_else(|| format!("unknown session: {sub_id}"))?;
    if !super::is_sub(&inst) {
        return Err(format!("{} is not a sub.", name_of(state, sub_id)));
    }
    if inst.ended_at.is_some() || inst.end_reason.is_some() {
        return Err(format!("{} has already ended.", name_of(state, sub_id)));
    }
    let has = |id: &str| crate::context_status::resolve_transcript(&state.registry, id).is_some();
    if lost_hold::never_started(state, &inst, &has) {
        return drop_by_main_chat(state, sub_id);
    }
    if (inst.busy && state.sessions.contains_key(sub_id)) || inst.local_task_running {
        return Err(format!(
            "{} is in the middle of a turn, so it is not ended from here: let the turn finish (it may then finish by itself), or ask Joe to end it from its card.",
            name_of(state, sub_id)
        ));
    }
    if inst.subchat_finished {
        return Err(format!("{} has finished: it holds no writer slot and runs nothing, so there is nothing to end.", name_of(state, sub_id)));
    }
    // A merge told to be resolved, or one landing, belongs to the sub: ending it would tear the tree down mid-conflict.
    if super::merge_followup::unresolved(sub_id) || super::merge_followup::landing_in_flight(sub_id) {
        return Err(format!("{} has a merge to resolve or land: end it after that, or give the merge up with drop.", name_of(state, sub_id)));
    }
    let name = name_of(state, sub_id);
    // A holder with edits it has not committed keeps the slot (the idle sweep does the same): ending
    // it would free the slot for a second writer beside half-written files. One whose transcript
    // cannot be read keeps it too, as in the sweep: its edits cannot be seen, so it is not clean.
    if writers::holds_slot(sub_id) {
        let cwd = inst.cwd.clone();
        let Some(transcript) = transcript else {
            return Err(format!(
                "{name} holds this project's writer slot and its transcript cannot be read, so the app cannot tell whether it has edits it has not committed. Ask it to commit or finish with the subchat tool (action send), or ask Joe to end it from its card."
            ));
        };
        let dirty = super::git::own_uncommitted(&transcript, &cwd);
        if !dirty.is_empty() {
            return Err(format!(
                "{name} holds this project's writer slot with edits it has not committed ({}): ending it would free the slot beside those files. Tell it to commit with the subchat tool (action send), then end it.",
                dirty.join(", ")
            ));
        }
    }
    // As a drop: the subs queued behind it ask the main chat once, never Joe.
    super::dropped_targets::note_drop(sub_id);
    if !super::resume::end_sub(state, sub_id) {
        super::dropped_targets::unmark_target(sub_id);
        return Err(format!("{name} has already ended."));
    }
    Ok(name)
}

/// What `start` answers after a started sub that was waiting on an `after`.
pub(super) const STARTED_NOTE: &str = "started without waiting for what it was queued behind";

/// Why `sub_id`, a queued sub, may not be started by the main chat now, or `Ok`. The main
/// chat starts a sub whose wait cannot end by itself: a target that ended blocked, or a
/// sub Joe's card left parked. A sub still waiting for a running target, for the writer
/// slot or for its tree starts by itself when that is done, so starting it here would
/// only cut its line.
fn check_may_start(state: &DaemonState, sub_id: &str) -> Result<(), String> {
    use super::held::AfterState;
    let (entry, parked) = match queued_remote(state, sub_id) {
        Some(rec) => {
            let rec = rec?;
            (rec.wait(), super::remote::after::parked(sub_id))
        }
        None => match held::all().into_iter().find(|h| h.sub_id == sub_id) {
            Some(h) => (h, held::parked(sub_id)),
            None => return Ok(()),
        },
    };
    let name = name_of(state, sub_id);
    // `Some("")` is a hold whose last target the main chat skipped: its wait is over, not the writer's.
    if entry.after.is_none() {
        return Err(format!("{name} waits for the writer slot or for its worktree, and starts by itself when that is free: it is not started from here."));
    }
    match held::evaluate_after(state, &entry).0 {
        AfterState::Pending => Err(format!(
            "{name} still waits for {}, which has not finished: it starts by itself when it has. Start it from here only once that sub has ended blocked, or drop it.",
            entry.names_display()
        )),
        AfterState::Clean if !parked => Err(format!("{name} starts by itself within a minute: what it waited for is done.")),
        _ => Ok(()),
    }
}

/// `subchat start`: starts a queued sub whose wait cannot end by itself ([`check_may_start`]),
/// the main chat's way to settle what Joe's "Start it anyway or drop it?" card asks, by the
/// same [`start_now`] as his menu. Its card, if drawn, comes down. Returns its name.
pub async fn start_by_main_chat(state: &Arc<DaemonState>, sub_id: &str) -> Result<String, String> {
    let is_remote = state.registry.get(sub_id).is_none();
    if !is_remote {
        check_queued(state, sub_id)?;
    }
    check_may_start(state, sub_id)?;
    let name = name_of(state, sub_id);
    start_now(state, sub_id).await?;
    if is_remote {
        super::remote::after::drop_cards(state, sub_id);
    } else {
        super::plumbing::close_cards(state, sub_id).await;
    }
    Ok(name)
}

/// Whether the queued gate `sub_id` waits on nothing that finishes by itself: one `after`
/// target ended blocked, and every other target is settled too (finished with its merge
/// landed, or ended blocked), so no merge it would wait for is still coming.
fn gate_wait_is_over(state: &DaemonState, sub_id: &str) -> bool {
    use super::held::AfterState;
    let Some(entry) = held::all().into_iter().find(|h| h.sub_id == sub_id) else { return false };
    if entry.after.is_none() {
        return false;
    }
    let states: Vec<AfterState> = entry.target_ids().into_iter().map(|id| held::after_state(state, id)).collect();
    states.iter().any(|s| matches!(s, AfterState::Blocked(_))) && !states.iter().any(|s| matches!(s, AfterState::Pending))
}

/// Starts a held sub's child at once, in its own worktree when it has one, without
/// waiting for the sub it was told to follow or for its turn in the writer queue.
/// A writer on the shared checkout that starts ahead of the slot is not unsafe: its
/// first edit is refused and queues it, as for any sub that lost the slot. A failed
/// start changes nothing (it stays held, in line and parked as it was) and says why.
pub async fn start_now(state: &Arc<DaemonState>, sub_id: &str) -> Result<(), String> {
    // A sub on a paired machine: its host starts it, after bringing its tree up to date.
    if let Some(rec) = queued_remote(state, sub_id) {
        let rec = rec?;
        // Ahead of the claim and the unpark: a refused start leaves the sub parked as it was.
        if super::put_away::is_paused_sub(&rec.main_id, &rec.sub_id) {
            return Err(super::put_away::refusal(&rec.main_id));
        }
        let Some(_claim) = super::remote::after::claim(sub_id) else {
            return Err(format!("{} is already starting.", super::remote::actions::name_of(&rec)));
        };
        super::remote::after::set_parked(sub_id, false);
        return super::remote::actions::start(state, &rec).await;
    }
    check_queued(state, sub_id)?;
    // A gate waits for the commits of finished subs to land and for the gate before it,
    // and its work (a push) is not something the write guard can refuse afterwards.
    // A gate whose earlier job ended blocked (or was skipped out of its wait) has no merge
    // left to wait for: the main chat starts it as Joe's "Start it anyway" card would.
    if super::is_gate(sub_id) && !gate_wait_is_over(state, sub_id) {
        return Err(format!("{} is a gate sub: it pushes from the main checkout after the merges in flight, so it starts by itself when they are done.", name_of(state, sub_id)));
    }
    // The claim is taken here and kept until the queue is cleaned up: `launch_held` answers Ok to
    // a caller that lost the claim, which would read here as "started" and release the slot of a
    // launch that may still fail.
    let Some(_claim) = held::claim_launch(sub_id) else {
        return Err(format!("{} is already starting.", name_of(state, sub_id)));
    };
    // "Start now" on a paused sub takes the pause back.
    let paused = super::pause::paused_by_joe(state, sub_id);
    if paused {
        state.registry.set_frozen(sub_id, false);
    }
    let started = held::launch_claimed(state, sub_id).await;
    if started.is_err() {
        if paused {
            state.registry.set_frozen(sub_id, true);
        }
        // A launch that failed after the spawn put the hold back without its place in line.
        if writers::stamp_places_of(state, sub_id) {
            crate::daemon::machines::publish_instances_changed(state);
        }
        return started;
    }
    // Only once it runs: out of the line, or the queue would start it a second time
    // when its turn came. Doing this first would need a way back into the line on
    // failure, and putting it back re-queues every other parked sub with it.
    writers::skip_queue(state, sub_id);
    held::set_parked(sub_id, false);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::daemon::subchats::held::{Held, LaunchSpec};
    use crate::daemon::subchats::{store_sub_brief, TempDataDir};
    use crate::types::Settings;
    use std::path::Path;

    fn state() -> Arc<DaemonState> {
        DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
    }

    /// A sub held behind `after`, registered and held the way `spawn_chat` leaves it.
    fn queued_sub(st: &DaemonState, tag: &str) -> String {
        let (main, id) = (format!("{tag}-main"), format!("{tag}-sub"));
        st.registry.upsert_interactive(&main, Path::new("."), "proj", "2026-11-12T00:00:00Z");
        st.registry.upsert_interactive(&id, Path::new("."), "proj", "2026-11-12T00:00:00Z");
        st.registry.set_subchat_of(&id, Some(main.clone()));
        st.registry.set_name(&id, tag.to_string());
        store_sub_brief(&id, &main);
        held::hold(
            st,
            Held {
                sub_id: id.clone(),
                reason: "waiting for header".into(),
                after: Some(format!("{tag}-target")),
                after_name: "header".into(),
                cleared: Vec::new(),
                launch: LaunchSpec { cwd: Path::new(".").to_path_buf(), first_message: "go".into(), ..LaunchSpec::default() },
            },
        )
        .unwrap();
        id
    }

    #[tokio::test]
    async fn dropping_a_queued_sub_ends_it_without_running_it_and_refuses_one_that_ran() {
        let _data = TempDataDir::new();
        let st = state();
        let id = queued_sub(&st, "qd-drop");
        assert_eq!(drop_now(&st, &id).unwrap(), "qd-drop");
        assert!(st.registry.get(&id).unwrap().ended_at.is_some());
        assert!(!held::is_held(&id), "its recipe is forgotten, so it can never start later");
        assert!(drop_now(&st, &id).unwrap_err().contains("already ended"));

        let ran = format!("qd-drop-ran-sub");
        st.registry.upsert_interactive(&ran, Path::new("."), "proj", "2026-11-12T00:00:00Z");
        st.registry.set_subchat_of(&ran, Some("qd-drop-main".into()));
        st.registry.set_busy(&ran, true);
        assert!(drop_now(&st, &ran).unwrap_err().contains("has started"));
        assert!(st.registry.get(&ran).unwrap().ended_at.is_none());
    }

    /// A sub that ran (it has a stored chat state) and sits idle in `cwd`.
    fn started_sub(st: &DaemonState, tag: &str, cwd: &Path) -> String {
        let (main, id) = (format!("{tag}-main"), format!("{tag}-sub"));
        st.registry.upsert_interactive(&main, cwd, "proj", "2026-12-22T00:00:00Z");
        st.registry.upsert_interactive(&id, cwd, "proj", "2026-12-22T00:00:00Z");
        st.registry.set_subchat_of(&id, Some(main.clone()));
        st.registry.set_name(&id, tag.to_string());
        store_sub_brief(&id, &main);
        crate::sessions::chat_state::set_busy(&id, false);
        id
    }

    /// pc-2018: an idle sub that holds the writer slot is closed by the main chat, the slot
    /// is free, and the next sub in line holds it.
    #[tokio::test]
    async fn the_main_chat_ends_an_idle_started_sub_and_the_next_writer_gets_the_slot() {
        let _data = TempDataDir::new();
        let st = state();
        let (_dir, root) = crate::daemon::subchats::git::test_repo::init();
        let holder = started_sub(&st, "qd-end-h", &root);
        let waiter = started_sub(&st, "qd-end-w", &root);
        writers::queue_behind_for_test(&root, &holder, &waiter);
        assert_eq!(writers::holder_of(&root).as_deref(), Some(holder.as_str()));
        let tp = crate::daemon::subchats::git::test_repo::transcript(_dir.path(), &[]);
        assert_eq!(end_by_main_chat_with(&st, &holder, Some(tp)).unwrap(), "qd-end-h");
        assert!(st.registry.get(&holder).unwrap().ended_at.is_some());
        assert_eq!(writers::holder_of(&root).as_deref(), Some(waiter.as_str()), "the slot moved on");
        assert!(end_by_main_chat(&st, &holder).unwrap_err().contains("already ended"));
    }

    /// A holder with edits it has not committed is not ended from here: that would free the
    /// slot for a second writer beside its half-written files.
    #[tokio::test]
    async fn end_refuses_a_slot_holder_with_uncommitted_edits_of_its_own() {
        let _data = TempDataDir::new();
        let st = state();
        let (dir, root) = crate::daemon::subchats::git::test_repo::init();
        let holder = started_sub(&st, "qd-end-dirty-h", &root);
        let waiter = started_sub(&st, "qd-end-dirty-w", &root);
        writers::queue_behind_for_test(&root, &holder, &waiter);
        let mine = root.join("mine.txt");
        std::fs::write(&mine, "x").unwrap();
        let tp = crate::daemon::subchats::git::test_repo::transcript(dir.path(), &[("Write", &mine)]);
        let e = end_by_main_chat_with(&st, &holder, Some(tp.clone())).unwrap_err();
        assert!(e.contains("not committed") && e.contains("mine.txt"), "{e}");
        assert!(st.registry.get(&holder).unwrap().ended_at.is_none());
        assert_eq!(writers::holder_of(&root).as_deref(), Some(holder.as_str()), "the slot stays with it");
        crate::daemon::subchats::git::test_repo::git(&root, &["add", "mine.txt"]);
        crate::daemon::subchats::git::test_repo::git(&root, &["commit", "-q", "-m", "mine"]);
        assert_eq!(end_by_main_chat_with(&st, &holder, Some(tp)).unwrap(), "qd-end-dirty-h", "committed, it may end");
    }

    /// pc-2043: a holder whose transcript cannot be read keeps the slot, the same rule the
    /// idle sweep (`writers/idle.rs`) follows: unseen edits are not a clean tree.
    #[tokio::test]
    async fn end_refuses_a_slot_holder_whose_transcript_cannot_be_read() {
        let _data = TempDataDir::new();
        let st = state();
        let (_dir, root) = crate::daemon::subchats::git::test_repo::init();
        let holder = started_sub(&st, "qd-end-unread-h", &root);
        let waiter = started_sub(&st, "qd-end-unread-w", &root);
        writers::queue_behind_for_test(&root, &holder, &waiter);
        let e = end_by_main_chat_with(&st, &holder, None).unwrap_err();
        assert!(e.contains("cannot be read") && e.contains("Joe"), "{e}");
        assert!(st.registry.get(&holder).unwrap().ended_at.is_none());
        assert_eq!(writers::holder_of(&root).as_deref(), Some(holder.as_str()), "the slot stays with it");
    }

    #[tokio::test]
    async fn end_refuses_a_chat_that_is_not_a_sub_a_finished_sub_and_drops_one_that_never_ran() {
        let _data = TempDataDir::new();
        let st = state();
        st.registry.upsert_interactive("qd-end-plain", Path::new("."), "proj", "2026-12-22T00:00:00Z");
        assert!(end_by_main_chat(&st, "qd-end-plain").unwrap_err().contains("not a sub"));
        assert!(end_by_main_chat(&st, "qd-end-nobody").unwrap_err().contains("unknown session"));

        let done = started_sub(&st, "qd-end-done", Path::new("."));
        st.registry.set_subchat_finished(&done, true);
        assert!(end_by_main_chat(&st, &done).unwrap_err().contains("has finished"));
        assert!(st.registry.get(&done).unwrap().ended_at.is_none());

        let queued = queued_sub(&st, "qd-end-queued");
        assert_eq!(end_by_main_chat(&st, &queued).unwrap(), "qd-end-queued");
        assert!(!held::is_held(&queued), "a sub that never ran is dropped, recipe and all");
    }

    /// A sub whose refused merge still has to be resolved keeps its tree: ending it would
    /// abandon the merge mid-conflict.
    #[tokio::test]
    async fn end_refuses_a_sub_whose_merge_is_still_to_resolve() {
        let _data = TempDataDir::new();
        let st = state();
        let id = started_sub(&st, "qd-end-merge", Path::new("."));
        super::super::pending_merges::store(&id, super::super::pending_merges::Cause::Refused, vec!["a.rs".into()]);
        assert!(end_by_main_chat(&st, &id).unwrap_err().contains("merge to resolve"));
        assert!(st.registry.get(&id).unwrap().ended_at.is_none());
        super::super::pending_merges::remove(&id);
        assert_eq!(end_by_main_chat(&st, &id).unwrap(), "qd-end-merge", "once it is gone the sub may end");
    }

    /// The subs behind an ended sub are marked, so they raise no card for Joe: the main
    /// chat is told once.
    #[tokio::test]
    async fn ending_a_target_marks_the_subs_queued_behind_it_for_the_main_chat() {
        let _data = TempDataDir::new();
        let st = state();
        let target = started_sub(&st, "qd-end-t", Path::new("."));
        let waiter = queued_sub(&st, "qd-end-q");
        let mut entry = held::all().into_iter().find(|h| h.sub_id == waiter).unwrap();
        entry.after = Some(target.clone());
        assert_eq!(super::super::dropped_targets::count_behind(&target), 0, "nobody waits on it yet");
        held::release(&st, &waiter);
        held::hold(&st, entry).unwrap();
        assert_eq!(super::super::dropped_targets::count_behind(&target), 1);
        end_by_main_chat(&st, &target).unwrap();
        assert!(
            matches!(
                super::super::dropped_targets::check(&st, &held::all().into_iter().find(|h| h.sub_id == waiter).unwrap()),
                super::super::dropped_targets::Check::Quiet | super::super::dropped_targets::Check::Announce
            ),
            "the main chat dropped the target itself, so Joe is not asked"
        );
    }

    fn hold_after(st: &DaemonState, tag: &str, after: Option<&str>) -> String {
        let id = queued_sub(st, tag);
        let mut entry = held::all().into_iter().find(|h| h.sub_id == id).unwrap();
        entry.after = after.map(str::to_string);
        held::release(st, &id);
        held::hold(st, entry).unwrap();
        id
    }

    /// pc-2019: the main chat starts a sub whose target ended blocked or is gone, never one
    /// still waiting for a running target, for the slot or for a clean target.
    #[tokio::test]
    async fn the_main_chat_may_start_a_sub_only_when_its_wait_cannot_end_by_itself() {
        let _data = TempDataDir::new();
        let st = state();

        let for_slot = hold_after(&st, "qd-may-slot", None);
        assert!(check_may_start(&st, &for_slot).unwrap_err().contains("writer slot"));

        let running = started_sub(&st, "qd-may-run", Path::new("."));
        st.registry.set_busy(&running, true);
        let on_running = hold_after(&st, "qd-may-pending", Some(&running));
        assert!(check_may_start(&st, &on_running).unwrap_err().contains("still waits for"));

        let finished = started_sub(&st, "qd-may-fin", Path::new("."));
        st.registry.set_subchat_finished(&finished, true);
        let on_clean = hold_after(&st, "qd-may-clean", Some(&finished));
        assert!(check_may_start(&st, &on_clean).unwrap_err().contains("starts by itself within a minute"));
        held::set_parked(&on_clean, true);
        assert!(check_may_start(&st, &on_clean).is_ok(), "Joe's skip or a failed start parked it: nothing else will start it");

        let on_gone = hold_after(&st, "qd-may-gone", Some("qd-may-nobody-sub"));
        assert!(check_may_start(&st, &on_gone).is_ok(), "its target no longer exists, which reads as blocked");

        let ended = started_sub(&st, "qd-may-end", Path::new("."));
        st.registry.mark_ended(&ended, crate::types::EndReason::Manual, "2026-12-22T00:00:00Z");
        let on_ended = hold_after(&st, "qd-may-ended", Some(&ended));
        assert!(check_may_start(&st, &on_ended).is_ok(), "its target ended before it finished");
    }

    #[tokio::test]
    async fn start_by_main_chat_refuses_before_it_launches_anything() {
        let _data = TempDataDir::new();
        let st = state();
        let running = started_sub(&st, "qd-sbm-run", Path::new("."));
        st.registry.set_busy(&running, true);
        let id = hold_after(&st, "qd-sbm-pending", Some(&running));
        assert!(start_by_main_chat(&st, &id).await.unwrap_err().contains("still waits for"));
        assert!(held::is_held(&id), "a refused start leaves it queued");
        assert!(!held::launching(&id));
        assert!(start_by_main_chat(&st, &running).await.unwrap_err().contains("has started"));
    }

    #[tokio::test]
    async fn start_now_refuses_a_gate_and_a_sub_whose_launch_is_already_in_flight() {
        let _data = TempDataDir::new();
        let st = state();
        let running = started_sub(&st, "qd-gate-run", Path::new("."));
        st.registry.set_busy(&running, true);
        let gate = hold_after(&st, "qd-gate", Some(&running));
        let mut brief = crate::sessions::chat_config::get(&gate).unwrap().subchat.unwrap();
        brief.gate = true;
        crate::sessions::chat_config::set_subchat(&gate, Some(brief));
        assert!(start_now(&st, &gate).await.unwrap_err().contains("gate sub"));
        assert!(held::is_held(&gate), "a refused start leaves it queued");

        // pc-2019: once what it waited for ended blocked (here: it is gone) the merges it
        // would wait for are not coming, so the gate is started like any other queued sub.
        let orphan_gate = queued_sub(&st, "qd-gate-orphan");
        let mut brief = crate::sessions::chat_config::get(&orphan_gate).unwrap().subchat.unwrap();
        brief.gate = true;
        crate::sessions::chat_config::set_subchat(&orphan_gate, Some(brief));
        assert!(gate_wait_is_over(&st, &orphan_gate));
        assert!(!gate_wait_is_over(&st, &gate), "a gate behind a running sub still waits for it");

        // One target blocked, another still running: its merge is still coming, so the gate waits.
        let two = hold_after(&st, "qd-gate-two", Some(&format!("qd-gate-two-gone\n{running}")));
        assert!(!gate_wait_is_over(&st, &two));
        let finished = started_sub(&st, "qd-gate-fin", Path::new("."));
        st.registry.set_subchat_finished(&finished, true);
        let blocked_and_clean = hold_after(&st, "qd-gate-bc", Some(&format!("qd-gate-bc-gone\n{finished}")));
        assert!(gate_wait_is_over(&st, &blocked_and_clean), "blocked plus a cleanly finished target: nothing is coming");
        // No `claude` in a unit test: the launch is what refuses, never the gate rule.
        let err = start_now(&st, &orphan_gate).await.unwrap_err();
        assert!(!err.contains("gate sub"), "{err}");

        let busy = queued_sub(&st, "qd-busy");
        let _claim = held::claim_launch(&busy).expect("nobody is launching it yet");
        assert!(start_now(&st, &busy).await.unwrap_err().contains("already starting"));
        assert!(held::is_held(&busy));
    }

    #[tokio::test]
    async fn starting_a_queued_sub_refuses_one_that_is_not_held_or_not_a_sub_and_leaves_a_held_one_held_when_the_launch_fails() {
        let _data = TempDataDir::new();
        let st = state();
        st.registry.upsert_interactive("qd-plain", Path::new("."), "proj", "2026-11-12T00:00:00Z");
        assert!(start_now(&st, "qd-plain").await.unwrap_err().contains("not a sub"));
        assert!(start_now(&st, "qd-ghost").await.unwrap_err().contains("unknown session"));

        // The launch has no `claude` to run in a unit test, so it fails; the sub
        // must still be held (and parked is cleared) rather than lost.
        let id = queued_sub(&st, "qd-start");
        held::set_parked(&id, true);
        assert!(start_now(&st, &id).await.is_err());
        assert!(held::is_held(&id), "a failed start keeps the sub queued so subchat retry still works");
        assert!(st.registry.get(&id).unwrap().ended_at.is_none());
    }
}
