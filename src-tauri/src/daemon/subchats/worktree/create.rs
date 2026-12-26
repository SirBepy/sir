use super::*;

// ---- creating the tree --------------------------------------------------------------

/// What setting a tree up involves, decided from the files that exist so the
/// sub's first message can say it before the work runs.
#[derive(Clone, Debug, PartialEq)]
pub enum Setup {
    /// The repo's own `scripts/bootstrap-worktree.ps1`, run in the new tree.
    Script,
    /// A link from the new tree's `node_modules` to the main checkout's.
    Junction { link: PathBuf, target: PathBuf },
    Nothing,
}

pub struct Prepared {
    pub info: WorktreeInfo,
    pub setup: Setup,
}

/// Said in the spawn result and the first message when the project cannot have a
/// worktree, so a sub is never started in one that does not exist.
pub enum Prepare {
    Ready(Prepared),
    /// The folder cannot have a worktree (not a repo, a detached `HEAD`, no
    /// commit). The sub runs on the main checkout and takes the writer slot.
    Unusable(String),
}

/// The project subfolder of `info.cwd` inside the worktree, `""` at its top.
pub(super) fn prefix_of(info: &WorktreeInfo) -> String {
    let (cwd, root) = (path_key(&info.cwd), path_key(&info.path));
    cwd.strip_prefix(&root).map(|r| r.trim_matches('/').to_string()).unwrap_or_default()
}

pub(super) fn plan_setup(top: &Path, wt: &Path, prefix: &str) -> Setup {
    if wt.join("scripts").join("bootstrap-worktree.ps1").is_file() {
        return Setup::Script;
    }
    let mut rels = vec![prefix.trim_matches('/').to_string()];
    if !prefix.is_empty() {
        rels.push(String::new());
    }
    for rel in rels {
        let (src, link) = (top.join(&rel).join("node_modules"), wt.join(&rel).join("node_modules"));
        if src.is_dir() && !link.exists() {
            return Setup::Junction { link, target: src };
        }
    }
    Setup::Nothing
}

pub(super) fn ensure_excluded(repo: &Path) {
    let o = run(repo, &["rev-parse", "--git-path", "info/exclude"]);
    if !o.ok {
        return;
    }
    let file = repo.join(o.out.trim());
    let line = format!("{WORKTREES_DIR}/");
    let existing = std::fs::read_to_string(&file).unwrap_or_default();
    if existing.lines().any(|l| l.trim() == line) {
        return;
    }
    let mut text = existing;
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(&line);
    text.push('\n');
    if let Some(dir) = file.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Err(e) = std::fs::write(&file, text) {
        log::warn!("subchats: could not exclude {line} from {}: {e}", repo.display());
    }
}

/// The part of a session id a sub's holder folder (`sub-<id>`) and branch are named by.
pub(super) fn short_id(sid: &str) -> String {
    sid.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect()
}

/// Adds the worktree for the sub whose id is `sid`, on a new branch off the
/// current `HEAD` of the repo `cwd` is in. `Err` is a failure to create it that
/// the main chat should hear at once (the folder exists, git refused);
/// [`Prepare::Unusable`] is a project that cannot have one.
pub fn prepare(cwd: &Path, sid: &str) -> Result<Prepare, String> {
    prepare_from(cwd, sid, None)
}

/// [`prepare`] for a sub visiting from another machine (`remote::host`): the
/// branch starts at `base`, the commit the home's target pointed at, instead of
/// this clone's `HEAD`, and `target` is only the home's branch name, kept so the
/// sub's first message and facts say where its commits go. This clone never
/// merges into it, so it need not exist here and the clone's own checkout may be
/// on any branch or detached. `Err` when `base` is not a commit of this clone.
pub fn prepare_at(cwd: &Path, sid: &str, base: &str, target: &str) -> Result<Prepare, String> {
    prepare_from(cwd, sid, Some((base, target)))
}

pub(super) fn prepare_from(cwd: &Path, sid: &str, at: Option<(&str, &str)>) -> Result<Prepare, String> {
    match locate(cwd, at)? {
        Found::Unusable(why) => Ok(Prepare::Unusable(why)),
        Found::Usable(at) => make(at, sid).map(Prepare::Ready),
    }
}

