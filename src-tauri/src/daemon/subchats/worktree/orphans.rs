//! Closed subs that sit on disk with no registry row: the hourly sweep walks registry rows,
//! so a holder whose row is gone (or whose tree's `.git` link points at a gitdir that no
//! longer exists, as every tree made under a repo folder's old name does) was never
//! retried. 261 `closed` marks were on disk on 2026-12-20 while the log named about 3 stays
//! per pass (pc-2013).
//!
//! Such a tree is judged against its own branch `sub/<id>`, never through `git -C <tree>`:
//! with a broken link that silently reads the main repo instead. A throwaway index loaded
//! from the branch says whether the tree differs from it, so a tracked edit, a file git
//! does not ignore or a git-ignored file that is neither regenerable nor made by the tree's
//! setup (`worktree_safety::setup_ignored`) keeps the tree. So does a
//! submodule that is dirty, off the commit the branch records, holds a commit no remote has
//! or cannot be read (R1 of docs/design/worktree-storage/plan.md: a clean one at its recorded
//! commit no longer keeps the tree, which left about 32 GB of finished trees on disk).
//! Everything else is a copy of what the branch holds, and the whole holder goes with its
//! junctions unlinked first. The branch itself is never touched.

use super::*;

/// The throwaway index's name, inside the holder and deleted with it.
const SCRATCH_INDEX: &str = "cc-orphan-index";

/// What happened to one holder, for the log.
#[derive(Debug, PartialEq)]
pub(in crate::daemon::subchats) enum Orphan {
    Removed,
    Kept(String),
}

/// How long a holder with no closed mark and nothing naming it (no row, no held start, no
/// pending merge) must go untouched before the sweep treats it as closed (pc-2070): on
/// 2026-12-26, 11 of 71 holders had a tree and no row and no mark, which no other sweep walks.
/// Long on purpose: the mark's absence says no end was ever recorded, so only time says it is over.
pub(super) const ROWLESS_UNMARKED_IDLE: Duration = Duration::from_secs(7 * 24 * 3600);

/// Removes every closed, idle holder under each of `roots` that no registry row names, and
/// every holder nothing names that sat untouched for [`ROWLESS_UNMARKED_IDLE`] without a mark.
/// Only folders directly under a `.claude/worktrees` root are ever deleted.
pub(in crate::daemon::subchats) fn sweep_orphans(state: &DaemonState, roots: &[PathBuf], now: std::time::SystemTime) {
    let rows = state.registry.list();
    for root in roots {
        let Ok(entries) = std::fs::read_dir(root) else { continue };
        for entry in entries.flatten() {
            let holder = entry.path();
            let Some(name) = holder.file_name().and_then(|n| n.to_str()).map(str::to_string) else { continue };
            if !name.starts_with("sub-") {
                continue;
            }
            let mark = holder.join(CLOSED_MARK);
            if !mark.is_file() {
                sweep_unmarked(&rows, root, &holder, &name, now);
                continue;
            }
            let aged = std::fs::metadata(&mark).and_then(|m| m.modified()).is_ok_and(|t| now.duration_since(t).is_ok_and(|age| age >= TARGET_IDLE));
            if !aged || named_by_a_row(&rows, &holder, &name) {
                continue;
            }
            match remove_orphan(root, &holder) {
                Orphan::Removed => log::info!("subchats: removed the closed worktree folder {} that no sub row names", holder.display()),
                Orphan::Kept(why) => log::warn!("subchats: closed worktree folder {} stays: {why}", holder.display()),
            }
        }
    }
}

/// A holder with no closed mark that nothing names and nothing wrote in for a week is judged
/// like a closed one (`tree_loses_nothing`), and additionally goes only when its branch is
/// already in another local branch: a mark-less holder was never confirmed finished, so an
/// unmerged sub keeps its tree (the branch alone would hold the work, but nothing here knows
/// it was meant to be dropped).
fn sweep_unmarked(rows: &[crate::types::Instance], root: &Path, holder: &Path, name: &str, now: std::time::SystemTime) {
    if !rowless_holder_idle(rows, root, name) || !build_target::quiet_for(holder, now, ROWLESS_UNMARKED_IDLE) {
        return;
    }
    match remove_unmarked(root, holder) {
        Orphan::Removed => log::info!("subchats: removed the worktree folder {} that no sub row, hold or merge names and nothing wrote in for a week", holder.display()),
        Orphan::Kept(why) => log::warn!("subchats: unmarked worktree folder {} stays: {why}", holder.display()),
    }
}

