//! The daemon commits and pushes the vault's `Brain/` notes, because Obsidian never runs and nothing else would.
//! The brain writes its notes from Python hooks, so the daemon cannot hear a write: the 60 s sweep asks git.
//!
//! **Off by default** (`Settings` switch `brainVaultSync`, and the brain itself must be on). It moves data out of Joe's
//! vault, so it ships dark. Joe decided (2026-12-15) that a push may carry every unpushed vault commit, the chats' own
//! included: they skip the chats' push gate this way, and that is accepted.
//!
//! Hard rules, each held by a test in `vault_commit_tests.rs`:
//! - **Only `Brain/` is committed** (`git add -- Brain/`, `git commit -- Brain/`): a file a chat staged stays staged and
//!   a tracked change elsewhere stays modified. Never `-A`, never `--no-verify`, never `--force`.
//! - **The chats' lock.** The commit takes the commit lock under the key a chat's own `git commit` takes
//!   (`commit_lock::git_dir_key`), never waits for it, and always frees it, also on an early return. A lock under any
//!   other key would guard nothing.
//! - **The push runs after the lock is released**, with no prompt of any kind (`GIT_TERMINAL_PROMPT=0`,
//!   `GCM_INTERACTIVE=never`), a timeout and no console window.
//! - **A rejected push merges the remote's commits in, and only into a clean tracked tree.** A chat's staged or
//!   modified file is never stashed, merged over or reset: the push waits. A merge and not a rebase because
//!   `rebase --abort` is a hard reset that would eat an edit made while it ran; a conflicting merge is aborted with
//!   `merge --abort`, which keeps changes the merge did not touch.
//! - **A push is made only when a `DATA: brain notes` commit is unpushed.** The daemon never pushes the vault for the
//!   chats' commits alone.

use crate::daemon::state::DaemonState;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

/// Joe's switch in Settings, in `Settings.extra` (the frontend writes the same key). Off when absent.
pub const SETTING_KEY: &str = "brainVaultSync";

/// The holder name on the commit lock.
pub(crate) const HOLDER: &str = "daemon:brain-commit";
/// The subject of every commit this module makes; it is also how an unpushed one of ours is recognised.
pub(crate) const SUBJECT: &str = "DATA: brain notes";
/// The message of the merge that brings the remote's commits in after a refused push.
const MERGE_SUBJECT: &str = "DATA: merge the remote's vault commits";
const BRAIN_DIR: &str = "Brain";
/// A note written this recently may still be mid-write (the brain makes several per review), so it waits.
const QUIET: Duration = Duration::from_secs(2 * 60);
const QUICK: Duration = Duration::from_secs(30);
const NET: Duration = Duration::from_secs(90);
/// How often a commit retries a git index another process holds, before it gives up until the next tick.
const INDEX_TRIES: u32 = 4;
const INDEX_PAUSE: Duration = Duration::from_millis(500);
const MAX_OUTPUT: u64 = 1 << 20;

/// Whether the sweep does anything: the brain is on and Joe turned the vault sync on.
pub(crate) fn wanted(settings: &crate::types::Settings) -> bool {
    settings.brain_enabled() && settings.brain_vault_sync()
}

// ---- git ----------------------------------------------------------------------------------------------------------

pub(crate) struct GitOut {
    pub ok: bool,
    pub code: Option<i32>,
    pub out: String,
    pub err: String,
}

/// A git command in `vault` that can never ask anybody anything: no terminal prompt, no credential manager window, no
/// editor. English output, because a rejected push is recognised by its words. `GIT_OPTIONAL_LOCKS=0` keeps a status
/// from taking the index lock a chat's commit may want.
pub(crate) fn git_command(vault: &Path, args: &[&str]) -> Command {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(vault).args(["-c", "credential.interactive=never"]).args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_EDITOR", "true")
        // An ssh remote whose key has a passphrase would otherwise ask through a helper window.
        .env("SSH_ASKPASS_REQUIRE", "never")
        .env("LC_ALL", "C");
    crate::util::process::hide_console(&mut cmd);
    // Its own process group, so a timeout can end git and what it started in one kill.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        cmd.process_group(0);
    }
    cmd
}