/// What a tree would be made from, read from git without touching the disk.
pub(super) struct Located {
    top: PathBuf,
    prefix: String,
    target: String,
    start: String,
}

pub(super) enum Found {
    Usable(Located),
    /// The words for [`Prepare::Unusable`].
    Unusable(String),
}

/// The read-only half of [`prepare_from`]: the repo, the branch the sub's commits
/// merge into and the commit its branch starts at. Nothing is made, so a spawn that
/// only wants to know whether a worktree is possible (`plan_deferred`) leaves no folder.
pub(super) fn locate(cwd: &Path, at: Option<(&str, &str)>) -> Result<Found, String> {
    let top = run(cwd, &["rev-parse", "--show-toplevel"]);
    if !top.ok || top.out.trim().is_empty() {
        return Ok(Found::Unusable("this folder is not a git repository".into()));
    }
    let top = PathBuf::from(top.out.trim());
    let prefix = run(cwd, &["rev-parse", "--show-prefix"]).out.trim().trim_matches('/').to_string();
    let (target, start) = match at {
        Some((base, target)) => {
            // A full hex id only: anything else could be read as an option or as a
            // ref this clone moves, and the base comes from another machine.
            let commit = super::super::remote::git_sync::is_commit_id(base).then(|| super::super::remote::git_sync::resolve_commit(&top, base)).flatten();
            let Some(commit) = commit else {
                return Err(format!("the base commit {} is not in this clone, so a worktree cannot start from it", short(base, 12)));
            };
            (target.to_string(), commit)
        }
        None => {
            let Some(target) = current_branch(&top) else {
                return Ok(Found::Unusable("the main checkout is on a detached HEAD, so there is no branch to merge back into".into()));
            };
            let head = run(&top, &["rev-parse", "HEAD"]);
            if !head.ok {
                return Ok(Found::Unusable("the repository has no commit yet".into()));
            }
            (target, head.out.trim().to_string())
        }
    };
    Ok(Found::Usable(Located { top, prefix, target, start }))
}

/// The writing half of [`prepare_from`]: adds the worktree and its build folder.
pub(super) fn make(found: Located, sid: &str) -> Result<Prepared, String> {
    let Located { top, prefix, target, start } = found;
    let id = short_id(sid);
    let holder = top.join(".claude").join("worktrees").join(format!("sub-{id}"));
    let path = holder.join(TREE_DIR);
    let branch = format!("sub/{id}");
    if holder.exists() {
        return Err(format!("{} already exists, so a worktree cannot be made there", holder.display()));
    }
    if branch_exists(&top, &branch) {
        return Err(format!("branch {branch} already exists"));
    }
    ensure_excluded(&top);
    let added = run(&top, &["worktree", "add", "-q", "-b", &branch, &path.to_string_lossy(), &start]);
    if !added.ok {
        let _ = std::fs::remove_dir_all(&holder);
        return Err(format!("git could not create the worktree: {}", short(&added.err, 300)));
    }
    // Without it a sub's builds land in the shared target dir, out of reach of the
    // removal. Best effort: a tree that builds into the shared dir still works.
    match write_build_config(&holder) {
        Ok(()) => seed_build_folder(&holder),
        Err(e) => log::warn!("subchats: could not give {} its own build folder: {e}", holder.display()),
    }
    let setup = plan_setup(&top, &path, &prefix);
    Ok(Prepared { info: info_for(&top, &prefix, &path, branch, target, start), setup })
}

fn info_for(top: &Path, prefix: &str, path: &Path, branch: String, target: String, base: String) -> WorktreeInfo {
    let cwd_in = if prefix.is_empty() { path.to_path_buf() } else { path.join(prefix) };
    WorktreeInfo {
        cwd: cwd_in.to_string_lossy().into_owned(),
        path: path.to_string_lossy().into_owned(),
        branch,
        target,
        repo: top.to_string_lossy().into_owned(),
        base: Some(base),
        tip: None,
    }
}

