//! Keeping a submodule's commits when a sub's tree is removed. A worktree's
//! submodules keep their git dirs inside the worktree's own, and removing the tree
//! (always `--force`, git refuses a tree with an initialised module) deletes them:
//! a commit made only there would be gone. So before the tree goes, every commit no
//! remote has is fetched into the main checkout's copy of the module under
//! `refs/cc-sub-kept/<sub>/<n>` and the ref is read back. Split out of
//! `removal.rs`; the parent's private helpers come in through `use super::*`.

use super::*;

/// The ref namespace the saved tips live under, in the main checkout's module.
const KEPT_NS: &str = "refs/cc-sub-kept";

/// How many of the tree's own commits that touched a module are read for the
/// commit each one recorded. A sub never commits this many pointer moves.
const POINTER_HISTORY: &str = "200";

/// The paths of the tree's initialised submodules, nested ones included, or why
/// they could not be listed: a tree whose modules cannot be listed cannot be
/// checked, and counts as at risk.
fn module_paths(wt: &Path) -> Result<Vec<String>, String> {
    Ok(module_entries(wt)?.into_iter().filter(|(flag, _)| *flag != '-').map(|(_, path)| path).collect())
}

/// Every module the tree lists, with the flag `git submodule status` gave it: ` ` at the
/// commit its owner records, `+` on another one, `U` conflicted, `-` never cloned here.
fn module_entries(wt: &Path) -> Result<Vec<(char, String)>, String> {
    let status = run(wt, &["submodule", "status", "--recursive"]);
    if !status.ok {
        return Err(format!("its submodules could not be listed: {}", short(&status.err, 200)));
    }
    let mut entries = Vec::new();
    for line in status.out.lines() {
        // `<flag><sha> <path> (<describe>)`.
        let Some(flag) = line.chars().next() else { continue };
        let rest = line[flag.len_utf8()..].trim_start();
        let path = rest.split_once(' ').map(|(_, p)| p).unwrap_or("");
        let path = path.rsplit_once(" (").map_or(path, |(p, _)| p).trim();
        if !path.is_empty() {
            entries.push((flag, path.to_string()));
        }
    }
    Ok(entries)
}