/// Runs `cmd` with no stdin, killing it at `timeout`. None when it did not start or timed out.
fn run(mut cmd: Command, timeout: Duration) -> Option<GitOut> {
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().ok()?;
    fn drain(pipe: Option<impl Read + Send + 'static>) -> std::sync::mpsc::Receiver<Vec<u8>> {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut out = Vec::new();
            if let Some(p) = pipe {
                let _ = p.take(MAX_OUTPUT).read_to_end(&mut out);
            }
            let _ = tx.send(out);
        });
        rx
    }
    /// What the reader thread collected, waiting at most a moment: a hook's shell or `git-remote-https` that outlives a
    /// killed git keeps the pipe open, and joining the thread would hang the sync (and the lock it holds) for good.
    /// A timeout is "did not finish", never an empty success: an empty `status` would read as a clean tree.
    fn collected(rx: &std::sync::mpsc::Receiver<Vec<u8>>) -> Option<Vec<u8>> {
        rx.recv_timeout(Duration::from_secs(3)).ok()
    }
    let (so, se) = (drain(child.stdout.take()), drain(child.stderr.take()));
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                kill_tree(&mut child);
                let _ = child.wait();
                break None;
            }
        }
    };
    let (out, err) = (collected(&so), collected(&se));
    let status = status?;
    let (out, err) = (out?, err?);
    Some(GitOut { ok: status.success(), code: status.code(), out: String::from_utf8_lossy(&out).into_owned(), err: String::from_utf8_lossy(&err).into_owned() })
}

/// Stops a timed-out git and what it started. On Windows `Child::kill` ends only `git.exe`, and a hung push leaves
/// `git-remote-https` or a hook's shell behind, which can keep the index locked for every chat's commit.
fn kill_tree(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &child.id().to_string(), "/T", "/F"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        crate::util::process::hide_console(&mut cmd);
        let _ = cmd.status();
    }
    #[cfg(unix)]
    {
        // The child leads its own group (`git_command`): a negative pid is the whole group.
        let mut cmd = Command::new("kill");
        cmd.args(["-KILL", "--", &format!("-{}", child.id())]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        let _ = cmd.status();
    }
    let _ = child.kill();
}

fn git(vault: &Path, args: &[&str], timeout: Duration) -> Option<GitOut> {
    run(git_command(vault, args), timeout)
}

/// `git(...)` again while another process holds the index (a chat's commit, an editor's refresh).
fn git_retrying_index(vault: &Path, args: &[&str], timeout: Duration) -> Option<GitOut> {
    for attempt in 0..INDEX_TRIES {
        let out = git(vault, args, timeout)?;
        if out.ok || !out.err.contains("index.lock") || attempt + 1 == INDEX_TRIES {
            return Some(out);
        }
        std::thread::sleep(INDEX_PAUSE);
    }
    None
}

// ---- the lock -----------------------------------------------------------------------------------------------------

/// The chats' commit lock, as far as this module needs it.
pub(crate) trait Locks {
    /// No waiting: false while a chat (or an earlier tick) holds `key`.
    fn acquire(&self, key: &str) -> bool;
    fn release(&self);
}

impl Locks for DaemonState {
    fn acquire(&self, key: &str) -> bool {
        self.try_acquire_commit_lock(key, HOLDER)
    }
    fn release(&self) {
        self.release_commit_locks_held_by(HOLDER);
    }
}

/// Frees the lock when dropped, whichever way a step returns.
struct Held<'a>(&'a dyn Locks);

impl Drop for Held<'_> {
    fn drop(&mut self) {
        self.0.release();
    }
}

fn hold<'a>(locks: &'a dyn Locks, key: &str) -> Option<Held<'a>> {
    locks.acquire(key).then_some(Held(locks))
}

// ---- one sync -----------------------------------------------------------------------------------------------------

#[derive(Debug, PartialEq)]
pub(crate) enum Fail {
    /// `git status`, `add` or `commit` failed.
    Commit(String),
    /// The push was refused and the tracked tree has changes, so nothing was rebased.
    RejectedDirty,
    /// The push was refused and the merge of the remote's commits could not be done (a conflict); it was aborted.
    RejectedNoMerge(String),
    /// Any other push or fetch failure (offline, no access, timeout).
    Push(String),
}