/// The tree [`make`] would make for `sid`, when an earlier launch already made it and the
/// process ended before the brief recorded it (`make_tree_at_launch`): taken over instead of
/// refused, or the sub could never start and no sweep (they skip a held sub) would clear it.
fn adopt_made(found: &Located, sid: &str) -> Option<Prepared> {
    let Located { top, prefix, target, start } = found;
    let id = short_id(sid);
    let path = top.join(".claude").join("worktrees").join(format!("sub-{id}")).join(TREE_DIR);
    let branch = format!("sub/{id}");
    if !path.join(".git").exists() || !branch_exists(top, &branch) {
        return None;
    }
    let base = run(top, &["merge-base", &branch_ref(&branch), &branch_ref(target)]);
    let base = if base.ok && !base.out.trim().is_empty() { base.out.trim().to_string() } else { start.clone() };
    let setup = plan_setup(top, &path, prefix);
    Some(Prepared { info: info_for(top, prefix, &path, branch, target.clone(), base), setup })
}

/// The cargo config beside the tree. Cargo reads `.cargo/config.toml` in the
/// working folder and every folder above it, the nearest one first, so a build
/// run anywhere in the tree finds this one before `~/.cargo/config.toml` (which
/// on this machine points every project at one shared target dir). A project's
/// own `.cargo/config.toml` inside the tree is nearer still and keeps its say.
/// Never inside the tree itself, where `git add -A` would commit it.
pub(super) fn write_build_config(holder: &Path) -> Result<(), String> {
    let dir = holder.join(".cargo");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    // A TOML basic string: backslashes and quotes escaped, forward slashes as cargo prints them.
    let target = holder.join("target").to_string_lossy().replace('\\', "/").replace('"', "\\\"");
    let text = format!(
        "# Written by Claude Conductor for one sub's worktree, and deleted with it.\n# The sub's Rust builds go to this folder instead of a shared target dir.\n[build]\ntarget-dir = \"{target}\"\n"
    );
    std::fs::write(dir.join("config.toml"), text).map_err(|e| e.to_string())
}

/// Starts the sub's build folder from the repo's shared base of compiled
/// third-party dependencies (`build_base`), so its first build compiles only the
/// project's own crates. Best effort: without a base, or when seeding fails, the
/// folder stays empty and the sub compiles everything itself, as before.
pub(super) fn seed_build_folder(holder: &Path) {
    let Some(root) = holder.parent() else { return };
    match build_base::seed(root, &holder.join("target")) {
        Ok(Some(c)) => log::info!(
            "subchats: seeded the build folder of {} from the shared base: {} compiled files shared ({} bytes), {} small files copied ({} bytes)",
            holder.display(),
            c.linked,
            c.linked_bytes,
            c.copied,
            c.copied_bytes
        ),
        Ok(None) => {}
        Err(e) => log::warn!("subchats: could not seed the build folder of {}, it builds on its own: {e}", holder.display()),
    }
}

/// Makes `info`'s tree again at its own path, from its branch, when it is gone: the
/// idle sweep (`sweep_idle_trees`) removes a merged, clean tree and keeps the branch, and
/// the CLI keeps the sub's transcript under its cwd, so a continued sub must find its tree
/// at the same path. A branch that no longer exists restarts at the target, which holds
/// everything the branch did (only a merged branch is ever removed). Writes the build
/// config and seeds the build folder as a first spawn does; the bootstrap script is the
/// caller's (`ensure_setup`, minutes long, so never under the repo lock this needs).
/// `Ok(true)` when it made the tree, `Ok(false)` when one was there. Call with the repo
/// lock held.
pub(super) fn rebuild_tree(info: &WorktreeInfo) -> Result<bool, String> {
    let (repo, wt) = (Path::new(&info.repo), Path::new(&info.path));
    if wt.join(".git").exists() {
        return Ok(false);
    }
    let Some(holder) = holder_of(info) else {
        return Err(format!("its worktree folder {} is gone and was made by an older build, so it cannot be rebuilt", info.path));
    };
    // A registration for a folder that is gone would make `worktree add` refuse the path.
    let _ = run(repo, &["worktree", "prune"]);
    if let Err(e) = std::fs::create_dir_all(&holder) {
        return Err(format!("could not make {}: {e}", holder.display()));
    }
    if let Err(e) = write_build_config(&holder) {
        log::warn!("subchats: could not give {} its own build folder: {e}", holder.display());
    }
    let path = wt.to_string_lossy();
    let added = if branch_exists(repo, &info.branch) {
        run(repo, &["-c", "core.longpaths=true", "worktree", "add", "-q", &path, &info.branch])
    } else {
        run(repo, &["-c", "core.longpaths=true", "worktree", "add", "-q", "-b", &info.branch, &path, &branch_ref(&info.target)])
    };
    if !added.ok {
        return Err(format!("git could not rebuild the worktree at {}: {}", info.path, short(&added.err, 300)));
    }
    seed_build_folder(&holder);
    Ok(true)
}

