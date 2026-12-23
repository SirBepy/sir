//! Every sub that edits files gets its own git worktree and branch, so writers
//! run side by side and the main checkout stays free for the merges (spec
//! section 7, Joe 2026-11-12). A read-only sub and a gate sub stay on the main
//! checkout, and so does a writer in a folder that cannot have a worktree.
//!
//! Life of a worktree sub:
//! 1. Spawn: [`plan_spawn`] makes `<repo>/.claude/worktrees/sub-<id>/` and adds the
//!    worktree as its `tree/`, on a new branch off the main checkout's `HEAD`.
//!    Beside the tree, `.cargo/config.toml` points cargo at `sub-<id>/target`: a
//!    shared target dir keeps one copy of the project's own crates per tree path
//!    that nothing ever frees (about 3GB each, 112GB on 2026-11-12). The sub's
//!    `cwd` is the tree (plus the project's own subfolder in a monorepo) and the
//!    [`WorktreeInfo`] is stored in its brief, so a restart finds the same tree.
//!    A sub that waits (`after`) is the exception: [`plan_deferred`] only checks that a
//!    tree is possible and sets `tree_at_launch` in its brief. Its row stays in the
//!    project's own folder and nothing is made on disk until the launch
//!    ([`make_tree_at_launch`], called from `held::launch_steps` through [`make_tree`]),
//!    which makes the tree from the repo's `HEAD` of that moment, records it in the brief,
//!    moves the row's cwd into it and puts the tree's note on the first message. A queue of
//!    thirty holds none, and one that never starts leaves nothing. A sub that carries on
//!    another (`continue_from`) keeps the spawn-time tree.
//! 2. Launch: [`before_launch`] runs the repo's `scripts/bootstrap-worktree.ps1`
//!    when there is one, else links the main checkout's `node_modules`. It runs
//!    from the held-sub launch, off the main chat's turn, and a failure draws a
//!    `blocker` card instead of starting a sub in a broken tree.
//! 3. Continue: a finished sub keeps its worktree, because the CLI keeps a
//!    chat's transcript under its cwd. [`before_continue`] brings its branch up to
//!    date with the target by code before the message is sent.
//! 4. Finish: [`defer`] merges the sub's commits into the branch the main
//!    checkout has checked out (rebase inside the worktree, then fast-forward
//!    the target), before the finish card is drawn so the card says what landed.
//!    A refusal draws a `blocker` card naming the cause and loses nothing.
//! 5. End: [`on_ended`] removes the worktree, its branch and its build folder when
//!    the commits are merged and nothing is uncommitted, and keeps it (with a
//!    card) otherwise. Git-ignored files that a tool refills (`.for_bepy`,
//!    `test-results`, `.dart_tool`, `transcribe-libs`, `*.log`, build output) never
//!    keep a tree; a tracked edit, a file git does not ignore or any other ignored
//!    file does. [`restore`] retries that at boot for subs that ended while the
//!    daemon was down or whose removal failed, and the hourly [`sweep_ended`] does
//!    again. A finished sub's merged, clean tree that sat idle for `Settings.sub_tree_idle_hours`
//!    (12) is removed too, branch kept, while its row is still open (`sweep_idle_trees`); the
//!    next continue or respawn makes it again at the same path (`rebuild_tree`). A project
//!    that keeps more live trees than `ProjectConfig.sub_tree_cap` (4) loses its oldest idle
//!    ones the same way, and the project settings' "Clean up now" runs that pass on demand
//!    and reports the bytes freed (`budget.rs`: [`clean_up_now`], `sweep_over_cap`, `measure`).
//! 6. Left on disk: the same sweep also walks `<repo>/.claude/worktrees` itself
//!    ([`sweep_orphans`], `worktree/orphans.rs`). A `sub-<id>` folder with a `closed`
//!    mark older than the idle time that no registry row names is removed, junctions
//!    unlinked first, when its tree equals its own branch `sub/<id>` (judged by a
//!    throwaway index, so a broken `.git` link does not matter) and holds no file git
//!    does not ignore. The branch stays.
//!
//! The main checkout belongs to Joe and to other chats. The merge never stashes,
//! resets or checks out there: it asks git for `merge --ff-only`, after naming
//! any overlap between the files it would change and the files already dirty, so
//! someone else's uncommitted bytes are never touched.

