use super::*;

// ---- leaving the sub role --------------------------------------------------------------------------

/// Commits on the sub's branch that the target lacks, `None` when it has no tree
/// or the branch is gone. A branch that exists but cannot be counted (the target
/// ref is missing, git failed) reads as one commit: it may hold work, and
/// `remove_if_safe_onto` keeps such a tree the same way.
pub(in crate::daemon::subchats) fn unmerged_count(info: &WorktreeInfo) -> Option<u32> {
    let repo = Path::new(&info.repo);
    branch_exists(repo, &info.branch).then(|| count(repo, &format!("{}..{}", branch_ref(&info.target), branch_ref(&info.branch))).unwrap_or(1))
}

/// Whether a refused-merge branch has landed in its target. While the branch exists only a
/// clean "0 commits ahead" proves it. Once it is gone (merged by hand, then deleted) the
/// target must hold the tip it had when the merge was refused; with no tip kept (a row from
/// an older build) or a target that lacks it, a gone branch is no proof.
pub(in crate::daemon::subchats) fn has_landed(info: &WorktreeInfo) -> bool {
    match unmerged_count(info) {
        Some(n) => n == 0,
        None => {
            let repo = Path::new(&info.repo);
            info.tip.as_deref().is_some_and(|tip| branch_exists(repo, &info.target) && is_ancestor(repo, tip, &branch_ref(&info.target)))
        }
    }
}

/// The commit `branch` points at, `None` when it is gone or git failed.
fn branch_tip(repo: &Path, branch: &str) -> Option<String> {
    let o = run(repo, &["rev-parse", "--verify", "--quiet", &branch_ref(branch)]);
    (o.ok && !o.out.trim().is_empty()).then(|| o.out.trim().to_string())
}

/// Whether the sub's own worktree branch holds commits its target lacks (a merge
/// refused for some cause, or never run). Closing such a sub strands them, because
/// `subchat merge` refuses an ended sub. A visiting sub is never unmerged here: its
/// target is a branch of its home machine, and the home lands its commits.
pub(in crate::daemon::subchats) fn has_unmerged(sub_id: &str) -> bool {
    #[cfg(test)]
    COUNTED_ON.lock().unwrap_or_else(|p| p.into_inner()).insert(sub_id.to_string(), std::thread::current().id());
    !super::super::is_visiting(sub_id) && info_of(sub_id).and_then(|i| unmerged_count(&i)).is_some_and(|n| n > 0)
}

/// [`has_unmerged`] for an async caller: the `git rev-list` behind it runs on the
/// blocking pool, so a tick that asks about many subs never holds up a runtime worker.
/// A count that could not run reads as unmerged: the sub stays open.
pub(in crate::daemon::subchats) async fn has_unmerged_off_worker(sub_id: &str) -> bool {
    let id = sub_id.to_string();
    tokio::task::spawn_blocking(move || has_unmerged(&id)).await.unwrap_or(true)
}

/// The thread [`has_unmerged`] last ran on for each sub, for the test that proves the
/// age close counts off the async worker.
#[cfg(test)]
static COUNTED_ON: Mutex<std::collections::BTreeMap<String, std::thread::ThreadId>> = Mutex::new(std::collections::BTreeMap::new());

#[cfg(test)]
pub(super) fn counted_on(sub_id: &str) -> Option<std::thread::ThreadId> {
    COUNTED_ON.lock().unwrap_or_else(|p| p.into_inner()).get(sub_id).copied()
}

/// The subs of `parent` (running or finished, not ended) whose worktree branch
/// holds commits the target lacks, with how many. Closing the main chat would end
/// them and leave those commits on a branch nobody is looking at, so the close
/// approval names them.
pub fn unmerged_subs(state: &DaemonState, parent: &str) -> Vec<(String, u32)> {
    state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.subchat_of.as_deref() == Some(parent) && i.ended_at.is_none())
        .filter_map(|i| {
            let n = unmerged_count(&info_of(&i.session_id)?).filter(|n| *n > 0)?;
            Some((super::super::spawn::label(&i), n))
        })
        .collect()
}

/// A worktree sub just left the sub role (Joe's "Move to sidebar", or the main
/// chat is gone and the sub was promoted): clearing its brief took the tree with
/// it, so nothing would merge it or remove it any more. This lands its commits at
/// once, the same merge a finish does, and always says in the main chat's window
/// where the branch is: the chat keeps the worktree as its folder, so it cannot be
/// removed under it. A refused merge is a `blocker` card naming the branch and
/// path. `parent` is the chat the sub had; with none, the row is drawn in the
/// project's own main chat, or held in held-alerts.json until one launches.
pub async fn on_moved(state: &Arc<DaemonState>, sub_id: &str, mut info: WorktreeInfo, parent: Option<String>) {
    let (id, tree) = (sub_id.to_string(), info.clone());
    let outcome = tokio::task::spawn_blocking(move || {
        let ahead = unmerged_count(&tree).unwrap_or(0);
        let landing = land(&id, &tree);
        // Read after the merge try, so it is the tip the refused row is about.
        (ahead, landing, branch_tip(Path::new(&tree.repo), &tree.branch))
    })
    .await;
    let Ok((ahead, landing, tip)) = outcome else { return };
    let where_it_is = format!("It keeps its worktree at {} as its folder, on branch {}.", info.path, info.branch);
    // Only a refused merge is Joe's to act on. A clean move (merged, or nothing to
    // merge) is a fact for the app log: a `blocker` card for it would sit in Waiting
    // on you with nothing to do about it.
    let blocker = match landing {
        Landing::Blocked(b) => {
            log::warn!("subchats: {sub_id} left the sub role with its branch {} not merged: {}", info.branch, b.text);
            Blocked {
                text: format!("{} {where_it_is} It is a normal chat now: tell it to resolve this and merge the branch.", b.text),
                ..b
            }
        }
        Landing::Merged => {
            log::info!("subchats: {sub_id} left the sub role, {ahead} commit(s) merged into {}; it keeps its worktree at {} on branch {}", info.target, info.path, info.branch);
            return;
        }
        Landing::Nothing => {
            log::info!("subchats: {sub_id} left the sub role, its branch has nothing {} lacks; it keeps its worktree at {}", info.target, info.path);
            return;
        }
    };
    // The chat it had, else the project's own main chat. With none open either, the alert waits in
    // `held-alerts.json` and is drawn once a main chat launches (`card_log::flush_held_alerts`).
    let draft = card_log::AlertText { verdict: blocker.verdict.to_string(), text: blocker.text, points: blocker.points };
    card_log::raise_or_hold(state, parent.as_deref(), sub_id, card_log::Alert::RefusedMerge, draft);
    // After the row exists, so the pass that forgets branches no open row needs cannot drop this one first. The
    // brief is gone, so the branch is kept beside the row for the pass that settles it once merged by hand.
    // Its tip goes with it: a branch merged by hand and then deleted is proved landed only by that commit.
    info.tip = tip;
    card_log::keep_refused_branch(sub_id, &info);
}