/// The `sub-<id>/` folder holding `info`'s tree, its build config and its
/// build output, or `None` for a tree made before trees had one (directly at
/// `sub-<id>`), which has nothing beside it to remove.
pub(super) fn holder_of(info: &WorktreeInfo) -> Option<PathBuf> {
    let tree = Path::new(&info.path);
    if tree.file_name()?.to_str()? != TREE_DIR {
        return None;
    }
    let holder = tree.parent()?;
    let named = holder.file_name()?.to_str()?.starts_with("sub-");
    let under = path_key(&holder.parent()?.to_string_lossy()) == path_key(&format!("{}/{WORKTREES_DIR}", info.repo));
    (named && under).then(|| holder.to_path_buf())
}

/// Notes about a fresh spawn, read once by the spawn result.
pub(super) static NOTES: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);

pub(super) fn put_note(sub_id: &str, note: String) {
    NOTES.lock().unwrap_or_else(|p| p.into_inner()).get_or_insert_with(HashMap::new).insert(sub_id.to_string(), note);
}

/// What `spawn_chat` tells the main chat about the worktree decision for this
/// sub, once.
pub fn take_note(sub_id: &str) -> Option<String> {
    NOTES.lock().unwrap_or_else(|p| p.into_inner()).as_mut()?.remove(sub_id)
}

/// The spawn's decision. `Ok(None)` runs the sub on the main checkout.
pub fn plan_spawn(brief: &SubchatBrief, cwd: &Path, sid: &str) -> Result<Option<Prepared>, String> {
    if !wants(brief) {
        return Ok(None);
    }
    match prepare(cwd, sid)? {
        Prepare::Ready(p) => {
            put_note(
                sid,
                format!(
                    "Running in its own worktree on branch {}; its commits are merged into {} when it finishes, so writers do not queue.",
                    p.info.branch, p.info.target
                ),
            );
            Ok(Some(p))
        }
        Prepare::Unusable(why) => {
            log::info!("subchats: no worktree for {sid}: {why}");
            put_note(sid, format!("No worktree was made ({why}), so this writer runs on the main checkout and takes the writer slot like any other."));
            Ok(None)
        }
    }
}

/// [`plan_spawn`] for a sub that waits (`after`) before it starts: decides whether it gets a
/// worktree but makes none, so a queue of waiting subs holds no folder, no branch and no
/// build copy. `Ok(true)` is a sub whose tree the launch makes ([`make_tree_at_launch`]);
/// `Ok(false)` runs it on the main checkout, as [`plan_spawn`] would.
pub fn plan_deferred(brief: &SubchatBrief, cwd: &Path, sid: &str) -> Result<bool, String> {
    if !wants(brief) {
        return Ok(false);
    }
    match locate(cwd, None)? {
        Found::Usable(l) => {
            put_note(
                sid,
                format!(
                    "Its own worktree on branch sub/{} is made when it starts, so waiting holds no disk; its commits are merged into {} when it finishes, so writers do not queue.",
                    short_id(sid),
                    l.target
                ),
            );
            Ok(true)
        }
        Found::Unusable(why) => {
            log::info!("subchats: no worktree for {sid}: {why}");
            put_note(sid, format!("No worktree was made ({why}), so this writer runs on the main checkout and takes the writer slot like any other."));
            Ok(false)
        }
    }
}