use super::brief::{SubchatBrief, WorktreeInfo};
use super::card_log;
use super::git::{self, path_key};
use super::{build_base, build_target, worktree_safety};
use crate::daemon::state::DaemonState;
use crate::settings::identity::project_key;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

mod create;
mod setup;
mod update;
mod land;
mod sweep;
mod orphans;
mod budget;
mod launch;
mod leave;
pub use budget::{clean_up_now, CleanupReport};
pub(super) use budget::*;
pub use create::*;
pub use setup::*;
pub(crate) use update::*;
pub use land::*;
pub(super) use sweep::*;
pub(super) use orphans::*;
pub use launch::*;
pub use leave::*;

/// What a worktree sub's row says while its tree is being set up.
pub const SETUP_TEXT: &str = "setting up its worktree";

/// The longest a repo's bootstrap script may run.
const SETUP_LIMIT: Duration = Duration::from_secs(15 * 60);

/// Folder under the repo that holds the sub worktrees. Excluded locally so the
/// main checkout's `git status` and a careless `git add -A` never see it.
const WORKTREES_DIR: &str = ".claude/worktrees";

/// The worktree's folder inside its holder `sub-<id>/`.
const TREE_DIR: &str = "tree";

/// File in the holder that says the sub was closed and its tree may go.
const CLOSED_MARK: &str = "closed";

/// Whether a spawn with this brief gets its own worktree: every writer except a
/// gate, which pushes from the main checkout. The brief's old `worktree` flag
/// and the project's old "Subs changing files" value are no longer read.
pub fn wants(brief: &SubchatBrief) -> bool {
    brief.writes && !brief.gate
}

/// The worktree `sub_id` runs in, from its stored brief.
pub fn info_of(sub_id: &str) -> Option<WorktreeInfo> {
    crate::sessions::chat_config::get(sub_id)?.subchat?.worktree_at
}

// ---- git ------------------------------------------------------------------------

pub(super) struct Out {
    pub(super) ok: bool,
    pub(super) out: String,
    pub(super) err: String,
}

impl Out {
    pub(super) fn lines(&self) -> Vec<String> {
        self.out.lines().map(str::trim).filter(|l| !l.is_empty()).map(str::to_string).collect()
    }
}

/// Runs git in `cwd` with the console hidden and no prompt or editor. Stdout
/// keeps leading blanks (a porcelain line starts with one).
pub(super) fn run(cwd: &Path, args: &[&str]) -> Out {
    let mut cmd = std::process::Command::new("git");
    cmd.arg("-C").arg(cwd).args(args).env("GIT_TERMINAL_PROMPT", "0").env("GIT_EDITOR", "true");
    crate::util::process::hide_console(&mut cmd);
    match cmd.output() {
        Ok(o) => Out {
            ok: o.status.success(),
            out: String::from_utf8_lossy(&o.stdout).trim_end_matches(['\n', '\r']).to_string(),
            err: String::from_utf8_lossy(&o.stderr).trim().to_string(),
        },
        Err(e) => Out { ok: false, out: String::new(), err: format!("could not run git: {e}") },
    }
}

pub(super) fn short(text: &str, max: usize) -> String {
    let one: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if one.chars().count() <= max {
        one
    } else {
        format!("{}...", one.chars().take(max).collect::<String>())
    }
}

fn branch_ref(name: &str) -> String {
    format!("refs/heads/{name}")
}

pub(super) fn current_branch(dir: &Path) -> Option<String> {
    let o = run(dir, &["symbolic-ref", "--short", "-q", "HEAD"]);
    (o.ok && !o.out.trim().is_empty()).then(|| o.out.trim().to_string())
}

fn count(dir: &Path, range: &str) -> Option<u32> {
    let o = run(dir, &["rev-list", "--count", range]);
    o.ok.then(|| o.out.trim().parse().ok()).flatten()
}