#[derive(Debug, PartialEq)]
pub(crate) enum Outcome {
    /// Nothing to commit and nothing of ours to push.
    Idle,
    /// Notes were written a moment ago.
    Waiting,
    /// A chat holds the commit lock, or another process holds the index.
    Busy,
    Skipped(&'static str),
    Done { committed: bool, pushed: bool },
    Failed { committed: bool, why: Fail },
}

/// A merge, rebase, cherry-pick or revert in progress: committing into one would finish it with our message.
fn mid_operation(git_dir: &Path) -> bool {
    ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"].iter().any(|n| git_dir.join(n).exists())
}

/// The paths under `Brain/` git sees as changed, one per entry; None when git failed.
fn brain_dirty(vault: &Path) -> Option<Vec<String>> {
    let out = git(vault, &["status", "--porcelain=v1", "-z", "--untracked-files=all", "--", "Brain/"], QUICK)?;
    if !out.ok {
        return None;
    }
    let mut paths = Vec::new();
    let mut tokens = out.out.split('\0').filter(|t| !t.is_empty());
    while let Some(entry) = tokens.next() {
        let (xy, path) = entry.split_at(entry.len().min(3));
        paths.push(path.to_string());
        // A rename or copy carries its source as the next entry.
        if xy.starts_with(['R', 'C']) {
            tokens.next();
        }
    }
    Some(paths)
}

fn is_quiet(vault: &Path, paths: &[String], quiet: Duration) -> bool {
    let newest = paths.iter().filter_map(|p| std::fs::metadata(vault.join(p)).ok()?.modified().ok()).max();
    newest.is_none_or(|t| SystemTime::now().duration_since(t).unwrap_or_default() >= quiet)
}

enum Step {
    Nothing,
    Committed,
    Busy,
    Failed(String),
}

/// Stages and commits `Brain/` alone, under the lock.
fn commit_brain(vault: &Path, locks: &dyn Locks, key: &str) -> Step {
    let Some(_held) = hold(locks, key) else { return Step::Busy };
    // Something under Brain/ already staged (a chat's `add -p`) would be swapped for the whole file by our `add` and
    // swept into our commit, and could not be told apart from ours to unstage afterwards: wait until the chat commits
    // it. When git cannot say, wait too.
    if !matches!(staged_under_brain(vault), Some(staged) if staged.is_empty()) {
        // A reset that failed after a refused commit leaves our own staging behind, which reads the same as a chat's:
        // nothing here can tell them apart, so a stall that lasts is said out loud (once) for Joe to look at.
        if STAGED_TICKS.fetch_add(1, Ordering::Relaxed) + 1 == STALLS_BEFORE_WARNING {
            log::warn!("brain vault sync: files under Brain/ have stayed staged for {STALLS_BEFORE_WARNING} ticks, so nothing is committed or pushed; if no chat is mid-commit, `git reset -- Brain/` in the vault clears it");
        }
        return Step::Busy;
    }
    STAGED_TICKS.store(0, Ordering::Relaxed);
    match git_retrying_index(vault, &["add", "--", "Brain/"], QUICK) {
        Some(o) if o.ok => {}
        Some(o) if o.err.contains("index.lock") => return Step::Busy,
        Some(o) => return Step::Failed(o.err),
        None => {
            warn_if_index_locked(vault, "git add");
            return Step::Failed("git add did not finish".into());
        }
    }
    // Nothing staged under Brain/ (a note that went back to its committed text) is not a failure.
    if git(vault, &["diff", "--cached", "--quiet", "--", "Brain/"], QUICK).is_some_and(|o| o.ok) {
        return Step::Nothing;
    }
    // A pathspec makes this `--only`: what another chat staged elsewhere is left staged. The vault's own hooks run
    // here (never `--no-verify`), so it gets the long timeout.
    let step = match git_retrying_index(vault, &["commit", "-m", SUBJECT, "--", "Brain/"], NET) {
        Some(o) if o.ok => return Step::Committed,
        Some(o) if o.err.contains("index.lock") => Step::Busy,
        Some(o) => Step::Failed(format!("{}{}", o.err, o.out)),
        None => {
            warn_if_index_locked(vault, "git commit");
            Step::Failed("git commit did not finish".into())
        }
    };
    // Nothing under Brain/ was staged before this run, so everything staged there now is ours: it must not wait in the
    // index for a chat's next plain `git commit` to sweep it up.
    let _ = git_retrying_index(vault, &["reset", "-q", "--", "Brain/"], QUICK);
    step
}

/// The paths under `Brain/` that are staged right now, None when git cannot say. Renames are not paired, so a moved
/// note lists both its old and its new path.
fn staged_under_brain(vault: &Path) -> Option<Vec<String>> {
    let out = git(vault, &["diff", "--cached", "--name-only", "--no-renames", "-z", "--", "Brain/"], QUICK).filter(|o| o.ok)?;
    Some(out.out.split('\0').filter(|p| !p.is_empty()).map(str::to_string).collect())
}

/// A git this module killed may have left `index.lock` behind, which git never cleans up and which stops every chat's
/// commit in the vault. Nothing here deletes it (it may be a live process's): the WARN says what to look at.
fn warn_if_index_locked(vault: &Path, what: &str) {
    if git_dir_of(vault).is_some_and(|d| d.join("index.lock").exists()) {
        log::warn!("brain vault sync: {what} timed out and .git/index.lock is still there; chats cannot commit in the vault until it is gone");
    }
}

fn has_upstream(vault: &Path) -> bool {
    git(vault, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], QUICK).is_some_and(|o| o.ok)
}