/// What a launch needs from a tree made at launch: the folder the child starts in and the
/// words about the tree that go on its first message.
#[derive(Debug)]
pub struct LaunchTree {
    pub cwd: PathBuf,
    pub note: String,
    /// The tree itself, so a launch that finds its sub ended removes exactly this one even
    /// when the brief could not record it.
    pub info: WorktreeInfo,
}

/// The launch of a sub planned with [`plan_deferred`]: makes its tree from the repo's
/// `HEAD` now (so it starts from whatever the subs it waited for merged), records it in
/// the brief and returns where the child runs. A tree already made by an earlier launch
/// that failed is reused. `None` for a sub with no deferred tree. `cwd` is the folder the
/// sub was spawned in. `Err` is the reason there is no tree; the launch stops and the
/// sub stays held. Blocking: git and the build folder's seeding run here.
pub fn make_tree_at_launch(sub_id: &str, cwd: &Path) -> Result<Option<LaunchTree>, String> {
    let Some(brief) = crate::sessions::chat_config::get(sub_id).and_then(|c| c.subchat) else { return Ok(None) };
    if !brief.tree_at_launch {
        return Ok(None);
    }
    if let Some(info) = brief.worktree_at {
        let (top, wt) = (PathBuf::from(&info.repo), PathBuf::from(&info.path));
        let prefix = prefix_of(&info);
        // Something outside the sub (a prune, a manual delete, a clean up) took the tree while
        // it waited again: made again at its own path from its branch, as a continue does.
        if !wt.join(".git").exists() {
            let lock = repo_lock(&top);
            let _held = lock.lock().unwrap_or_else(|p| p.into_inner());
            rebuild_tree(&info)?;
        }
        // A launch that failed before the setup ran (a pause, a script error) has not linked
        // `node_modules` yet, so what the setup will do is still the plan; after it, what it did.
        let done = marker_path(&wt).is_some_and(|m| m.exists());
        let setup = if done { described_setup(&top, &wt, &prefix) } else { plan_setup(&top, &wt, &prefix) };
        return Ok(Some(LaunchTree { cwd: PathBuf::from(&info.cwd), note: first_message_note(&Prepared { info: info.clone(), setup }), info }));
    }
    let found = match locate(cwd, None)? {
        Found::Usable(l) => l,
        Found::Unusable(why) => {
            // Not the main checkout: a writer there would hold no slot and edit what Joe and
            // the other chats are editing.
            return Err(format!("a worktree can no longer be made for it ({why}), so it was not started on the main checkout"));
        }
    };
    // One tree at a time per repo: the launches of a whole queue arrive together.
    let lock = repo_lock(&found.top);
    let made = {
        let _held = lock.lock().unwrap_or_else(|p| p.into_inner());
        match adopt_made(&found, sub_id) {
            Some(p) => p,
            None => make(found, sub_id)?,
        }
    };
    // Written before anything else can end the sub, so its end finds the tree to remove.
    let Some(mut fresh) = crate::sessions::chat_config::get(sub_id).and_then(|c| c.subchat) else {
        // Dropped while its tree was made: nothing may be written back for it, and nothing stays on disk.
        discard(&made.info);
        return Err("it was removed while its worktree was made".to_string());
    };
    fresh.worktree_at = Some(made.info.clone());
    crate::sessions::chat_config::set_subchat(sub_id, Some(fresh));
    Ok(Some(LaunchTree { cwd: PathBuf::from(&made.info.cwd), note: first_message_note(&made), info: made.info }))
}

/// [`plan_setup`] for a tree that was set up already: the bootstrap script, or the
/// `node_modules` link a first launch made (which `plan_setup` no longer proposes).
fn described_setup(top: &Path, wt: &Path, prefix: &str) -> Setup {
    if wt.join("scripts").join("bootstrap-worktree.ps1").is_file() {
        return Setup::Script;
    }
    let mut rels = vec![prefix.trim_matches('/').to_string()];
    if !prefix.is_empty() {
        rels.push(String::new());
    }
    for rel in rels {
        let (src, link) = (top.join(&rel).join("node_modules"), wt.join(&rel).join("node_modules"));
        if src.is_dir() && link.exists() {
            return Setup::Junction { link, target: src };
        }
    }
    Setup::Nothing
}