pub(super) fn is_ancestor(dir: &Path, ancestor: &str, descendant: &str) -> bool {
    run(dir, &["merge-base", "--is-ancestor", ancestor, descendant]).ok
}

fn branch_exists(dir: &Path, name: &str) -> bool {
    run(dir, &["rev-parse", "--verify", "--quiet", &branch_ref(name)]).ok
}

// ---- per-repo locks and the merges in flight --------------------------------------

static LOCKS: Mutex<Option<HashMap<String, Arc<Mutex<()>>>>> = Mutex::new(None);
static IN_FLIGHT: Mutex<Option<HashMap<String, usize>>> = Mutex::new(None);

/// One lock per repo: two subs finishing together must not rebase and
/// fast-forward over each other.
pub(super) fn repo_lock(repo: &Path) -> Arc<Mutex<()>> {
    let mut guard = LOCKS.lock().unwrap_or_else(|p| p.into_inner());
    guard.get_or_insert_with(HashMap::new).entry(project_key(repo)).or_default().clone()
}

/// One merge counted as in flight for a repo, released when dropped. A drop guard
/// so a panic in the merge, or a merge thread that never started (its closure is
/// dropped unrun), cannot leave [`merging`] true until the daemon restarts, which
/// kept a queued gate from ever starting.
#[must_use = "the merge counts as in flight only while this is held"]
pub(super) struct MergeGuard(String);

impl Drop for MergeGuard {
    fn drop(&mut self) {
        end_merge(&self.0);
    }
}

fn begin_merge(key: &str) -> MergeGuard {
    let mut guard = IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner());
    *guard.get_or_insert_with(HashMap::new).entry(key.to_string()).or_insert(0) += 1;
    MergeGuard(key.to_string())
}

fn end_merge(key: &str) {
    let mut guard = IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(map) = guard.as_mut() {
        if let Some(n) = map.get_mut(key) {
            *n = n.saturating_sub(1);
            if *n == 0 {
                map.remove(key);
            }
        }
    }
}

#[cfg(test)]
pub(crate) fn begin_merge_for_test(key: &str) {
    // Held until `end_merge_for_test`, which a test calls by hand.
    std::mem::forget(begin_merge(key));
}

#[cfg(test)]
pub(crate) fn end_merge_for_test(key: &str) {
    end_merge(key);
}

/// Whether a finished worktree sub of the repo with this project key is still
/// being merged. A gate sub waits for this before it starts (`writers`).
pub fn merging(project_key: &str) -> bool {
    IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner()).as_ref().is_some_and(|m| m.contains_key(project_key))
}

/// Whether `sub_id` is a worktree sub whose repo has a merge in flight, so its commits
/// may not be in the target yet. Coarse on purpose: any merge of the repo counts, which
/// only ever makes a reader wait a little longer (`subchat_finished` is set before the
/// merge thread starts, so the finish flag alone says nothing about what landed).
pub(crate) fn landing_now(sub_id: &str) -> bool {
    info_of(sub_id).is_some_and(|info| merging(&project_key(Path::new(&info.repo))))
}


// ---- removing: worktree/removal.rs ---------------------------------------------------------------

mod removal;
pub use removal::{remove_if_safe, Removal};
pub(crate) use removal::remove_landed;
pub(super) use removal::{is_link, unlink_reparse_points};
use removal::{is_registered, remove_retrying, remove_tree_keep_branch};
#[cfg(test)]
use removal::uncommitted_in;

/// Whether a kept tree's reason is work that removing it would lose (unmerged or
/// uncommitted commits and files, a submodule's commits). The reasons that are only
/// housekeeping (a folder the app did not make, a delete git or the OS left half
/// done) are listed instead, so a new reason defaults to the louder log line
/// ("it holds work"), never to silence about work.
pub(super) fn keeps_work(why: &str) -> bool {
    !(why.contains("is not a worktree this app made")
        || why.starts_with("git could not remove")
        || why.ends_with("so the folder was not removed")
        || why.contains("so the folder around it was left alone"))
}