/// `Err(why)` unless deleting `tree`, a tree git still lists whose branch records the
/// modules `recorded` (path and commit), loses nothing: every module is cloned at the
/// commit the branch recorded (a nested one at the commit its owner records), has no
/// uncommitted or git-ignored work of its own, and holds no commit, branch, tag or stash
/// entry no remote has. Unlike [`keep_modules`] it saves nothing anywhere, so anything it
/// would have saved keeps the tree. A module git cannot read says so and keeps it too.
pub(in crate::daemon::subchats::worktree) fn orphan_modules_lose_nothing(tree: &Path, recorded: &[(String, String)]) -> Result<(), String> {
    // Without its own `.git` link git looks in the folders above, which hold the main checkout.
    if !tree.join(".git").exists() {
        return Err("its own git link is missing, so its submodules cannot be read".into());
    }
    let entries = module_entries(tree)?;
    let modules: Vec<String> = entries.iter().filter(|(flag, _)| *flag != '-').map(|(_, path)| path.clone()).collect();
    // A module not set up here: its folder is empty or missing, and no git dir of its own is left
    // behind (`git submodule deinit` empties the folder and keeps the commits).
    for (_, path) in entries.iter().filter(|(flag, _)| *flag == '-') {
        let empty = match std::fs::read_dir(tree.join(path)) {
            Ok(mut d) => d.next().is_none(),
            Err(e) => e.kind() == std::io::ErrorKind::NotFound,
        };
        if !empty {
            return Err(format!("its submodule {path} is not set up but its folder holds files"));
        }
        if has_leftover_git_dir(tree, path, &modules)? {
            return Err(format!("its submodule {path} is not set up but its git dir is still in the tree's, so commits may be in it"));
        }
    }
    for (path, sha) in recorded {
        let dir = tree.join(path);
        let Some((flag, _)) = entries.iter().find(|(_, p)| p == path) else {
            return Err(format!("its submodule {path} is not one the tree lists"));
        };
        if *flag == '-' {
            continue;
        }
        let head = run(&dir, &["rev-parse", "HEAD"]);
        if !head.ok || head.out.trim() != sha {
            return Err(format!("its submodule {path} is not at the commit the branch recorded ({})", short(sha, 12)));
        }
    }
    for (flag, path) in &entries {
        if *flag == '-' {
            continue;
        }
        let dir = tree.join(path);
        let label = format!("its submodule {path}");
        // A git dir that is gone makes git look in the folders above: the module's own
        // folder must be a repository's top.
        let prefix = run(&dir, &["rev-parse", "--show-prefix"]);
        if !prefix.ok || !prefix.out.trim().is_empty() {
            return Err(format!("{label} is not a repository of its own that git can read"));
        }
        // A nested module is checked against what its owner records; a top-level one above.
        if !recorded.iter().any(|(p, _)| p == path) && *flag != ' ' {
            return Err(format!("{label} is not at the commit its owner records"));
        }
        // Not `uncommitted_in`: it reads stdout only (a failed status reads as clean) and drops
        // every path that is a link, which hides an untracked or changed symlink in a module.
        settle_index(&dir);
        let status = run(&dir, &["status", "--porcelain=v1", "--untracked-files=normal"]);
        if !status.ok {
            return Err(format!("{label} could not be checked for uncommitted work: {}", short(&status.err, 200)));
        }
        let dirty: Vec<&str> = status.out.lines().filter(|l| l.len() > 3).map(|l| l[3..].trim()).collect();
        if !dirty.is_empty() {
            return Err(format!("{label} has uncommitted work: {}", dirty.iter().take(6).copied().collect::<Vec<_>>().join(", ")));
        }
        let ignored = run(&dir, &["-c", "core.quotepath=false", "ls-files", "--others", "--ignored", "--exclude-standard", "--directory"]);
        if !ignored.ok {
            return Err(format!("{label}: its ignored files could not be listed: {}", short(&ignored.err, 200)));
        }
        let own = worktree_safety::own_ignored(&dir, ignored.out.lines().map(|l| l.trim().trim_matches('"').to_string()).filter(|l| !l.is_empty()).collect());
        if !own.is_empty() {
            return Err(format!("{label} has git-ignored files of its own: {}", own.iter().take(6).cloned().collect::<Vec<_>>().join(", ")));
        }
        match tips_to_keep(tree, path, &modules, &dir, false) {
            Ok(tips) if tips.is_empty() => {}
            Ok(_) => return Err(format!("{label} holds commits no remote has")),
            Err(why) => return Err(format!("{label}: {why}")),
        }
    }
    Ok(())
}

/// `Err(why)` when a git dir under the tree's own `modules/` (nested ones included) holds a
/// commit no remote has, whatever module it once belonged to: a module the branch dropped
/// after local commits leaves its git dir behind, and no listed module accounts for it.
/// Every ref counts (`--all`), so notes and custom refs are kept safe too.
pub(in crate::daemon::subchats::worktree) fn unaccounted_module_git_dirs(tree: &Path) -> Result<(), String> {
    let git_dir = run(tree, &["rev-parse", "--absolute-git-dir"]);
    if !git_dir.ok {
        return Err(format!("its git dir could not be found: {}", short(&git_dir.err, 200)));
    }
    scan_module_git_dirs(&Path::new(git_dir.out.trim()).join("modules"))
}