/// [`plan_spawn`] for a sub that carries on `old_id`'s work. Whatever the old
/// sub left uncommitted is committed as a WIP commit in its tree, and the new
/// sub's branch starts from that commit, so the work lives in git and a crash
/// between the two steps loses nothing. An old sub with nothing unmerged (or no
/// tree) is the ordinary spawn from `HEAD`. The old tree is not touched beyond
/// the commit: [`hand_over`] retires it once the new sub is registered.
pub fn plan_continue(brief: &SubchatBrief, cwd: &Path, sid: &str, old_id: &str) -> Result<Option<Prepared>, String> {
    let Some(old) = info_of(old_id).filter(|o| Path::new(&o.path).is_dir()) else { return plan_spawn(brief, cwd, sid) };
    let wt = Path::new(&old.path);
    let dirty = !run(wt, &["status", "--porcelain"]).out.trim().is_empty();
    if !dirty && unmerged_count(&old) == Some(0) {
        return plan_spawn(brief, cwd, sid);
    }
    if dirty {
        let add = run(wt, &["add", "-A"]);
        let done = add.ok && run(wt, &["-c", "commit.gpgsign=false", "commit", "--no-verify", "-q", "-m", WIP_MESSAGE]).ok;
        if !done {
            return Err(format!("the work in progress of the sub being continued could not be committed in {}, so nothing was changed", old.path));
        }
    }
    let head = run(wt, &["rev-parse", "HEAD"]);
    if !head.ok {
        return Err("the sub being continued has no commit to start from".to_string());
    }
    match prepare_at(cwd, sid, head.out.trim(), &old.target)? {
        Prepare::Ready(p) => {
            put_note(
                sid,
                format!(
                    "Running in its own worktree on branch {}, started from the work of the sub it continues (branch {}, its unfinished edits committed as a WIP commit); its commits are merged into {} when it finishes.",
                    p.info.branch, old.branch, p.info.target
                ),
            );
            Ok(Some(p))
        }
        Prepare::Unusable(why) => {
            put_note(sid, format!("No worktree was made ({why}), so this writer runs on the main checkout and takes the writer slot like any other."));
            Ok(None)
        }
    }
}

/// The commit message of the work in progress [`plan_continue`] saves.
pub(super) const WIP_MESSAGE: &str = "WIP: handed to a fresh sub";

/// Retires the sub that `successor` carries on, after the successor is
/// registered: the old row is ended, and its tree and branch go because every
/// commit of the branch is on the successor's branch (checked, the same way a
/// merged tree is: the old branch must be an ancestor of the successor's, and
/// nothing may be uncommitted). A tree that fails a check
/// stays on disk, with no data lost either way.
pub async fn hand_over(state: &Arc<DaemonState>, old_id: &str, successor: &WorktreeInfo) {
    let Some(old) = info_of(old_id) else {
        super::super::resume::end_sub(state, old_id);
        return;
    };
    // `end_sub` would remove the tree against the target and keep it for its commits;
    // the tree is removed below against the successor, so it is detached from the row first.
    if let Some(mut cfg) = crate::sessions::chat_config::get(old_id) {
        if let Some(b) = cfg.subchat.as_mut() {
            b.worktree_at = None;
        }
        crate::sessions::chat_config::set_subchat(old_id, cfg.subchat);
    }
    // The child is stopped before the removal's checks, so nothing writes into the tree.
    super::super::resume::end_sub_stopped(state, old_id);
    let (old2, onto) = (old.clone(), branch_ref(&successor.branch));
    let removed = tokio::task::spawn_blocking(move || removal::remove_retrying_onto(&old2, &onto)).await;
    match removed {
        Ok(Removal::Removed) => {}
        Ok(Removal::Kept(why) | Removal::BuildLeft(why)) => {
            log::warn!("subchats: the tree of {old_id} at {} stays after its work was handed over: {why}", old.path)
        }
        Err(e) => log::warn!("subchats: removing the handed-over tree of {old_id} failed: {e}"),
    }
}

