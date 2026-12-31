use super::*;

/// The trees of subs that were closed (by hand, or with their main chat) but are
/// still on disk: a removal failed, or the daemon stopped while it ran. Each
/// is removed by the same safety checks as at the end, on a thread of its own
/// (a tree with a build folder is gigabytes). A tree that has to stay is logged
/// only: the sub's end already logged why it stayed, and `auto_close::tick` runs this
/// again every hour, so a kept tree is retried until it is merged and clean.
///
/// The same pass then removes closed folders no row names (`sweep_orphans`), and frees the build folders of finished subs that sit idle
/// (`sweep_targets`), on the same thread and after the removals, so the two never
/// work on one folder at once. A sweep that starts while another of the same daemon
/// still runs (the boot one is slow on a big tree, and the first hourly tick can land
/// inside it) does nothing: [`begin_sweep`] lets one run at a time.
pub(in super::super) fn sweep_ended(state: &Arc<DaemonState>) {
    sweep_ended_at(state, std::time::SystemTime::now());
}

/// The daemons (by state address) a sweep currently runs for.
pub(super) static SWEEPING: Mutex<Vec<usize>> = Mutex::new(Vec::new());

/// The right to sweep, held until dropped.
pub(super) struct SweepSlot(pub(super) usize);

impl Drop for SweepSlot {
    fn drop(&mut self) {
        SWEEPING.lock().unwrap_or_else(|p| p.into_inner()).retain(|k| *k != self.0);
    }
}

/// The right to sweep for `state`, or `None` while a sweep for it runs. Keyed by the
/// daemon state, so two test daemons in one process never block each other.
pub(super) fn begin_sweep(state: &Arc<DaemonState>) -> Option<SweepSlot> {
    let key = Arc::as_ptr(state) as usize;
    let mut running = SWEEPING.lock().unwrap_or_else(|p| p.into_inner());
    if running.contains(&key) {
        return None;
    }
    running.push(key);
    Some(SweepSlot(key))
}

/// [`sweep_ended`] with the clock the idle time is judged by.
pub(super) fn sweep_ended_at(state: &Arc<DaemonState>, now: std::time::SystemTime) {
    let Some(slot) = begin_sweep(state) else {
        log::info!("subchats: a worktree sweep is still running, so this one is skipped");
        return;
    };
    // The boot sweep counts as the pass the hourly tick would make next.
    super::super::auto_close::note_tree_pass();
    let trees: Vec<(String, WorktreeInfo)> = state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.subchat_of.is_some() && i.ended_at.is_some())
        .filter_map(|i| Some((i.session_id.clone(), info_of(&i.session_id)?)))
        // Only a tree `on_ended` marked: a row also ends on an app shutdown or a
        // dead process, and such a sub can still be brought back in its tree.
        .filter(|(_, info)| holder_of(info).is_some_and(|h| h.join(CLOSED_MARK).is_file()))
        .filter(|(_, info)| !in_use(state, info))
        .collect();
    let roots = target_roots(state);
    if trees.is_empty() && roots.is_empty() {
        return;
    }
    let state = state.clone();
    let work = move || {
        let _slot = slot;
        for (id, info) in trees {
            match remove_retrying(&info) {
                Removal::Removed => log::info!("subchats: removed the worktree of ended sub {id} at {}", info.path),
                Removal::Kept(why) | Removal::BuildLeft(why) => log::warn!("subchats: worktree of ended sub {id} at {} stays: {why}", info.path),
            }
        }
        sweep_orphans(&state, &roots, now);
        match crate::settings::paths::data_dir() {
            Ok(data) => {
                let now = chrono::DateTime::<chrono::Utc>::from(now);
                sweep_idle_trees(&state, &data, now);
                sweep_over_cap(&state, &data, now, None);
            }
            Err(e) => log::warn!("subchats: the idle tree sweep needs the data folder and could not read it: {e}"),
        }
        sweep_targets(&state, &roots, now);
        compress_idle_builds(&state, &roots, now);
    };
    #[cfg(test)]
    work();
    #[cfg(not(test))]
    {
        if let Err(e) = std::thread::Builder::new().name("subchat-worktree-sweep".into()).spawn(work) {
            log::warn!("subchats: could not start the worktree sweep: {e}");
        }
    }
}