/// A module's git dir has a `HEAD` file; a folder without one only groups names (`.claude/x`).
fn scan_module_git_dirs(dir: &Path) -> Result<(), String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("its modules folder {} could not be read: {e}", dir.display())),
    };
    for entry in entries {
        let path = entry.map_err(|e| format!("its modules folder {} could not be read: {e}", dir.display()))?.path();
        if !path.is_dir() {
            continue;
        }
        // A folder with none of a git dir's own entries only groups names; one that has some
        // but lost its `HEAD` is a damaged git dir, which the rev-list below fails on.
        if !["HEAD", "objects", "refs"].iter().any(|e| path.join(e).exists()) {
            scan_module_git_dirs(&path)?;
            continue;
        }
        // The module's config names its checkout (`core.worktree`), which is no longer there or not
        // the folder to run in: `--work-tree=.` overrides it, since rev-list reads no files.
        let unpublished = run(&path, &["--git-dir=.", "--work-tree=.", "rev-list", "-n", "1", "--all", "--not", "--remotes"]);
        if !unpublished.ok {
            return Err(format!("a submodule git dir {} could not be checked for commits only this tree has: {}", path.display(), short(&unpublished.err, 200)));
        }
        if !unpublished.out.trim().is_empty() {
            return Err(format!("a submodule git dir {} holds commits no remote has", path.display()));
        }
        // Git dirs of the module's own modules, and of a module named under this one (`a`, `a/b`).
        let inside = std::fs::read_dir(&path).map_err(|e| format!("a submodule git dir {} could not be read: {e}", path.display()))?;
        for sub in inside.flatten() {
            let name = sub.file_name().to_string_lossy().to_string();
            if sub.path().is_dir() && !["objects", "refs", "logs", "hooks", "info"].contains(&name.as_str()) {
                scan_module_git_dirs(&sub.path())?;
            }
        }
    }
    Ok(())
}

/// Whether the git dir of the module at `path` (kept under its owner's git dir as
/// `modules/<name>`) is still there. An error when git cannot say, which keeps the tree.
fn has_leftover_git_dir(tree: &Path, path: &str, modules: &[String]) -> Result<bool, String> {
    let outer = modules.iter().filter(|m| path.strip_prefix(m.as_str()).is_some_and(|rest| rest.starts_with('/'))).max_by_key(|m| m.len());
    let (cwd, rel) = match outer {
        Some(m) => (tree.join(m), path[m.len() + 1..].to_string()),
        None => (tree.to_path_buf(), path.to_string()),
    };
    let names = run(&cwd, &["config", "-f", ".gitmodules", "--get-regexp", r"^submodule\..*\.path$"]);
    if !names.ok {
        return Err(format!("its submodule {path} could not be matched to a name: {}", short(&names.err, 200)));
    }
    let name = names.out.lines().find_map(|l| {
        let (key, value) = l.split_once(' ')?;
        // Exactly one separator goes: a name may start with a dot (`.claude/x`).
        (value.trim() == rel).then(|| key.strip_prefix("submodule.")?.strip_suffix(".path").map(str::to_string)).flatten()
    });
    let Some(name) = name else { return Err(format!("its submodule {path} has no entry in .gitmodules")) };
    let git_dir = run(&cwd, &["rev-parse", "--absolute-git-dir"]);
    if !git_dir.ok {
        return Err(format!("the git dir that would hold its submodule {path} could not be found: {}", short(&git_dir.err, 200)));
    }
    // The path too: git names a module after its path unless told otherwise.
    let modules_dir = Path::new(git_dir.out.trim()).join("modules");
    Ok(modules_dir.join(&name).exists() || modules_dir.join(&rel).exists())
}

/// A submodule whose state differs from what its owner (the tree, or the module
/// around it) records.
pub(super) struct Drift {
    /// The module's path from the tree's root, nested ones included.
    pub(super) path: String,
    /// The module's own HEAD is on another commit than the one recorded (`M`).
    /// Otherwise only something inside it differs (`m`: dirty files, or a module
    /// nested in it that moved), which [`keep_modules`] looks at module by module.
    moved: bool,
}