/// What the sub is told about its tree, appended to its first message.
pub fn first_message_note(p: &Prepared) -> String {
    let setup = match &p.setup {
        Setup::Script => "The app runs this repo's scripts/bootstrap-worktree.ps1 in your tree before you start, so its dependencies are installed.".to_string(),
        Setup::Junction { .. } => "Your node_modules is a link to the main checkout's node_modules: scripts and tests work, but do not install or remove packages from here. Nothing else was set up: a Python virtual environment, a built folder or any other tool the job needs is not in your tree, so set it up yourself or report it as blocked.".to_string(),
        Setup::Nothing => "Nothing was set up in your tree beyond the checkout: no dependencies, no node_modules, no virtual environment. Install what the job needs yourself, or report it as blocked.".to_string(),
    };
    let build = match holder_of(&p.info) {
        Some(holder) => format!(
            " Rust builds in your tree go to {} (a .cargo/config.toml beside your tree sets it), which is deleted with the tree: do not set CARGO_TARGET_DIR or pass --target-dir. Verify Rust work with one compile: cargo test --lib -- <module filters> plus cargo check --lib, and cargo build only when a binary or the embedded frontend matters, since each of cargo build, test and check is its own full compile of the crate.",
            holder.join("target").display()
        ),
        None => String::new(),
    };
    format!(
        "\n\nYour working folder: you are in your own git worktree, not the main checkout, at {} on branch {} (started from {}). Commit your work on this branch. When you finish, the app brings your branch up to date with {} and merges your commits into it by itself, so do not merge, push or switch branches yourself; if that hits a conflict you will be asked to resolve it. Uncommitted edits in the main checkout and files git ignores (a .env file, local settings) are not in your tree. {setup}{build} A dev server port or a database is still shared with the main checkout and the other subs, so do not assume it is yours.",
        p.info.path, p.info.branch, p.info.target, p.info.target
    )
}

/// Registers a worktree sub's row as a held sub (no child yet) and starts it in
/// the background: the setup script can take minutes, and the main chat's
/// `spawn_chat` call must not wait on it. The launch, not this call, sets the
/// tree up (see [`before_launch`]).
pub async fn register_and_start(
    state: &Arc<DaemonState>,
    caller_session_id: &str,
    name: Option<&str>,
    inherited: &crate::sessions::chat_config::ChatConfig,
    mut spec: super::super::held::LaunchSpec,
    plan: &mut super::super::spawn::SubPlan,
    sid: String,
) -> Result<String, String> {
    let default_account_id = state.settings.snapshot().default_account_id;
    let account = crate::accounts::resolve_account(spec.account_id.as_deref(), default_account_id.as_deref()).map_err(|e| e.to_string())?;
    spec.account_id = Some(account.id);
    let sid = register_row(state, caller_session_id, name, inherited, spec, plan, sid)?;
    start_in_background(state, &sid);
    Ok(sid)
}

/// [`register_and_start`] up to the row, so a test needs no accounts file.
pub(crate) fn register_row(
    state: &Arc<DaemonState>,
    caller_session_id: &str,
    name: Option<&str>,
    inherited: &crate::sessions::chat_config::ChatConfig,
    spec: super::super::held::LaunchSpec,
    plan: &mut super::super::spawn::SubPlan,
    sid: String,
) -> Result<String, String> {
    // `register_held_row` records a carried-on sub's link (`spawn::mark_as_sub`) before any launch.
    super::super::held::register_held_row(state, caller_session_id, name, inherited, spec, plan, sid, SETUP_TEXT.to_string(), None)
}

pub(in crate::daemon::subchats) fn start_in_background(state: &Arc<DaemonState>, sub_id: &str) {
    let Ok(handle) = tokio::runtime::Handle::try_current() else { return };
    let (state, sub_id) = (state.clone(), sub_id.to_string());
    handle.spawn(async move { super::super::writers::run_start(&state, super::super::writers::Start::Launch { sub_id }).await });
}

/// Throws away a worktree made for a spawn that then failed, so a refused spawn
/// leaves no folder or branch behind.
pub fn discard(info: &WorktreeInfo) {
    if let Removal::Kept(why) | Removal::BuildLeft(why) = remove_if_safe(info) {
        log::warn!("subchats: could not discard the worktree {}: {why}", info.path);
    }
}