/// Whether a commit of ours is waiting to be pushed.
fn ours_unpushed(vault: &Path) -> bool {
    git(vault, &["log", "@{u}..HEAD", "--format=%s"], QUICK).is_some_and(|o| o.ok && o.out.lines().any(|l| l == SUBJECT))
}

fn rejected(err: &str) -> bool {
    ["[rejected]", "non-fast-forward", "fetch first", "Updates were rejected"].iter().any(|w| err.contains(w))
}

fn tail(text: &str) -> String {
    let t = text.trim();
    t.chars().rev().take(300).collect::<Vec<_>>().into_iter().rev().collect()
}

/// `git push <upstream remote> HEAD:<upstream branch>`: the checked-out branch to its own upstream and nothing else.
/// A bare `git push` would obey the vault's config (`push.default=matching`, a `remote.<name>.push` refspec, a
/// `remote.<name>.mirror` that force-updates every ref), and a refspec on the command line overrides those.
fn push(vault: &Path) -> Option<GitOut> {
    let refuse = |why: &str| Some(GitOut { ok: false, code: None, out: String::new(), err: why.to_string() });
    let branch = git(vault, &["symbolic-ref", "--short", "-q", "HEAD"], QUICK).filter(|o| o.ok)?.out.trim().to_string();
    let config = |key: &str| {
        git(vault, &["config", "--get", &format!("branch.{branch}.{key}")], QUICK).filter(|o| o.ok).map(|o| o.out.trim().to_string())
    };
    let (Some(remote), Some(merge)) = (config("remote"), config("merge")) else { return refuse("the branch has no upstream to push to") };
    // `.` is "this repo": an upstream that is a local branch is not a push target.
    // A name starting with `-` would be read by `git push` as an option.
    if remote.is_empty() || remote == "." || remote.starts_with('-') || !merge.starts_with("refs/heads/") {
        return refuse("the upstream is not a remote branch");
    }
    let refspec = format!("HEAD:{merge}");
    git(vault, &["push", &remote, &refspec], NET)
}

/// The absolute git dir of the vault, None when git cannot say.
fn git_dir_of(vault: &Path) -> Option<PathBuf> {
    git(vault, &["rev-parse", "--absolute-git-dir"], QUICK).filter(|o| o.ok).map(|o| PathBuf::from(o.out.trim()))
}

/// A push git refused because the remote moved: bring the remote's commits in with a MERGE, only when the tracked tree
/// is clean, and push once more.
///
/// A merge and not a rebase on purpose: `git rebase --abort` is a hard reset, so an edit a chat or a brain hook makes
/// to a tracked note while the rebase runs would be thrown away by the abort. `git merge --abort` is
/// `reset --merge`, which keeps working-tree changes the merge did not touch, and git itself refuses a merge that
/// would overwrite a locally modified file.
fn recover_rejected(vault: &Path, locks: &dyn Locks, key: &str, committed: bool) -> Outcome {
    let failed = |why| Outcome::Failed { committed, why };
    // Fetched before the lock is taken: a slow network must not hold up the chats' commits.
    match git(vault, &["fetch"], NET) {
        Some(o) if o.ok => {}
        Some(o) => return failed(Fail::Push(tail(&o.err))),
        None => return failed(Fail::Push("git fetch did not finish".into())),
    }
    {
        // Not `Busy`: a busy lock after a network push has to count as a failure, or a held lock turns into one
        // refused push a minute.
        let Some(_held) = hold(locks, key) else { return failed(Fail::Push("a chat holds the commit lock".into())) };
        // Staged and modified tracked files both count: a chat may be half way through staging.
        match git(vault, &["status", "--porcelain=v1", "--untracked-files=no"], QUICK) {
            Some(o) if o.ok && o.out.trim().is_empty() => {}
            Some(o) if o.ok => return failed(Fail::RejectedDirty),
            _ => return failed(Fail::Push("git status failed".into())),
        }
        // A conflict is found without touching the working tree at all (git 2.38+; an older git answers with another
        // code and falls through to the merge below, which aborts a conflict itself).
        if git(vault, &["merge-tree", "--write-tree", "--no-messages", "HEAD", "@{u}"], QUICK).is_some_and(|o| o.code == Some(1)) {
            return failed(Fail::RejectedNoMerge("the remote's notes conflict with ours".into()));
        }
        match git(vault, &["merge", "--no-edit", "-m", MERGE_SUBJECT, "@{u}"], NET) {
            Some(o) if o.ok => {}
            other => {
                // Only a merge that really stopped half way has anything to abort.
                if git_dir_of(vault).is_some_and(|d| d.join("MERGE_HEAD").exists()) {
                    // A write to a note the merge brought in makes git refuse the abort: that leaves the vault
                    // mid-merge (every later tick skips it), so it is said out loud.
                    if !git(vault, &["merge", "--abort"], QUICK).is_some_and(|o| o.ok) {
                        log::warn!("brain vault sync: the vault is left in the middle of a merge: git refused `merge --abort`");
                    }
                } else if other.is_none() {
                    warn_if_index_locked(vault, "git merge");
                }
                return failed(Fail::RejectedNoMerge(other.map(|o| tail(&format!("{}{}", o.err, o.out))).unwrap_or_else(|| "timed out".into())));
            }
        }
    }
    // The lock is free again before the network is used.
    match push(vault) {
        Some(o) if o.ok => Outcome::Done { committed, pushed: true },
        Some(o) => failed(Fail::Push(tail(&o.err))),
        None => failed(Fail::Push("git push did not finish".into())),
    }
}