/// The submodules the tree's status lists as modified (the module was moved to
/// another commit and the parent never committed it, or a module nested in it
/// was). That is not work of its own: the commit it moved to is what matters, and
/// [`keep_modules`] saves that. What happens inside the module is still checked
/// there, so a module listed only because of a nested one is no more than a hint.
/// Each module's status is read by the repo that owns it, so a nested module is
/// found too.
pub(super) fn drifted_modules(wt: &Path) -> Vec<Drift> {
    let modules = module_paths(wt).unwrap_or_default();
    if modules.is_empty() {
        return Vec::new();
    }
    let owns_modules = |m: &str| modules.iter().any(|n| n.strip_prefix(m).is_some_and(|rest| rest.starts_with('/')));
    let owners: Vec<Option<&String>> = std::iter::once(None).chain(modules.iter().filter(|m| owns_modules(m)).map(Some)).collect();
    let mut drifted = Vec::new();
    for owner in owners {
        let (cwd, prefix) = match owner {
            Some(m) => (wt.join(m), format!("{m}/")),
            None => (wt.to_path_buf(), String::new()),
        };
        let status = run(&cwd, &["status", "--porcelain=v1", "--untracked-files=no"]);
        for line in status.out.lines().filter(|l| l.len() > 3) {
            let flags = &line[..2];
            if !flags.chars().all(|c| matches!(c, ' ' | 'M' | 'm')) {
                continue;
            }
            let path = format!("{prefix}{}", line[3..].trim().trim_matches('"'));
            if modules.contains(&path) {
                drifted.push(Drift { path, moved: flags.contains('M') });
            }
        }
    }
    drifted
}

/// A commit to save: the ref it was read from and its id.
struct Tip {
    source: String,
    sha: String,
}

/// The commits the tree's own repo recorded for the module at `path`: the index
/// entry and the commit each of the latest commits that touched it points at. The
/// parent's history on the target says the module has them, so they must survive
/// even when no module ref reaches them any more. A nested module is recorded by
/// the module around it, so the question goes to the nearest one. A git that fails
/// here cannot say what the tree recorded, which is an error and never "nothing".
fn recorded_pointers(wt: &Path, path: &str, modules: &[String]) -> Result<Vec<String>, String> {
    let outer = modules.iter().filter(|m| path.strip_prefix(m.as_str()).is_some_and(|rest| rest.starts_with('/'))).max_by_key(|m| m.len());
    let (cwd, rel) = match outer {
        Some(m) => (wt.join(m), path[m.len() + 1..].to_string()),
        None => (wt.to_path_buf(), path.to_string()),
    };
    let mut shas = Vec::new();
    let staged = run(&cwd, &["ls-files", "--stage", "--", &rel]);
    if !staged.ok {
        return Err(format!("the commit the tree recorded for it could not be read: {}", short(&staged.err, 200)));
    }
    shas.extend(staged.out.lines().filter(|l| l.starts_with("160000 ")).filter_map(|l| l.split_whitespace().nth(1)).map(str::to_string));
    let touched = run(&cwd, &["log", "--format=%H", "-n", POINTER_HISTORY, "HEAD", "--", &rel]);
    if !touched.ok {
        return Err(format!("the commits that recorded it could not be listed: {}", short(&touched.err, 200)));
    }
    for commit in touched.out.lines() {
        let tree = run(&cwd, &["ls-tree", commit.trim(), "--", &rel]);
        if !tree.ok {
            return Err(format!("the commit {} could not be read for what it recorded: {}", short(commit.trim(), 12), short(&tree.err, 200)));
        }
        shas.extend(tree.out.lines().filter(|l| l.starts_with("160000 ")).filter_map(|l| l.split_whitespace().nth(2)).map(str::to_string));
    }
    shas.sort();
    shas.dedup();
    Ok(shas)
}

/// Whether `sha` is a commit of the module at `dir` that no remote-tracking ref has.
fn unpublished(dir: &Path, sha: &str) -> Result<bool, String> {
    let o = run(dir, &["rev-list", "-n", "1", sha, "--not", "--remotes"]);
    if !o.ok {
        return Err(format!("it could not be checked for commits only this tree has: {}", short(&o.err, 200)));
    }
    Ok(!o.out.trim().is_empty())
}