/// [`remove_orphan`] for a holder without a closed mark: first requires its branch to be merged.
fn remove_unmarked(root: &Path, holder: &Path) -> Orphan {
    let id = holder.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_prefix("sub-")).unwrap_or_default();
    let Some(repo) = root.parent().and_then(Path::parent).filter(|r| r.join(".git").exists()) else {
        return Orphan::Kept("no repository sits above its worktrees folder".into());
    };
    let branch = format!("sub/{id}");
    if !branch_exists(repo, &branch) {
        return Orphan::Kept(format!("branch {branch} is gone, so there is nothing to compare its tree with"));
    }
    if !branch_merged_elsewhere(repo, &branch) {
        return Orphan::Kept(format!("branch {branch} is not merged into another branch"));
    }
    remove_orphan(root, holder)
}

/// Whether some local branch other than a sub's own holds every commit of `branch`.
fn branch_merged_elsewhere(repo: &Path, branch: &str) -> bool {
    let tip = run(repo, &["rev-parse", "--verify", "--quiet", &branch_ref(branch)]);
    if !tip.ok {
        return false;
    }
    let containing = run(repo, &["for-each-ref", "--contains", tip.out.trim(), "--format=%(refname)", "refs/heads/"]);
    containing.ok && containing.out.lines().map(str::trim).any(|r| !r.is_empty() && !r.starts_with("refs/heads/sub/"))
}

/// Whether any chat row names `holder` (`sub-<id>`), by its id or by a folder inside it,
/// or the daemon still holds or merges one: then the registry path owns it.
pub(super) fn named_by_a_row(rows: &[crate::types::Instance], holder: &Path, name: &str) -> bool {
    let inside = format!("{}/", path_key(&holder.to_string_lossy()));
    rows.iter().any(|i| {
        format!("sub-{}", short_id(&i.session_id)) == name
            || format!("{}/", path_key(&i.cwd.to_string_lossy())).starts_with(&inside)
            || super::super::held::is_held(&i.session_id)
            || super::super::pending_merges::contains(&i.session_id)
    })
}

/// Removes `holder` when its tree holds nothing its branch lacks.
pub(in crate::daemon::subchats) fn remove_orphan(root: &Path, holder: &Path) -> Orphan {
    // The one guard on what may be deleted: a plain folder straight under the root.
    let direct = holder.parent().is_some_and(|p| path_key(&p.to_string_lossy()) == path_key(&root.to_string_lossy()));
    let plain = std::fs::symlink_metadata(holder).is_ok_and(|m| m.is_dir() && !is_link(&m));
    if !direct || !plain || !path_key(&root.to_string_lossy()).ends_with(WORKTREES_DIR) {
        return Orphan::Kept("it is not a plain folder under a worktrees folder".into());
    }
    let Some(repo) = root.parent().and_then(Path::parent).filter(|r| r.join(".git").exists()) else {
        return Orphan::Kept("no repository sits above its worktrees folder".into());
    };
    let tree = holder.join(TREE_DIR);
    let id = holder.file_name().and_then(|n| n.to_str()).and_then(|n| n.strip_prefix("sub-")).unwrap_or_default();
    let lock = repo_lock(repo);
    let _held = lock.lock().unwrap_or_else(|p| p.into_inner());
    if holder.join(".git").exists() {
        return Orphan::Kept("it is a tree of the old layout, not a holder".into());
    }
    if std::fs::symlink_metadata(&tree).is_ok() {
        if let Err(why) = tree_loses_nothing(repo, holder, &tree, &format!("sub/{id}")) {
            // The hourly retry builds it again; left behind it is a stray file in every kept holder.
            let _ = std::fs::remove_file(holder.join(SCRATCH_INDEX));
            return Orphan::Kept(why);
        }
    }
    if let Err(why) = unlink_reparse_points(holder) {
        return Orphan::Kept(format!("{why}, so the folder was not removed"));
    }
    if let Err(e) = std::fs::remove_dir_all(holder) {
        return Orphan::Kept(format!("the folder could not be deleted: {e}"));
    }
    // Forgets the worktree git still lists when its link was fine; the branch stays.
    let _ = run(repo, &["worktree", "prune"]);
    Orphan::Removed
}

