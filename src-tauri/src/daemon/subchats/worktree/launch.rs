use super::*;

// ---- before a start or a continue -----------------------------------------------------------

/// Words for a branch that could not be brought up to date.
fn update_blocker(info: &WorktreeInfo, update: Update) -> Option<Blocked> {
    match update {
        Update::Done => None,
        Update::Conflict(files) => match conflict_landing(info, files) {
            Landing::Blocked(b) => Some(b),
            _ => None,
        },
        Update::Failed(why) => Some(Blocked {
            verdict: "Not up to date",
            text: format!("Its branch could not be brought up to date with {}: {why}. It carries on from where it was, and its worktree keeps every commit.", info.target),
            points: Vec::new(),
            cause: Cause::Other,
        }),
    }
}

/// A continued sub's first step: its branch is brought up to date with the target
/// before its message is sent. A conflict does not stop the message (the sub is
/// the one who resolves it); like any failure here it wakes the main chat
/// (`plumbing`), never a card for Joe.
pub async fn before_continue(state: &Arc<DaemonState>, sub_id: &str) {
    let Some(info) = info_of(sub_id) else { return };
    // A closed sub brought back is not closed any more: the boot sweep must not
    // take its tree the next time its row ends some other way.
    if let Some(holder) = holder_of(&info) {
        let _ = std::fs::remove_file(holder.join(CLOSED_MARK));
    }
    // A visiting sub's target is a branch of its home machine, which this clone
    // need not have: the home brings the branch up to date itself (`sub_update_branch`).
    if super::super::is_visiting(sub_id) {
        // Still counted, so a build folder delete that began before this continue skips
        // itself (and one running now finishes first), as for any other sub.
        let id = sub_id.to_string();
        let _ = tokio::task::spawn_blocking(move || note_continued(&id)).await;
        return;
    }
    let id = sub_id.to_string();
    let blocker = tokio::task::spawn_blocking(move || {
        // Before anything else, and off the async thread: it can wait on a delete.
        note_continued(&id);
        let update = rebuild_then_update(&id, &info);
        update_blocker(&info, update)
    })
    .await
    .unwrap_or(None);
    if let Some(b) = blocker {
        // The sub was just told about this very conflict and is continuing to
        // resolve it, so a card saying "tell the sub" would only repeat itself.
        if b.cause == Cause::Conflict && super::super::merge_followup::was_told(sub_id) {
            return;
        }
        super::super::plumbing::report(state, sub_id, super::super::plumbing::Problem::NotUpToDate, b.text, b.points);
    }
}

/// Makes the tree again when the idle sweep removed it (`rebuild_tree`, under the repo
/// lock) and sets it up (a bootstrap script takes minutes, so after the lock is let
/// go). `Err` is the reason it could not be made.
fn rebuild_if_gone(sub_id: &str, info: &WorktreeInfo) -> Result<(), String> {
    let rebuilt = {
        let lock = repo_lock(Path::new(&info.repo));
        let _held = lock.lock().unwrap_or_else(|p| p.into_inner());
        rebuild_tree(info)?
    };
    if rebuilt {
        log::info!("subchats: rebuilt the worktree of {sub_id} at {} from branch {}", info.path, info.branch);
        ensure_setup(info).map_err(|why| format!("the rebuilt worktree could not be set up: {why}"))?;
    }
    Ok(())
}

/// The step of a continue that runs off the async thread: a tree the idle sweep
/// removed is made again at its own path, then its branch is brought up to date. A
/// failure of either is the same "could not be brought up to date" report; the sub
/// still carries on.
fn rebuild_then_update(sub_id: &str, info: &WorktreeInfo) -> Update {
    if let Err(why) = rebuild_if_gone(sub_id, info) {
        return Update::Failed(why);
    }
    let lock = repo_lock(Path::new(&info.repo));
    let _held = lock.lock().unwrap_or_else(|p| p.into_inner());
    update_branch(sub_id, info)
}