/// Whether a chat that has not ended works inside `info`'s tree (a respawned or
/// promoted row that kept it as its folder): its folder must not be deleted
/// under it, whatever the ended row's brief says.
pub(super) fn in_use(state: &DaemonState, info: &WorktreeInfo) -> bool {
    let tree = format!("{}/", path_key(&info.path));
    state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.ended_at.is_none())
        .any(|i| format!("{}/", path_key(&i.cwd.to_string_lossy())).starts_with(&tree))
}

/// How long a finished sub's build folder must go unwritten before the start-up
/// sweep frees it.
pub(super) const TARGET_IDLE: Duration = Duration::from_secs(3 * 3600);

/// The `.claude/worktrees` folder of every repo that has a sub the registry knows.
pub(super) fn target_roots(state: &DaemonState) -> Vec<PathBuf> {
    let mut seen = std::collections::HashSet::new();
    state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.subchat_of.is_some())
        .filter_map(|i| info_of(&i.session_id))
        .map(|info| Path::new(&info.repo).join(WORKTREES_DIR))
        .filter(|root| seen.insert(path_key(&root.to_string_lossy())))
        .collect()
}

/// Whether the registry calls the sub of holder folder `name` (`sub-<id>`) finished
/// and idle: its turn is over (or its closed tree was kept), it has no background
/// task, is not queued or held, and no merge of it waits to land. A holder no row
/// names is idle only when nothing at all names it ([`rowless_holder_idle`]): a row
/// that is gone says nothing about a build still running in its folder, so the
/// build folder's own quiet time (`quiet_for`) is what protects that.
pub(super) fn holder_is_idle(state: &DaemonState, root: &Path, name: &str) -> bool {
    let closed = root.join(name).join(CLOSED_MARK).is_file();
    let all = state.registry.list();
    let rows: Vec<_> = all.iter().filter(|i| i.subchat_of.is_some() && format!("sub-{}", short_id(&i.session_id)) == name).collect();
    if rows.is_empty() {
        return rowless_holder_idle(&all, root, name);
    }
    rows.iter().all(|i| {
        let id = &i.session_id;
        !i.busy
            && !i.local_task_running
            && !super::super::held::is_held(id)
            && !super::super::pending_merges::contains(id)
            && (i.subchat_finished || (i.ended_at.is_some() && closed))
    })
}

/// Whether holder `name` under `root` is named by nothing: no row by its id or by a
/// folder inside it, no held start and no pending merge for a sub of that name. Only
/// its build folder is ever freed on this say (`build_target::sweep_idle` also wants it
/// unwritten for the idle time); the tree and its branch stay.
pub(super) fn rowless_holder_idle(rows: &[crate::types::Instance], root: &Path, name: &str) -> bool {
    let named = |id: &str| format!("sub-{}", short_id(id)) == name;
    !named_by_a_row(rows, &root.join(name), name)
        && !super::super::held::all().iter().any(|h| named(&h.sub_id))
        && !super::super::pending_merges::all().iter().any(|m| named(&m.sub_id))
}

/// The idle age after which a finished sub's merged, clean tree goes
/// (`Settings.sub_tree_idle_hours`), `None` when Joe turned the removal off.
pub(super) fn tree_idle_age(state: &DaemonState) -> Option<Duration> {
    match state.settings.snapshot().sub_tree_idle_hours {
        Some(0) => None,
        Some(hours) => Some(Duration::from_secs(hours.saturating_mul(3600))),
        None => Some(TREE_IDLE_DEFAULT),
    }
}

/// How long a finished sub's tree sits before it is removed, when Joe set no number.
pub(super) const TREE_IDLE_DEFAULT: Duration = Duration::from_secs(12 * 3600);

/// Whether `sub_id` is a finished, open worktree sub that nothing uses: its turn is over
/// for good (`idle` past its finish record, which is written before the row is marked
/// finished, so a continued sub is never mistaken for an old one), no child holds its
/// folder, no task, hold or merge is open, and no other chat works inside its tree.
/// `data_root` is the data folder the finish record lives in.
pub(super) fn tree_is_idle(state: &DaemonState, data_root: &Path, sub_id: &str, info: &WorktreeInfo, now: chrono::DateTime<chrono::Utc>, idle: Duration) -> bool {
    let Some(row) = state.registry.get(sub_id) else { return false };
    if row.subchat_of.is_none() || row.ended_at.is_some() || !row.subchat_finished || row.busy || row.local_task_running {
        return false;
    }
    if super::super::held::is_held(sub_id) || super::super::pending_merges::contains(sub_id) || super::super::is_visiting(sub_id) {
        return false;
    }
    // A child that still runs, or one a respawn is starting (`TreeUse`), has the tree as its
    // working folder.
    if state.sessions.get(sub_id).is_some() || build_guard(sub_id).in_use.load(std::sync::atomic::Ordering::SeqCst) > 0 {
        return false;
    }
    let tree = format!("{}/", path_key(&info.path));
    let shared = state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.session_id != sub_id && i.ended_at.is_none())
        .any(|i| format!("{}/", path_key(&i.cwd.to_string_lossy())).starts_with(&tree));
    if shared {
        return false;
    }
    let Some(record) = super::super::finish::read_record_in(data_root, sub_id) else { return false };
    let Some(finished) = chrono::DateTime::parse_from_rfc3339(&record.finished_at).ok() else { return false };
    chrono::Duration::from_std(idle).is_ok_and(|idle| now.signed_duration_since(finished) >= idle)
}