/// `Err(why)` unless removing `tree` loses nothing its branch `branch` does not hold.
fn tree_loses_nothing(repo: &Path, holder: &Path, tree: &Path, branch: &str) -> Result<(), String> {
    if !branch_exists(repo, branch) {
        return Err(format!("branch {branch} is gone, so there is nothing to compare its tree with"));
    }
    let branch_ref = branch_ref(branch);
    let registered = is_registered(repo, &tree.to_string_lossy());
    // A tree git still lists has a HEAD of its own: commits made on a detached HEAD are on no branch.
    if registered {
        let head = run(tree, &["rev-parse", "HEAD"]);
        if !head.ok || !is_ancestor(repo, head.out.trim(), &branch_ref) {
            return Err(format!("its HEAD holds commits branch {branch} does not"));
        }
    }
    let index = holder.join(SCRATCH_INDEX);
    let git = |args: &[&str]| scratch_git(repo, tree, &index, args);
    let loaded = git(&["read-tree", &branch_ref]);
    if !loaded.ok {
        return Err(format!("branch {branch} could not be read: {}", short(&loaded.err, 200)));
    }
    // `160000 <sha> <stage>\t<path>`: the modules the branch records.
    let staged = git(&["-c", "core.quotepath=false", "ls-files", "-s"]);
    if !staged.ok {
        return Err(format!("branch {branch} could not be listed: {}", short(&staged.err, 200)));
    }
    let modules: Vec<(String, String)> = staged
        .out
        .lines()
        .filter(|l| l.starts_with("160000 "))
        .filter_map(|l| {
            let (meta, path) = l.split_once('\t')?;
            Some((path.trim().trim_matches('"').to_string(), meta.split_whitespace().nth(1)?.to_string()))
        })
        .collect();
    if staged.out.lines().filter(|l| l.starts_with("160000 ")).count() != modules.len() {
        return Err("a submodule the branch records could not be read".into());
    }
    // The modules' git dirs live inside the tree's own and are read through its link, which
    // only a tree git still lists has intact. Pruning the tree's git dir deletes all of them,
    // also one of a module the branch no longer records.
    if registered {
        if !modules.is_empty() {
            removal::module_keep::orphan_modules_lose_nothing(tree, &modules)?;
        }
        removal::module_keep::unaccounted_module_git_dirs(tree)?;
    } else if !modules.is_empty() {
        return Err("it has a submodule and git no longer lists the tree, so the submodule cannot be read".into());
    }
    let changed = git(&["-c", "core.quotepath=false", "diff", "--name-only"]);
    if !changed.ok {
        return Err(format!("it could not be compared with branch {branch}: {}", short(&changed.err, 200)));
    }
    if !changed.out.trim().is_empty() {
        return Err(format!("it differs from branch {branch}: {}", listed(&changed.out)));
    }
    let loose = git(&["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"]);
    if !loose.ok || !loose.out.trim().is_empty() {
        return Err(format!("it has files git does not ignore: {}", if loose.ok { listed(&loose.out) } else { short(&loose.err, 200) }));
    }
    // Listed the way the setup record lists them, so the bootstrap's own ignored files
    // (`e2e/drivers/`, `android/.cargo/`, `src/types/ipc.generated.ts`) match it: they kept 48
    // closed claude_conductor trees on disk (daemon.log, 2026-12-26). The submodules' work was
    // judged above.
    let ignored = git(&[&worktree_safety::IGNORED_STATUS[..], &["--ignore-submodules=all"]].concat());
    if !ignored.ok {
        return Err(format!("its ignored files could not be listed: {}", short(&ignored.err, 200)));
    }
    // Only a tree git still lists has its git dir, where the record lives.
    let setup = if registered { worktree_safety::setup_ignored(tree) } else { Default::default() };
    let own: Vec<String> = worktree_safety::own_ignored(tree, worktree_safety::ignored_in_status(&ignored.out)).into_iter().filter(|p| !setup.contains(p)).collect();
    if !own.is_empty() {
        return Err(format!("it has git-ignored files of its own: {}", own.iter().take(6).cloned().collect::<Vec<_>>().join(", ")));
    }
    Ok(())
}

fn listed(out: &str) -> String {
    out.lines().take(6).collect::<Vec<_>>().join(", ")
}

/// git against `tree` as the work tree of `repo`'s git dir, with the index in `index`:
/// the tree's own `.git` link, which may be broken, is never read.
fn scratch_git(repo: &Path, tree: &Path, index: &Path, args: &[&str]) -> Out {
    let mut cmd = std::process::Command::new("git");
    // git rejects the verbatim prefix (backslash backslash question mark backslash) a
    // canonicalized Windows path carries in these options.
    let plain = |p: &Path| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\"));
    cmd.arg("--git-dir").arg(plain(&repo.join(".git"))).arg("--work-tree").arg(plain(tree)).args(args);
    cmd.env("GIT_INDEX_FILE", plain(index)).env("GIT_TERMINAL_PROMPT", "0").env("GIT_OPTIONAL_LOCKS", "0");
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