/// Makes `sub_id`'s tree again when the idle sweep removed it, for a respawn that did
/// not come through [`before_continue`] (Joe typing to a sub, a peer's send, the
/// phone): the child starts in the tree's folder, which must exist. A tree that is
/// there costs one `.git` stat. `Err` is the reason the tree could not be made.
///
/// The returned [`TreeUse`] keeps the idle sweep off the tree until it is dropped: hold it
/// until the child is in `state.sessions`, because the sweep reads that to know a child runs.
pub async fn ensure_tree(sub_id: &str) -> Result<TreeUse, String> {
    let Some(info) = info_of(sub_id) else { return Ok(TreeUse(None)) };
    if super::super::is_visiting(sub_id) {
        return Ok(TreeUse(None));
    }
    // Marked before the wait below, so a sweep that checks from now on skips the tree.
    let used = TreeUse::begin(sub_id);
    let id = sub_id.to_string();
    let made = tokio::task::spawn_blocking(move || {
        // Waits for a removal of this very tree that already began, and counts the
        // continue so one that has not begun skips itself.
        note_continued(&id);
        if Path::new(&info.path).join(".git").exists() {
            return Ok(());
        }
        rebuild_if_gone(&id, &info)
    })
    .await
    .unwrap_or_else(|e| Err(e.to_string()));
    made.map(|()| used)
}

/// A respawn that is starting a child in a worktree sub's tree; see [`ensure_tree`].
pub struct TreeUse(Option<Arc<BuildGuard>>);

impl TreeUse {
    fn begin(sub_id: &str) -> Self {
        let guard = build_guard(sub_id);
        guard.in_use.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        TreeUse(Some(guard))
    }
}

impl Drop for TreeUse {
    fn drop(&mut self) {
        if let Some(guard) = &self.0 {
            guard.in_use.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        }
    }
}

/// Runs first in the held launch: makes the tree of a sub spawned with its tree deferred
/// (`plan_deferred`), points the row at it, and returns where the child runs and what its
/// first message says about the tree. `None` for every other sub. `cwd` is the folder the
/// sub was spawned in (the held entry's). `Err` stops the launch.
pub async fn make_tree(state: &Arc<DaemonState>, sub_id: &str, cwd: &Path) -> Result<Option<LaunchTree>, String> {
    let (id, from) = (sub_id.to_string(), cwd.to_path_buf());
    let made = tokio::task::spawn_blocking(move || make_tree_at_launch(&id, &from)).await.unwrap_or_else(|e| Err(e.to_string()));
    // The sub may have ended while the tree was made (its main chat gone, Joe's End it). Its
    // end read the brief before the tree was in it, or found it and removed it: either way
    // nothing more is made for a row that is over.
    let ended = state.registry.get(sub_id).is_none_or(|i| i.ended_at.is_some());
    let tree = match made {
        // A chat that has nothing to fix is told nothing (as `before_launch` does).
        Err(_) if ended => return Err(super::super::held::ENDED_BEFORE_START.to_string()),
        other => match other? {
            Some(tree) => tree,
            None => return Ok(None),
        },
    };
    if ended {
        let info = tree.info.clone();
        let _ = tokio::task::spawn_blocking(move || discard(&info)).await;
        return Err(super::super::held::ENDED_BEFORE_START.to_string());
    }
    state.registry.set_cwd(sub_id, &tree.cwd);
    // Saved now: a crash before the child starts must not restore a row that still points at
    // the main checkout while the brief already names a tree.
    crate::sessions::persistence::save_snapshot_default(&state.registry);
    Ok(Some(tree))
}

/// Runs in the held launch, before the child starts: sets the tree up and brings
/// its branch up to date. `Err` stops the launch, so a sub never runs in a tree
/// that is not ready; the launch's caller hands the error to the main chat.
pub async fn before_launch(state: &Arc<DaemonState>, sub_id: &str) -> Result<(), String> {
    let Some(info) = info_of(sub_id) else { return Ok(()) };
    let setup_info = info.clone();
    let setup = tokio::task::spawn_blocking(move || ensure_setup(&setup_info)).await.unwrap_or_else(|e| Err(e.to_string()));
    // The setup can take minutes, and the sub may have ended meanwhile (its main
    // chat gone, Joe's End it), which removes the tree it was just given: a failed
    // setup or a missing tree is then no problem to report to a chat that has
    // nothing to fix.
    if state.registry.get(sub_id).is_none_or(|i| i.ended_at.is_some()) {
        return Err(super::super::held::ENDED_BEFORE_START.to_string());
    }
    if let Err(why) = setup {
        log::warn!("subchats: the worktree of {sub_id} at {} could not be set up: {why}", info.path);
        return Err(format!("its worktree at {} could not be set up: {why}", info.path));
    }
    before_continue(state, sub_id).await;
    Ok(())
}