/// One pass over the vault: commit `Brain/` when it changed and has been quiet for `quiet`, then push when a commit of
/// ours is waiting. `key` is the chats' lock key for the vault's git dir.
pub(crate) fn sync(vault: &Path, locks: &dyn Locks, key: &str, quiet: Duration) -> Outcome {
    sync_with(vault, locks, key, quiet, true)
}

/// [`sync`] that may be told not to touch the network. A push that keeps failing backs off, but the commit is local and
/// cheap: held back with the push it would leave notes uncommitted for half an hour, in a vault chats commit in too.
pub(crate) fn sync_with(vault: &Path, locks: &dyn Locks, key: &str, quiet: Duration, push_allowed: bool) -> Outcome {
    // `.git` in the vault itself: git run inside a vault that is only a folder of some parent repo would commit there.
    if !vault.join(".git").exists() || !vault.join(BRAIN_DIR).is_dir() {
        return Outcome::Skipped("the vault is not a git repo with a Brain folder");
    }
    let Some(git_dir) = git_dir_of(vault) else {
        return Outcome::Skipped("git cannot say where the vault's git dir is");
    };
    if mid_operation(&git_dir) {
        return Outcome::Skipped("the vault is in the middle of a merge or rebase");
    }
    if !git(vault, &["symbolic-ref", "-q", "HEAD"], QUICK).is_some_and(|o| o.ok) {
        return Outcome::Skipped("the vault has no branch checked out");
    }
    let mut committed = false;
    let Some(dirty) = brain_dirty(vault) else {
        return Outcome::Failed { committed, why: Fail::Commit("git status failed".into()) };
    };
    if !dirty.is_empty() {
        if !is_quiet(vault, &dirty, quiet) {
            return Outcome::Waiting;
        }
        match commit_brain(vault, locks, key) {
            Step::Committed => committed = true,
            Step::Nothing => {}
            Step::Busy => return Outcome::Busy,
            Step::Failed(why) => return Outcome::Failed { committed, why: Fail::Commit(tail(&why)) },
        }
    }
    if !push_allowed || !has_upstream(vault) {
        return if committed { Outcome::Done { committed, pushed: false } } else { Outcome::Idle };
    }
    if !ours_unpushed(vault) {
        return if committed { Outcome::Done { committed, pushed: false } } else { Outcome::Idle };
    }
    match push(vault) {
        Some(o) if o.ok => Outcome::Done { committed, pushed: true },
        Some(o) if rejected(&o.err) => recover_rejected(vault, locks, key, committed),
        Some(o) => Outcome::Failed { committed, why: Fail::Push(tail(&o.err)) },
        None => Outcome::Failed { committed, why: Fail::Push("git push did not finish".into()) },
    }
}

// ---- the sweep ----------------------------------------------------------------------------------------------------