/// What tells the boot and age sweeps a tree was closed on purpose, so they never
/// touch one whose row ended any other way (an app shutdown, a dead process).
/// `end_sub` writes it before it detaches anything.
pub(super) fn mark_closed(sub_id: &str) {
    let Some(info) = info_of(sub_id) else { return };
    if let Some(holder) = holder_of(&info).filter(|h| h.is_dir()) {
        let _ = std::fs::write(holder.join(CLOSED_MARK), "closed\n");
    }
}

/// The hook `end_sub` calls: a sub that ended removes its worktree when that is
/// safe, on its own thread (the folder can hold a `node_modules` of thousands
/// of files, and a killed child may still hold a lock for a moment). A tree that
/// has to stay (unmerged commits, uncommitted work, a detached HEAD, a submodule's
/// work) draws NO card (Joe 2026-11-17: nothing waits on him, the daemon clears
/// things itself): the app log says why, and the age sweep (`sweep_ended`, hourly
/// from `auto_close`) retries it until it is merged and clean. Commits of a sub
/// closed before it finished stay on its branch with only that log line as a trace;
/// a refused merge of a finished sub is `merge_followup`'s and `plumbing`'s, never Joe's.
pub(super) fn on_ended(_state: &Arc<DaemonState>, sub_id: &str) {
    let Some(info) = info_of(sub_id) else { return };
    mark_closed(sub_id);
    let id = sub_id.to_string();
    let work = move || match remove_retrying(&info) {
        Removal::Removed => {}
        Removal::Kept(why) if keeps_work(&why) => {
            log::warn!("subchats: worktree of {id} at {} on branch {} kept, it holds work: {why}; the age sweep retries it", info.path, info.branch);
        }
        Removal::Kept(why) | Removal::BuildLeft(why) => {
            log::warn!("subchats: worktree of {id} at {} on branch {} was left behind: {why}", info.path, info.branch);
        }
    };
    #[cfg(test)]
    work();
    #[cfg(not(test))]
    {
        if let Err(e) = std::thread::Builder::new().name("subchat-worktree-remove".into()).spawn(work) {
            log::warn!("subchats: could not start the worktree removal thread for {sub_id}: {e}");
        }
    }
}


// ---- facts and restart ---------------------------------------------------------------------------

/// Adds what landed to a finish card's facts: the branch it merges into, and
/// whether its commits are in it.
pub fn annotate(facts: &mut super::facts::Facts, brief: &SubchatBrief) {
    let Some(info) = &brief.worktree_at else { return };
    facts.merged_into = Some(info.target.clone());
    if facts.commits.unwrap_or(0) == 0 {
        return;
    }
    let repo = Path::new(&info.repo);
    if branch_exists(repo, &info.branch) && branch_exists(repo, &info.target) {
        facts.merged = Some(is_ancestor(repo, &branch_ref(&info.branch), &branch_ref(&info.target)));
    }
}

/// Boot: a worktree sub that was registered but never started (the daemon
/// stopped while its tree was being set up) is started again. Its row names it as
/// a held sub; the slot queue must not claim it, so `writers::restore` skips it.
pub fn restore(state: &Arc<DaemonState>) {
    for h in super::held::all().into_iter().filter(|h| h.after.is_none() && !super::held::waits_on_home(h)) {
        if !is_worktree_sub(&h.sub_id) || !state.registry.get(&h.sub_id).is_some_and(|i| i.ended_at.is_none()) {
            continue;
        }
        start_in_background(state, &h.sub_id);
    }
    sweep_ended(state);
}

/// Whether `sub_id` runs in its own worktree, or will: a waiting sub's tree is made at its
/// launch (`tree_at_launch`), and until then it must not be treated as a main-checkout writer.
pub fn is_worktree_sub(sub_id: &str) -> bool {
    info_of(sub_id).is_some() || crate::sessions::chat_config::get(sub_id).and_then(|c| c.subchat).is_some_and(|b| b.tree_at_launch)
}

#[cfg(test)]
mod tests;
#[cfg(test)]
mod idle_tests;
#[cfg(test)]
mod budget_tests;
#[cfg(test)]
mod deferred_tests;