/// The commits of the module at `dir` (the module `path` of the tree `wt`) that
/// must survive: the tip of HEAD, of each local branch and tag, every stash entry
/// (the reflog of `refs/stash` holds the older ones), and every commit the tree's
/// repo recorded for the module, that no remote-tracking ref has, plus HEAD itself
/// when `keep_head` (the tree's pointer moved to it).
fn tips_to_keep(wt: &Path, path: &str, modules: &[String], dir: &Path, keep_head: bool) -> Result<Vec<Tip>, String> {
    let mut candidates = vec![Tip { source: "HEAD".into(), sha: String::new() }];
    let refs = run(dir, &["for-each-ref", "--format=%(refname)", "refs/heads", "refs/tags"]);
    if !refs.ok {
        return Err(format!("its refs could not be listed: {}", short(&refs.err, 200)));
    }
    candidates.extend(refs.out.lines().map(|r| Tip { source: r.trim().to_string(), sha: String::new() }).filter(|t| !t.source.is_empty()));
    let mut tips: Vec<Tip> = Vec::new();
    for mut tip in candidates {
        let sha = run(dir, &["rev-parse", "--verify", "--quiet", &format!("{}^{{commit}}", tip.source)]);
        if !sha.ok {
            // A module with no commit yet has no HEAD, and nothing to lose.
            continue;
        }
        tip.sha = sha.out.trim().to_string();
        if tips.iter().any(|t| t.sha == tip.sha) {
            continue;
        }
        if unpublished(dir, &tip.sha)? || (keep_head && tip.source == "HEAD") {
            tips.push(tip);
        }
    }
    // No ref names these: the stash entries older than the newest, and the commits
    // the parent recorded.
    // A stash that exists but whose reflog cannot be read must not read as "no
    // stash": the newest entry is on a ref, the older ones only on that reflog.
    let mut unnamed: Vec<String> = Vec::new();
    if run(dir, &["rev-parse", "--verify", "--quiet", "refs/stash"]).ok {
        let stash = run(dir, &["rev-list", "-g", "refs/stash"]);
        if !stash.ok {
            return Err(format!("its stash could not be listed: {}", short(&stash.err, 200)));
        }
        unnamed.extend(stash.out.lines().map(|l| l.trim().to_string()));
    }
    unnamed.extend(recorded_pointers(wt, path, modules)?);
    for (n, sha) in unnamed.into_iter().enumerate() {
        if sha.is_empty() || tips.iter().any(|t| t.sha == sha) || !run(dir, &["cat-file", "-e", &format!("{sha}^{{commit}}")]).ok {
            continue;
        }
        if !unpublished(dir, &sha)? {
            continue;
        }
        // The fetch below names a ref, so the commit gets one inside the module the
        // tree is about to delete.
        let source = format!("refs/cc-sub-keep-src/{n}");
        if !run(dir, &["update-ref", &source, &sha]).ok {
            return Err(format!("the commit {} could not be named for saving", short(&sha, 12)));
        }
        tips.push(Tip { source, sha });
    }
    Ok(tips)
}