/// Consecutive failures and when the next try may start: a push that keeps failing (offline, no access) is not retried
/// every minute.
static BACKOFF: Mutex<(u32, Option<Instant>)> = Mutex::new((0, None));
static RUNNING: AtomicBool = AtomicBool::new(false);
const FAILS_BEFORE_WARNING: u32 = 3;

fn backoff_for(fails: u32) -> Duration {
    Duration::from_secs(60u64.saturating_mul(1 << fails.min(5))).min(Duration::from_secs(30 * 60))
}

/// Failures in a row before Joe is told, once per outage.
const FAILS_BEFORE_CARD: u32 = 3;
/// Set once the card for the current outage is out; cleared by the next success.
static CARDED: AtomicBool = AtomicBool::new(false);
/// Set once the "no chat to show it in" WARN is out for the current outage; cleared with `CARDED` by the next success.
static NO_CHAT_WARNED: AtomicBool = AtomicBool::new(false);

/// Books the outcome. Returns the words for a card to Joe when this is the failure that makes an outage worth saying
/// out loud, at most once until a pass succeeds again.
fn note(outcome: &Outcome) -> Option<String> {
    let mut b = BACKOFF.lock().unwrap_or_else(|e| e.into_inner());
    let mut alert = None;
    match outcome {
        Outcome::Failed { why, .. } => {
            b.0 += 1;
            b.1 = Some(Instant::now() + backoff_for(b.0));
            // The release report groups WARN lines, so a vault that cannot be pushed shows up there.
            if b.0 == FAILS_BEFORE_WARNING {
                log::warn!("brain vault sync: failed {} times in a row, latest: {why:?}", b.0);
            } else {
                log::info!("brain vault sync: failed: {why:?}");
            }
            if b.0 >= FAILS_BEFORE_CARD && !CARDED.swap(true, Ordering::AcqRel) {
                alert = Some(outage_text(why));
            }
        }
        Outcome::Done { committed, pushed } => {
            *b = (0, None);
            CARDED.store(false, Ordering::Release);
            NO_CHAT_WARNED.store(false, Ordering::Release);
            log::info!("brain vault sync: committed={committed} pushed={pushed}");
        }
        Outcome::Idle => {
            *b = (0, None);
            CARDED.store(false, Ordering::Release);
            NO_CHAT_WARNED.store(false, Ordering::Release);
        }
        Outcome::Waiting | Outcome::Busy | Outcome::Skipped(_) => {}
    }
    drop(b);
    // A stall is its own way to be stuck, but it is the same outage to Joe: one card per outage, whichever came first.
    let stall = note_stall(outcome).filter(|_| !CARDED.swap(true, Ordering::AcqRel));
    alert.or(stall)
}

/// What Joe reads when the vault has stopped syncing: plain words, never git's own output (it can carry a remote's
/// address or a path).
fn outage_text(why: &Fail) -> String {
    let what = match why {
        Fail::Commit(_) => "Git refused to commit the brain's notes in the vault.",
        Fail::RejectedDirty => "The remote has newer notes, but the vault has changes that are not committed, so they were not merged.",
        Fail::RejectedNoMerge(_) => "The remote has newer notes that clash with the ones here, so they could not be merged.",
        Fail::Push(_) => "The vault could not be pushed (offline, no access, or the remote did not answer).",
    };
    format!(
        "The brain's notes have not been pushed after {FAILS_BEFORE_CARD} tries in a row. {what} The notes are still saved on this PC. The daemon keeps trying with longer pauses and will not ask again until a push works."
    )
}