/// Removes the tree of every finished sub that has sat idle for `Settings.sub_tree_idle_hours`
/// (12 by default), merged into its target and clean, even while its main chat is open
/// (an ended sub's tree is `sweep_ended`'s). The branch stays and `rebuild_tree` makes the
/// tree again at the same path when the sub is continued, so the CLI's transcript, which
/// lives under that path, still resumes. The removal is `remove_tree_keep_branch`, so every
/// check of a normal removal still holds: unmerged commits, uncommitted or ignored work,
/// a detached HEAD, a submodule's commits and anything git cannot read keep the tree.
pub(super) fn sweep_idle_trees(state: &DaemonState, data_root: &Path, now: chrono::DateTime<chrono::Utc>) {
    sweep_idle_trees_in(state, data_root, now, None);
}

/// [`sweep_idle_trees`], limited to the trees of one repo when `only_repo` is set (the
/// "Clean up now" button's pass).
pub(super) fn sweep_idle_trees_in(state: &DaemonState, data_root: &Path, now: chrono::DateTime<chrono::Utc>, only_repo: Option<&str>) -> u32 {
    let Some(idle) = tree_idle_age(state) else { return 0 };
    let mut removed = 0;
    for row in state.registry.list() {
        let id = row.session_id;
        let Some(info) = info_of(&id) else { continue };
        if only_repo.is_some_and(|repo| path_key(&info.repo) != path_key(repo)) {
            continue;
        }
        if remove_idle_tree(state, data_root, &id, &info, now, idle) {
            removed += 1;
        }
    }
    removed
}

/// Removes `info`'s tree (branch kept) when `sub_id` has been [`tree_is_idle`] for `idle`.
/// `true` when the tree is gone. Shared by the age sweep and the cap sweep (`budget.rs`),
/// which differ only in how long a sub must have been idle.
pub(super) fn remove_idle_tree(state: &DaemonState, data_root: &Path, id: &str, info: &WorktreeInfo, now: chrono::DateTime<chrono::Utc>, idle: Duration) -> bool {
    if !Path::new(&info.path).join(".git").exists() || !tree_is_idle(state, data_root, id, info, now, idle) {
        return false;
    }
    // The guard a continue takes first: a continue that began is waited for, one that
    // came after the checks above makes the count differ and skips this removal.
    let seen = continued_count(id);
    let guard = build_guard(id);
    let _removing = guard.delete.lock().unwrap_or_else(|e| e.into_inner());
    if guard.continued.load(std::sync::atomic::Ordering::SeqCst) != seen || !tree_is_idle(state, data_root, id, info, now, idle) {
        return false;
    }
    match remove_tree_keep_branch(info) {
        Removal::Removed => {
            log::info!("subchats: removed the idle merged worktree of sub {id} at {} (branch {} stays)", info.path, info.branch);
            true
        }
        Removal::BuildLeft(why) => {
            log::warn!("subchats: idle worktree of sub {id} at {} is gone but its folder was left: {why}", info.path);
            false
        }
        Removal::Kept(why) => {
            log::debug!("subchats: idle worktree of sub {id} at {} stays: {why}", info.path);
            false
        }
    }
}