/// Fetches `tip` from the tree's module at `from` into the main checkout's module
/// at `into` as `refs/cc-sub-kept/<id>/<n>` and reads the ref back. A tip already
/// saved under an earlier number of `id` is not saved twice.
fn save_tip(into: &Path, from: &Path, id: &str, tip: &Tip) -> Result<(), String> {
    let existing = run(into, &["for-each-ref", "--format=%(objectname) %(refname)", &format!("{KEPT_NS}/{id}/")]);
    let mut next = 1u32;
    for line in existing.out.lines() {
        let Some((sha, name)) = line.split_once(' ') else { continue };
        if sha == tip.sha {
            return Ok(());
        }
        if let Some(n) = name.rsplit('/').next().and_then(|n| n.parse::<u32>().ok()) {
            next = next.max(n + 1);
        }
    }
    let kept = format!("{KEPT_NS}/{id}/{next}");
    let from_arg = from.to_string_lossy();
    // No recursion: a nested module's commits are saved by their own tips, and a
    // network fetch inside the main checkout is no part of keeping a commit.
    let fetched = run(into, &["fetch", "--quiet", "--no-tags", "--recurse-submodules=no", &from_arg, &format!("{}:{kept}", tip.source)]);
    if !fetched.ok {
        return Err(short(&fetched.err, 200));
    }
    let back = run(into, &["rev-parse", "--verify", "--quiet", &format!("{kept}^{{commit}}")]);
    if !back.ok || back.out.trim() != tip.sha {
        return Err(format!("{kept} did not read back as {}", short(&tip.sha, 12)));
    }
    log::info!("subchats: kept submodule commit {} as {kept} in {}", short(&tip.sha, 12), into.display());
    Ok(())
}

/// How a keep reason names a module. A module whose own HEAD is on another commit than the tree
/// recorded (`moved`) says so, since the commit it moved to is then kept as well, and a plain
/// "its submodule x" would read as if only its own work were at stake.
fn module_label(path: &str, moved: bool) -> String {
    if moved {
        format!("its submodule {path} (moved to a commit the tree never recorded)")
    } else {
        format!("its submodule {path}")
    }
}

/// Why the tree cannot be deleted because of a submodule in it, or `None` once
/// every commit it holds that no remote has is saved in the main checkout's
/// module. A module with uncommitted work, or one that cannot be checked or saved,
/// keeps the tree. Nothing is saved while any module still has work, so a kept
/// tree stays as it was. `drifted` is [`drifted_modules`] of `wt`.
pub(super) fn keep_modules(repo: &Path, wt: &Path, branch: &str, drifted: &[Drift]) -> Option<String> {
    let id = branch.strip_prefix("sub/").unwrap_or(branch).replace('/', "-");
    let modules = match module_paths(wt) {
        Ok(m) => m,
        Err(why) => return Some(why),
    };
    let mut plans: Vec<(String, bool, Vec<Tip>)> = Vec::new();
    for path in &modules {
        let dir = wt.join(path);
        let moved = drifted.iter().any(|d| d.moved && d.path == *path);
        let label = module_label(path, moved);
        let mut dirty = uncommitted_in(&dir);
        // A module nested in this one that sits on another commit is listed here as
        // modified, which is no work of its own: its commit is saved with its own tips.
        dirty.retain(|p| !drifted.iter().any(|d| d.path.strip_prefix(path.as_str()).and_then(|r| r.strip_prefix('/')) == Some(p.trim_end_matches('/'))));
        if !dirty.is_empty() {
            return Some(format!("{label} has uncommitted work: {}", dirty.iter().take(6).cloned().collect::<Vec<_>>().join(", ")));
        }
        match tips_to_keep(wt, path, &modules, &dir, moved) {
            Ok(tips) if tips.is_empty() => {}
            Ok(tips) => plans.push((path.clone(), moved, tips)),
            Err(why) => return Some(format!("{label}: {why}")),
        }
    }
    for (path, moved, tips) in plans {
        let label = module_label(&path, moved);
        let into = repo.join(&path);
        // A module the main checkout never set up has no git dir of its own, and a
        // fetch run there would land in the superproject.
        if !into.join(".git").exists() {
            return Some(format!(
                "{label} holds commits no remote has, and the main checkout has no copy of that module to save them in, so removing the tree would delete them"
            ));
        }
        for tip in &tips {
            if let Err(why) = save_tip(&into, &wt.join(&path), &id, tip) {
                return Some(format!("{label} holds commits no remote has, and saving them in the main checkout failed ({why}), so removing the tree would delete them"));
            }
        }
    }
    None
}