/// Puts the outage in front of Joe. The Feed gets its row in a main chat's card log, and the live one he used last also
/// gets the question card. With no live main chat the row goes to the newest main chat there is, even a closed one, since
/// the Feed reads a chat's card log when it opens; with no main chat at all it stays in the log, which is where the
/// release report reads it, and the next failed tick tries again. True when Joe has a row or a card for it.
async fn tell_joe(state: &Arc<DaemonState>, text: String) -> bool {
    use crate::daemon::subchats::card_log::{self, Alert, AlertText};
    use crate::daemon::subchats::cards::{raise_card, CardOption, RaisedCard};
    let live = newest_main_chat(state);
    let Some(target) = live.clone().or_else(|| newest_main_chat_any(state)) else {
        // Once per outage: a stall retries every tick until a chat opens, and one WARN a minute would drown the report.
        if !NO_CHAT_WARNED.swap(true, Ordering::AcqRel) {
            log::warn!("brain vault sync: no main chat to tell about the outage");
        }
        return false;
    };
    // Already open (a restart, a second tick of the outage) is fine: it is the row Joe has.
    card_log::raise_alert(state, &target, None, Alert::Vault, AlertText { verdict: "Vault not syncing".into(), text: text.clone(), points: Vec::new() });
    // The row moves with the newest chat: the one it was in before no longer has a handle, so it comes down now.
    let earlier = OUTAGE_ROW.lock().unwrap_or_else(|e| e.into_inner()).replace(target.clone());
    if let Some(earlier) = earlier.filter(|e| *e != target) {
        card_log::settle_alerts(state, &earlier, None, &[Alert::Vault]);
    }
    let Some(display) = live else {
        // The row is all there is to show: no window is open to put a card in.
        return true;
    };
    let card = RaisedCard {
        kind: "brain_vault_sync",
        display_session_id: display,
        sub_id: None,
        header: "Vault not syncing".to_string(),
        question: text,
        options: vec![CardOption::new("Got it", "Dismiss. The daemon keeps trying.")],
        domain: Some("tooling"),
    };
    match raise_card(state, card).await {
        Ok(handle) => {
            // Answered, the card takes its Feed row with it (`CardHandle::answer`).
            handle.on_answer(|_| async {});
            true
        }
        Err(e) => {
            log::warn!("brain vault sync: the outage card could not be shown: {e}");
            true
        }
    }
}

/// The chat whose card log holds the open vault row, so the sync that ends the outage can take it down.
static OUTAGE_ROW: Mutex<Option<String>> = Mutex::new(None);

/// Takes the vault row down once a pass syncs again.
fn settle_outage(state: &Arc<DaemonState>) {
    use crate::daemon::subchats::card_log::{self, Alert};
    if let Some(parent) = OUTAGE_ROW.lock().unwrap_or_else(|e| e.into_inner()).take() {
        card_log::settle_alerts(state, &parent, None, &[Alert::Vault]);
    }
    // The first sync of a run also looks in every chat's log: a row left by an outage the last run never saw end
    // (the slot above is memory only) would stay open for good.
    if !BOOT_SWEPT.swap(true, Ordering::AcqRel) {
        card_log::settle_alerts_everywhere(state, &[Alert::Vault]);
    }
}

/// Set once the first successful sync of this run has looked for rows an earlier run left.
static BOOT_SWEPT: AtomicBool = AtomicBool::new(false);

/// The newest main chat in any state: the last place a vault row can go when none is live.
fn newest_main_chat_any(state: &DaemonState) -> Option<String> {
    let mode_on: std::collections::HashSet<String> = crate::sessions::chat_config::list_subchats_on().into_iter().collect();
    state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.subchat_of.is_none() && i.worker_of.is_none() && mode_on.contains(&i.session_id))
        .max_by(|a, b| {
            let key = |i: &crate::types::Instance| i.last_event_at.clone().unwrap_or_else(|| i.started_at.clone());
            key(a).cmp(&key(b))
        })
        .map(|i| i.session_id)
}

/// The open main chat with the latest event: the window Joe is most likely reading.
fn newest_main_chat(state: &DaemonState) -> Option<String> {
    state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.subchat_of.is_none() && i.worker_of.is_none() && crate::daemon::subchats::held::chat_live(state, &i.session_id))
        .max_by(|a, b| {
            let key = |i: &crate::types::Instance| i.last_event_at.clone().unwrap_or_else(|| i.started_at.clone());
            key(a).cmp(&key(b))
        })
        .map(|i| i.session_id)
}

/// Ticks in a row that could neither commit nor skip for a plain reason (a lock a chat holds, an index another process
/// holds, a merge or rebase left open). A stuck repo stays quiet otherwise: the sync does nothing every minute.
static STALLED: AtomicU32 = AtomicU32::new(0);
/// Consecutive runs that found something staged under `Brain/`.
static STAGED_TICKS: AtomicU32 = AtomicU32::new(0);
const STALLS_BEFORE_WARNING: u32 = 5;

/// Ticks in a row that did nothing before Joe is told (one tick is about a minute, so about half an hour). Longer than
/// the WARN: a chat that commits in the vault holds the lock for a moment, and a review writes notes for a while.
const STALLS_BEFORE_CARD: u32 = 30;