/// Frees the build folder of every idle finished sub (`build_target::sweep_idle`)
/// and logs what the folders hold in total and what went, plus one [`size_line`] per
/// repo, so their growth is visible without a manual scan (pc-2013).
pub(super) fn sweep_targets(state: &DaemonState, roots: &[PathBuf], now: std::time::SystemTime) {
    // With the setting on (and a platform that can compress) an idle folder is kept compressed
    // for a week instead of freed after 3 hours.
    let keep = state.settings.snapshot().sub_compress_idle_builds && build_target::compression_available();
    let delete_after = if keep { COMPRESSED_KEEP } else { TARGET_IDLE };
    let mut all = build_target::Swept::default();
    for root in roots {
        let one = build_target::sweep_idle(root, now, delete_after, &|name| holder_is_idle(state, root, name));
        log::info!("{}", size_line(root, &one));
        all.add(one);
    }
    log::info!(
        "subchats: sub build folders held {} bytes in total; freed {} bytes from {} idle finished sub(s), kept {}",
        all.total,
        all.freed,
        all.freed_subs,
        all.kept_subs
    );
    if state.settings.snapshot().sub_incremental_cleanup {
        // Build folders the pass above kept (not unwritten for `delete_after` yet) lose their
        // incremental cache once the sub is idle (`holder_is_idle`) and quiet for a short time.
        let mut cache = build_target::Swept::default();
        for root in roots {
            cache.add(build_target::sweep_incremental(root, now, INCREMENTAL_IDLE, &|name| holder_is_idle(state, root, name)));
        }
        if cache.freed > 0 {
            log::info!("subchats: freed {} bytes of incremental cache from {} idle sub(s), kept {}", cache.freed, cache.freed_subs, cache.kept_subs);
        }
    }
}

/// One repo's worktrees size line: how many `sub-*` folders `root` holds, what their checkouts
/// weigh and what their build folders weighed before `build` freed some. The build bytes are the
/// walk `sweep_idle` just made; the checkouts are a metadata-only walk of each `sub-*/tree`
/// (links not followed, so the `node_modules` junctions add nothing), once per sweep on the
/// sweep thread, never on the 60 second tick.
pub(super) fn size_line(root: &Path, build: &build_target::Swept) -> String {
    let gb = |bytes: u64| format!("{:.1} GB", bytes as f64 / 1e9);
    let holders: Vec<PathBuf> = std::fs::read_dir(root)
        .map(|dir| {
            dir.flatten()
                .filter(|e| e.file_name().to_string_lossy().starts_with("sub-") && e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default();
    let checkouts: u64 = holders.iter().map(|h| build_target::dir_size(&h.join(TREE_DIR))).sum();
    format!(
        "subchats: worktrees size of {}: {} sub folder(s), checkouts {} ({checkouts} bytes), build folders {} ({} bytes) before this pass freed {}",
        root.display(),
        holders.len(),
        gb(checkouts),
        gb(build.total),
        build.total,
        gb(build.freed)
    )
}

/// With `Settings.sub_compress_idle_builds` on (Windows), compresses ONE idle finished sub's build
/// folder per repo, at idle CPU priority, once it sat unwritten for `COMPRESS_IDLE`. Runs after
/// `sweep_targets` (so the incremental cache is gone first) and only on the hourly sweep thread:
/// a pass takes minutes, which "Clean up now" must not wait for, and it would hold the sweep slot.
pub(super) fn compress_idle_builds(state: &DaemonState, roots: &[PathBuf], now: std::time::SystemTime) {
    if !(state.settings.snapshot().sub_compress_idle_builds && build_target::compression_available()) {
        return;
    }
    let mut squeezed = build_target::Compacted::default();
    for root in roots {
        let one = build_target::compress_cold(root, now, COMPRESS_IDLE, &|name| holder_is_idle(state, root, name), &build_target::compact_files);
        squeezed.subs += one.subs;
        squeezed.files += one.files;
        squeezed.bytes += one.bytes;
        squeezed.busy += one.busy;
    }
    if squeezed.subs > 0 || squeezed.busy > 0 {
        log::info!("subchats: compressed the build folder of {} idle sub(s): {} file(s), {} bytes; {} kept for a running build", squeezed.subs, squeezed.files, squeezed.bytes, squeezed.busy);
    }
}

/// How long an idle sub's build folder is kept compressed (`Settings.sub_compress_idle_builds`)
/// before the build sweep deletes it like any other idle folder.
pub(super) const COMPRESSED_KEEP: Duration = Duration::from_secs(7 * 24 * 3600);

/// How long an idle sub's build folder must go unwritten before it is compressed: the same 3
/// hours after which it would be deleted without the setting.
pub(super) const COMPRESS_IDLE: Duration = TARGET_IDLE;

/// How long an idle sub's build folder must go unwritten before its incremental cache is
/// deleted. Short on purpose: the cargo build lock is what protects a running build.
pub(super) const INCREMENTAL_IDLE: Duration = Duration::from_secs(10 * 60);