/// Counts the ticks that could neither commit nor push for a plain reason. Returns the words for a card to Joe on the
/// tick that makes the stall long enough to say out loud; the caller owns the once-per-outage flag.
fn note_stall(outcome: &Outcome) -> Option<String> {
    // `Waiting` is notes written a moment ago: it only counts as a stall when it never ends (a note rewritten every
    // minute), so it has no WARN of its own.
    let stalled = match outcome {
        Outcome::Busy => Some(("a lock or the index is held".to_string(), true)),
        Outcome::Skipped(why) => Some(((*why).to_string(), true)),
        Outcome::Waiting => Some(("notes are being written every minute".to_string(), false)),
        _ => None,
    };
    let Some((why, warn)) = stalled else {
        STALLED.store(0, Ordering::Relaxed);
        return None;
    };
    let ticks = STALLED.fetch_add(1, Ordering::Relaxed) + 1;
    // `==`: one WARN per stall, not one a minute.
    if warn && ticks == STALLS_BEFORE_WARNING {
        log::warn!("brain vault sync: stalled for {STALLS_BEFORE_WARNING} ticks in a row: {why}");
    }
    (ticks >= STALLS_BEFORE_CARD).then(|| stall_text(&why))
}

/// What Joe reads when the vault has been stuck for a long time without a failure: the reason is one of this module's
/// own fixed phrases, never git's output.
fn stall_text(why: &str) -> String {
    format!(
        "The brain's notes have not been committed or pushed for a long time ({STALLS_BEFORE_CARD} checks in a row): {why}. The notes are still saved on this PC. The daemon keeps trying every minute and will not ask again until the vault syncs."
    )
}

fn backing_off() -> bool {
    BACKOFF.lock().unwrap_or_else(|e| e.into_inner()).1.is_some_and(|t| Instant::now() < t)
}

/// [`sync_with`] for the vault at `vault`, off the runtime's threads.
pub(crate) async fn run_once(state: &Arc<DaemonState>, vault: PathBuf, quiet: Duration, push_allowed: bool) -> Outcome {
    let Some(key) = crate::daemon::hooks_server::commit_lock::git_dir_key(vault.clone()).await else {
        return Outcome::Skipped("git cannot say where the vault's git dir is");
    };
    let state = state.clone();
    tokio::task::spawn_blocking(move || sync_with(&vault, state.as_ref(), &key, quiet, push_allowed))
        .await
        .unwrap_or(Outcome::Failed { committed: false, why: Fail::Commit("the sync task panicked".into()) })
}

/// The 60 s watchdog tick's hook. Returns at once: the git work runs in a task, one at a time.
pub async fn sweep(state: &Arc<DaemonState>) {
    if !wanted(&state.settings.snapshot()) {
        return;
    }
    let Some(vault) = crate::people::vault_dir() else { return };
    sweep_in(state, vault, QUIET);
}

/// A session review just wrote its notes: commit them now instead of at the next tick, so a crash or a chat's
/// `git reset` cannot lose a review's worth of notes. The review's notes are all written by then, so no quiet period.
/// The push waits for the sweep.
pub(crate) fn after_review(state: &Arc<DaemonState>) {
    if !wanted(&state.settings.snapshot()) {
        return;
    }
    let Some(vault) = crate::people::vault_dir() else { return };
    start(state, vault, Duration::ZERO, false);
}

pub(crate) fn sweep_in(state: &Arc<DaemonState>, vault: PathBuf, quiet: Duration) {
    // A push that is backing off still lets the commit through: only the network waits.
    start(state, vault, quiet, !backing_off());
}

fn start(state: &Arc<DaemonState>, vault: PathBuf, quiet: Duration, push_allowed: bool) {
    if RUNNING.swap(true, Ordering::AcqRel) {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        // The flag is freed even if the task is dropped.
        struct Running;
        impl Drop for Running {
            fn drop(&mut self) {
                RUNNING.store(false, Ordering::Release);
            }
        }
        let _running = Running;
        let outcome = run_once(&state, vault, quiet, push_allowed).await;
        // A pass that never tried the network says nothing about the push: it must not end an outage or count as one
        // more failure of it. Only a commit that failed is booked.
        let booked = push_allowed || matches!(outcome, Outcome::Failed { why: Fail::Commit(_), .. });
        let alert = if booked { note(&outcome) } else { None };
        // The outage is over exactly when `note` clears its once-per-outage flag.
        if booked && matches!(outcome, Outcome::Done { .. } | Outcome::Idle) {
            settle_outage(&state);
        }
        if let Some(text) = alert {
            // With no main chat at all nothing was drawn, so the outage is unsaid: the next failure tries again.
            if !tell_joe(&state, text).await {
                CARDED.store(false, Ordering::Release);
            }
        }
    });
}

#[cfg(test)]
#[path = "vault_commit_tests.rs"]
mod tests;
