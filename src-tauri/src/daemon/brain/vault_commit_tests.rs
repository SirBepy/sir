//! Temp repos only: a work repo with a bare remote beside it. Nothing here touches the real vault.

use super::*;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::types::Settings;
use serde_json::json;
use std::fs;
use tempfile::TempDir;

const NOW: Duration = Duration::ZERO;

fn plain(dir: &Path, args: &[&str]) -> String {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(dir).args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    let out = cmd.output().expect("git runs");
    assert!(out.status.success(), "git {args:?} failed: {}", String::from_utf8_lossy(&out.stderr));
    String::from_utf8_lossy(&out.stdout).trim().to_string()
}

fn identify(dir: &Path) {
    plain(dir, &["config", "user.name", "Test"]);
    plain(dir, &["config", "user.email", "test@example.invalid"]);
    plain(dir, &["config", "commit.gpgsign", "false"]);
    plain(dir, &["config", "core.autocrlf", "false"]);
}

struct Rig {
    remote: TempDir,
    work: TempDir,
    state: Arc<DaemonState>,
}

impl Rig {
    fn path(&self) -> &Path {
        self.work.path()
    }
    fn write(&self, rel: &str, text: &str) {
        let p = self.path().join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, text).unwrap();
    }
    /// A commit a chat made: another subject, not ours.
    fn chat_commit(&self, file: &str) {
        self.write(file, "chat work");
        plain(self.path(), &["add", "--", file]);
        plain(self.path(), &["commit", "-m", "FEAT: chat work", "--", file]);
    }
    fn key(&self) -> String {
        format!("git:{}", crate::daemon::subchats::git::path_key(&plain(self.path(), &["rev-parse", "--absolute-git-dir"])))
    }
    fn sync(&self, quiet: Duration) -> Outcome {
        sync(self.path(), self.state.as_ref(), &self.key(), quiet)
    }
    fn remote_log(&self) -> String {
        plain(self.remote.path(), &["log", "main", "--format=%s"])
    }
    /// Another machine pushes a commit the work repo has not seen.
    fn push_from_elsewhere(&self) {
        let other = tempfile::tempdir().unwrap();
        plain(other.path(), &["clone", "-b", "main", self.remote.path().to_str().unwrap(), "."]);
        identify(other.path());
        fs::write(other.path().join("elsewhere.txt"), "x").unwrap();
        plain(other.path(), &["add", "elsewhere.txt"]);
        plain(other.path(), &["commit", "-m", "FEAT: from the other PC"]);
        plain(other.path(), &["push"]);
    }
}

fn state() -> Arc<DaemonState> {
    DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
}

fn rig() -> Rig {
    let remote = tempfile::tempdir().unwrap();
    plain(remote.path(), &["init", "--bare", "-b", "main"]);
    let work = tempfile::tempdir().unwrap();
    plain(work.path(), &["init", "-b", "main"]);
    identify(work.path());
    let rig = Rig { remote, work, state: state() };
    rig.write("README.md", "readme");
    rig.write("Brain/first.md", "first");
    plain(rig.path(), &["add", "."]);
    plain(rig.path(), &["commit", "-m", "init"]);
    plain(rig.path(), &["remote", "add", "origin", rig.remote.path().to_str().unwrap()]);
    plain(rig.path(), &["push", "-u", "origin", "main"]);
    rig
}

#[tokio::test]
async fn only_brain_is_committed_and_what_a_chat_staged_stays_staged() {
    let rig = rig();
    rig.write("staged.txt", "a chat staged this");
    plain(rig.path(), &["add", "staged.txt"]);
    rig.write("README.md", "a chat is editing this");
    rig.write("Brain/a/new.md", "a note");
    rig.write("Brain/first.md", "first, edited");

    assert_eq!(rig.sync(NOW), Outcome::Done { committed: true, pushed: true });

    let committed = plain(rig.path(), &["show", "--name-only", "--format=", "HEAD"]);
    let mut files: Vec<&str> = committed.lines().collect();
    files.sort_unstable();
    assert_eq!(files, vec!["Brain/a/new.md", "Brain/first.md"], "nothing but Brain/ is in the commit");
    assert_eq!(plain(rig.path(), &["log", "-1", "--format=%s"]), SUBJECT);
    assert_eq!(plain(rig.path(), &["diff", "--cached", "--name-only"]), "staged.txt", "the chat's staged file stays staged");
    // `plain` trims the output, which eats the status column's leading space.
    assert!(plain(rig.path(), &["status", "--porcelain"]).contains("M README.md"), "a tracked edit elsewhere stays modified");
}

#[tokio::test]
async fn the_lock_key_is_the_one_a_chats_own_commit_takes() {
    let rig = rig();
    let from_vault = crate::daemon::hooks_server::commit_lock::git_dir_key(rig.path().to_path_buf()).await.unwrap();
    let dir = rig.path().to_str().unwrap();
    let from_chat = crate::daemon::hooks_server::commit_lock::lock_key("some-project", Some(dir), "git commit -m x").await;
    let from_chat_dash_c = crate::daemon::hooks_server::commit_lock::lock_key("some-project", None, &format!("git -C {dir} commit -m x")).await;
    assert_eq!(from_vault, from_chat);
    assert_eq!(from_vault, from_chat_dash_c);
    assert_eq!(from_vault, rig.key(), "the key the other tests lock under is the same");
}

#[tokio::test]
async fn a_chat_holding_the_lock_makes_the_commit_wait_and_the_lock_is_freed_after() {
    let rig = rig();
    rig.write("Brain/new.md", "a note");
    let key = crate::daemon::hooks_server::commit_lock::git_dir_key(rig.path().to_path_buf()).await.unwrap();
    assert!(rig.state.try_acquire_commit_lock(&key, "sess-chat"));
    let head = plain(rig.path(), &["rev-parse", "HEAD"]);

    assert_eq!(sync(rig.path(), rig.state.as_ref(), &key, NOW), Outcome::Busy);
    assert_eq!(plain(rig.path(), &["rev-parse", "HEAD"]), head, "nothing was committed behind the chat");
    assert!(plain(rig.path(), &["status", "--porcelain"]).contains("Brain/new.md"));

    rig.state.release_commit_lock(&key, "sess-chat");
    assert_eq!(sync(rig.path(), rig.state.as_ref(), &key, NOW), Outcome::Done { committed: true, pushed: true });
    assert!(rig.state.try_acquire_commit_lock(&key, "sess-chat"), "the daemon gave the lock back");
}

#[tokio::test]
async fn a_refused_commit_leaves_the_notes_alone_and_frees_the_lock() {
    let rig = rig();
    // A pre-commit hook that refuses: the commit runs hooks (never --no-verify) and a failure is a failure.
    let hook = rig.path().join(".git/hooks/pre-commit");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    rig.write("Brain/new.md", "a note");

    let out = rig.sync(NOW);
    assert!(matches!(out, Outcome::Failed { committed: false, why: Fail::Commit(_) }), "{out:?}");
    assert!(plain(rig.path(), &["status", "--porcelain", "--untracked-files=all"]).contains("Brain/new.md"));
    assert_eq!(plain(rig.path(), &["diff", "--cached", "--name-only"]), "", "what the failed run staged is unstaged again");
    assert!(rig.state.try_acquire_commit_lock(&rig.key(), "sess-chat"), "an early return still frees the lock");
}

#[tokio::test]
async fn a_dirty_tree_after_a_rejected_push_is_not_merged_into() {
    let rig = rig();
    rig.push_from_elsewhere();
    rig.write("Brain/new.md", "a note");
    rig.write("README.md", "a chat is editing this");
    let before = plain(rig.path(), &["rev-parse", "HEAD"]);

    let out = rig.sync(NOW);
    assert!(matches!(out, Outcome::Failed { committed: true, why: Fail::RejectedDirty }), "{out:?}");

    let after = plain(rig.path(), &["rev-parse", "HEAD"]);
    assert_eq!(plain(rig.path(), &["rev-parse", "HEAD~1"]), before, "our commit sits on the old base: nothing was merged or rebased");
    assert_ne!(after, before);
    assert!(plain(rig.path(), &["status", "--porcelain"]).contains("M README.md"), "the chat's edit is still there");
    assert!(!rig.path().join(".git/MERGE_HEAD").exists() && !rig.path().join(".git/rebase-merge").exists());
    assert!(!rig.remote_log().contains(SUBJECT), "nothing reached the remote");
    assert!(rig.state.try_acquire_commit_lock(&rig.key(), "sess-chat"), "the lock is free");
}

#[tokio::test]
async fn a_staged_file_also_counts_as_a_dirty_tree() {
    let rig = rig();
    rig.push_from_elsewhere();
    rig.write("staged.txt", "half way through a commit");
    plain(rig.path(), &["add", "staged.txt"]);
    rig.write("Brain/new.md", "a note");

    let out = rig.sync(NOW);
    assert!(matches!(out, Outcome::Failed { committed: true, why: Fail::RejectedDirty }), "{out:?}");
    assert_eq!(plain(rig.path(), &["diff", "--cached", "--name-only"]), "staged.txt");
}

#[tokio::test]
async fn a_rejected_push_of_a_clean_tree_is_merged_and_pushed() {
    let rig = rig();
    rig.push_from_elsewhere();
    rig.write("Brain/new.md", "a note");

    assert_eq!(rig.sync(NOW), Outcome::Done { committed: true, pushed: true });
    let log = rig.remote_log();
    assert!(log.contains(SUBJECT) && log.contains("FEAT: from the other PC"), "{log}");
    assert_eq!(plain(rig.path(), &["rev-parse", "HEAD"]), plain(rig.remote.path(), &["rev-parse", "main"]));
}

#[tokio::test]
async fn a_conflicting_merge_is_aborted_and_nothing_is_lost() {
    let rig = rig();
    // The other PC and this one edit the same note.
    let other = tempfile::tempdir().unwrap();
    plain(other.path(), &["clone", "-b", "main", rig.remote.path().to_str().unwrap(), "."]);
    identify(other.path());
    fs::write(other.path().join("Brain/first.md"), "theirs").unwrap();
    plain(other.path(), &["commit", "-am", "FEAT: theirs"]);
    plain(other.path(), &["push"]);
    rig.write("Brain/first.md", "ours");

    let out = rig.sync(NOW);
    assert!(matches!(out, Outcome::Failed { committed: true, why: Fail::RejectedNoMerge(_) }), "{out:?}");
    assert!(!rig.path().join(".git/MERGE_HEAD").exists(), "aborted");
    assert!(plain(rig.path(), &["status", "--porcelain"]).is_empty(), "the tree is clean again, no conflict markers left");
    assert!(rig.state.try_acquire_commit_lock(&rig.key(), "sess-chat"), "the lock is free");
    assert_eq!(fs::read_to_string(rig.path().join("Brain/first.md")).unwrap(), "ours");
    assert_eq!(plain(rig.path(), &["log", "-1", "--format=%s"]), SUBJECT);
}

#[tokio::test]
async fn a_push_that_moves_the_chats_commits_too_is_what_joe_decided() {
    let rig = rig();
    rig.chat_commit("chat.txt");
    rig.write("Brain/new.md", "a note");

    assert_eq!(rig.sync(NOW), Outcome::Done { committed: true, pushed: true });
    let log = rig.remote_log();
    assert!(log.contains("FEAT: chat work") && log.contains(SUBJECT), "{log}");
}

#[tokio::test]
async fn the_chats_commits_alone_are_never_pushed() {
    let rig = rig();
    rig.chat_commit("chat.txt");
    let remote_before = plain(rig.remote.path(), &["rev-parse", "main"]);

    assert_eq!(rig.sync(NOW), Outcome::Idle);
    assert_eq!(plain(rig.remote.path(), &["rev-parse", "main"]), remote_before);
}

#[tokio::test]
async fn an_unpushed_commit_of_ours_from_an_earlier_run_is_pushed_with_a_clean_tree() {
    let rig = rig();
    rig.write("Brain/new.md", "a note");
    plain(rig.path(), &["add", "--", "Brain/"]);
    plain(rig.path(), &["commit", "-m", SUBJECT, "--", "Brain/"]);

    assert_eq!(rig.sync(NOW), Outcome::Done { committed: false, pushed: true });
    assert!(rig.remote_log().contains(SUBJECT));
}

#[tokio::test]
async fn notes_written_a_moment_ago_wait() {
    let rig = rig();
    rig.write("Brain/new.md", "a note");
    let head = plain(rig.path(), &["rev-parse", "HEAD"]);

    assert_eq!(rig.sync(Duration::from_secs(3600)), Outcome::Waiting);
    assert_eq!(plain(rig.path(), &["rev-parse", "HEAD"]), head);
}

#[tokio::test]
async fn with_no_upstream_it_commits_and_does_not_push() {
    let rig = rig();
    plain(rig.path(), &["remote", "remove", "origin"]);
    rig.write("Brain/new.md", "a note");

    assert_eq!(rig.sync(NOW), Outcome::Done { committed: true, pushed: false });
}

#[tokio::test]
async fn a_vault_that_is_not_its_own_repo_is_left_alone() {
    let rig = rig();
    // A Brain folder inside a parent repo's subfolder: git would happily commit it into the parent.
    rig.write("sub/Brain/new.md", "a note");
    let head = plain(rig.path(), &["rev-parse", "HEAD"]);
    let out = sync(&rig.path().join("sub"), rig.state.as_ref(), "k", NOW);
    assert!(matches!(out, Outcome::Skipped(_)), "{out:?}");
    assert_eq!(plain(rig.path(), &["rev-parse", "HEAD"]), head);

    let bare = tempfile::tempdir().unwrap();
    fs::create_dir_all(bare.path().join("Brain")).unwrap();
    assert!(matches!(sync(bare.path(), rig.state.as_ref(), "k", NOW), Outcome::Skipped(_)));
}

#[tokio::test]
async fn a_merge_or_a_detached_head_is_not_committed_into() {
    let rig = rig();
    rig.write("Brain/new.md", "a note");
    fs::write(rig.path().join(".git/MERGE_HEAD"), plain(rig.path(), &["rev-parse", "HEAD"])).unwrap();
    assert!(matches!(rig.sync(NOW), Outcome::Skipped(_)));
    fs::remove_file(rig.path().join(".git/MERGE_HEAD")).unwrap();

    plain(rig.path(), &["checkout", "--detach"]);
    assert!(matches!(rig.sync(NOW), Outcome::Skipped(_)));
    assert!(plain(rig.path(), &["status", "--porcelain", "--untracked-files=all"]).contains("Brain/new.md"), "left as it was");
}

#[test]
fn every_git_call_is_made_without_a_prompt() {
    let cmd = git_command(Path::new("."), &["push"]);
    let envs: Vec<(String, Option<String>)> =
        cmd.get_envs().map(|(k, v)| (k.to_string_lossy().into_owned(), v.map(|v| v.to_string_lossy().into_owned()))).collect();
    let has = |k: &str, v: &str| envs.iter().any(|(ek, ev)| ek == k && ev.as_deref() == Some(v));
    assert!(has("GIT_TERMINAL_PROMPT", "0"), "{envs:?}");
    assert!(has("GCM_INTERACTIVE", "never"), "{envs:?}");
    assert!(has("SSH_ASKPASS_REQUIRE", "never"), "an ssh remote must not open a passphrase window: {envs:?}");
    let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
    assert!(args.windows(2).any(|w| w == ["-c", "credential.interactive=never"]), "{args:?}");
}

#[test]
fn it_is_off_until_both_switches_are_on() {
    let mut s = Settings::default();
    assert!(!wanted(&s));
    s.extra.insert(crate::daemon::brain::SETTING_KEY.into(), json!(true));
    assert!(!wanted(&s), "the brain alone does not push the vault");
    s.extra.insert(SETTING_KEY.into(), json!(true));
    assert!(wanted(&s));
    s.extra.remove(crate::daemon::brain::SETTING_KEY);
    assert!(!wanted(&s), "the sync alone, with the brain off, does nothing");
}

#[tokio::test]
async fn a_chat_holding_the_lock_after_a_refused_push_counts_as_a_failure_not_a_wait() {
    // A held lock must back the sync off like any failure, or a refused push is repeated every minute.
    let rig = rig();
    rig.push_from_elsewhere();
    rig.write("Brain/new.md", "a note");
    // The commit step takes and frees the lock; the chat takes it right after, as the push is refused.
    plain(rig.path(), &["add", "--", "Brain/"]);
    plain(rig.path(), &["commit", "-m", SUBJECT, "--", "Brain/"]);
    assert!(rig.state.try_acquire_commit_lock(&rig.key(), "sess-chat"));

    let out = rig.sync(NOW);
    assert!(matches!(out, Outcome::Failed { committed: false, why: Fail::Push(_) }), "{out:?}");
    assert!(!rig.remote_log().contains(SUBJECT));
}

#[tokio::test]
async fn a_push_refspec_in_the_vaults_config_cannot_redirect_it() {
    // `remote.<name>.push` would make a bare `git push` write somewhere else (or everywhere): the push names its
    // branch itself.
    let rig = rig();
    plain(rig.path(), &["config", "remote.origin.push", "refs/heads/main:refs/heads/hijack"]);
    plain(rig.path(), &["branch", "side"]);
    rig.write("Brain/new.md", "a note");

    assert_eq!(rig.sync(NOW), Outcome::Done { committed: true, pushed: true });
    let branches = plain(rig.remote.path(), &["branch", "--format=%(refname:short)"]);
    assert_eq!(branches, "main", "only the upstream branch exists on the remote: {branches}");
    assert!(rig.remote_log().contains(SUBJECT));
}

#[tokio::test]
async fn a_note_a_chat_staged_under_brain_makes_the_sync_wait_and_stays_staged() {
    // `add -- Brain/` would swap a chat's partial staging for the whole file and commit it under our subject.
    let rig = rig();
    rig.write("Brain/first.md", "a chat staged this edit");
    plain(rig.path(), &["add", "Brain/first.md"]);
    rig.write("Brain/new.md", "a note");

    assert_eq!(rig.sync(NOW), Outcome::Busy);
    assert_eq!(plain(rig.path(), &["diff", "--cached", "--name-only"]), "Brain/first.md", "the chat's staging stays");
    assert!(!plain(rig.path(), &["log", "--format=%s"]).contains(SUBJECT), "nothing was committed");
}

#[tokio::test]
async fn a_refused_commit_unstages_a_moved_note_on_both_sides() {
    // `git diff --cached` pairs a rename into one path by default: the old path's deletion must not stay staged.
    let rig = rig();
    rig.write("Brain/old.md", "a long enough note body to be paired as a rename");
    plain(rig.path(), &["add", "Brain/old.md"]);
    plain(rig.path(), &["commit", "-q", "-m", "chat: old note"]);
    let hook = rig.path().join(".git/hooks/pre-commit");
    fs::create_dir_all(hook.parent().unwrap()).unwrap();
    fs::write(&hook, "#!/bin/sh\nexit 1\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&hook, fs::Permissions::from_mode(0o755)).unwrap();
    }
    fs::rename(rig.path().join("Brain/old.md"), rig.path().join("Brain/moved.md")).unwrap();

    assert!(matches!(rig.sync(NOW), Outcome::Failed { why: Fail::Commit(_), .. }));
    assert_eq!(plain(rig.path(), &["diff", "--cached", "--name-only"]), "", "neither side of the move stays staged");
}

#[test]
fn a_failing_push_backs_off_and_is_capped() {
    assert_eq!(backoff_for(1), Duration::from_secs(120));
    assert_eq!(backoff_for(3), Duration::from_secs(480));
    assert_eq!(backoff_for(40), Duration::from_secs(30 * 60));
}

/// Finding 4 of the Phase 3 review: the only trace of a vault that cannot be pushed was one log line. Joe is told once
/// per outage, after the third failure in a row, in plain words that leave git's own output out.
#[test]
fn a_push_that_keeps_failing_is_said_to_joe_once_per_outage() {
    let _one = NOTE_STATE.lock().unwrap_or_else(|e| e.into_inner());
    reset_outage();
    let fail = || Outcome::Failed { committed: false, why: Fail::Push("fatal: unable to access 'https://token@example.invalid/vault.git/'".into()) };
    assert_eq!(note(&fail()), None);
    assert_eq!(note(&fail()), None);
    let text = note(&fail()).expect("the third failure in a row is said out loud");
    assert!(text.contains("could not be pushed") && text.contains("still saved on this PC"), "{text}");
    assert!(!text.contains("token") && !text.contains("example.invalid") && !text.contains("fatal"), "git's own words stay out of the card: {text}");
    assert_eq!(note(&fail()), None, "the same outage is not said twice");
    assert_eq!(note(&fail()), None);
    // A push that works ends the outage: the next one is news again.
    assert_eq!(note(&Outcome::Done { committed: false, pushed: true }), None);
    assert_eq!(note(&fail()), None);
    assert_eq!(note(&fail()), None);
    assert!(note(&fail()).is_some(), "a new outage gets its own card");
    reset_outage();
}

/// `note` reads and writes process-wide counters, so the tests that call it take turns.
static NOTE_STATE: Mutex<()> = Mutex::new(());

fn reset_outage() {
    *BACKOFF.lock().unwrap_or_else(|e| e.into_inner()) = (0, None);
    CARDED.store(false, Ordering::Release);
    STALLED.store(0, Ordering::Relaxed);
    NO_CHAT_WARNED.store(false, Ordering::Release);
}

/// N5 of the Phase 3 re-review: a vault left mid-merge, with no branch, or with a chat's staging only ever got a log
/// line, so the notes stayed unpushed with nothing for Joe to see. A stall that lasts raises the same card, once.
#[test]
fn a_stall_that_lasts_is_said_to_joe_once_per_outage() {
    let _one = NOTE_STATE.lock().unwrap_or_else(|e| e.into_inner());
    for outcome in [
        || Outcome::Skipped("the vault is in the middle of a merge or rebase"),
        || Outcome::Skipped("the vault has no branch checked out"),
        || Outcome::Busy,
        || Outcome::Waiting,
    ] {
        reset_outage();
        for tick in 1..STALLS_BEFORE_CARD {
            assert_eq!(note(&outcome()), None, "tick {tick} is too early to say anything");
        }
        let text = note(&outcome()).expect("a stall of about half an hour is said out loud");
        assert!(text.contains("not been committed or pushed") && text.contains("still saved on this PC"), "{text}");
        assert!(!text.contains("fatal") && !text.contains("http"), "git's own words stay out of the card: {text}");
        assert_eq!(note(&outcome()), None, "the same outage is not said twice");
        assert_eq!(note(&outcome()), None);
        // A sync that works ends it: the next stall is news again.
        assert_eq!(note(&Outcome::Idle), None);
        for _ in 1..STALLS_BEFORE_CARD {
            assert_eq!(note(&outcome()), None);
        }
        assert!(note(&outcome()).is_some(), "a new stall gets its own card");
    }
    reset_outage();
}

/// A tick that did something in between starts the count again, and a stall that follows a push failure's card does
/// not draw a second one for the same outage.
#[test]
fn short_stalls_and_a_stall_after_a_failure_card_say_nothing() {
    let _one = NOTE_STATE.lock().unwrap_or_else(|e| e.into_inner());
    reset_outage();
    for _ in 0..STALLS_BEFORE_CARD - 1 {
        assert_eq!(note(&Outcome::Busy), None);
    }
    assert_eq!(note(&Outcome::Done { committed: true, pushed: false }), None, "a commit that went through breaks the run");
    for _ in 0..STALLS_BEFORE_CARD - 1 {
        assert_eq!(note(&Outcome::Busy), None);
    }
    reset_outage();
    let fail = || Outcome::Failed { committed: false, why: Fail::Push("x".into()) };
    assert_eq!(note(&fail()), None);
    assert_eq!(note(&fail()), None);
    assert!(note(&fail()).is_some(), "the failure outage is carded");
    for _ in 0..STALLS_BEFORE_CARD + 5 {
        assert_eq!(note(&Outcome::Skipped("the vault has no branch checked out")), None, "one card per outage, whichever came first");
    }
    reset_outage();
}

/// The card lands in the open main chat with the latest event, never in a sub's or an ended chat's window.
#[tokio::test]
async fn the_outage_card_is_raised_in_the_main_chat_joe_used_last() {
    let st = state();
    for (id, at) in [("older", "2026-12-15T01:00:00Z"), ("newer", "2026-12-15T05:00:00Z"), ("newest-but-a-sub", "2026-12-15T09:00:00Z"), ("newest-but-ended", "2026-12-15T08:00:00Z")] {
        st.registry.upsert_interactive(id, Path::new("."), "proj", at);
    }
    st.registry.set_subchat_of("newest-but-a-sub", Some("older".into()));
    st.registry.mark_ended("newest-but-ended", crate::types::EndReason::Moved, "2026-12-15T09:30:00Z");
    assert_eq!(newest_main_chat(&st).as_deref(), Some("newer"));

    tell_joe(&st, outage_text(&Fail::Push("x".into()))).await;
    let card = st.list_prompts().await.into_iter().find(|p| p["payload"]["card_kind"] == "brain_vault_sync").expect("a card was raised");
    assert_eq!(card["payload"]["display_session_id"], "newer");
    assert!(card["payload"]["questions"][0]["question"].as_str().unwrap().contains("could not be pushed"));
}

/// An outage that starts with no open main chat is not lost: `tell_joe` says the card was not shown, so the caller
/// frees the once-per-outage flag and the next failure tries again.
#[tokio::test]
async fn an_outage_card_with_no_chat_to_show_it_in_reports_that_it_was_not_shown() {
    let st = state();
    assert!(!tell_joe(&st, outage_text(&Fail::Push("x".into()))).await);
    st.registry.upsert_interactive("only", Path::new("."), "proj", "2026-12-15T01:00:00Z");
    assert!(tell_joe(&st, outage_text(&Fail::Push("x".into()))).await);
}

/// Feed contract R3: an outage with no live main chat still leaves a Feed row (in the newest main chat there
/// is, even a closed one), and the first pass that syncs again takes it down.
#[tokio::test]
async fn alert_sources_leave_a_card_vault_with_no_live_main_chat() {
    use crate::daemon::subchats::card_log::{self, Alert};
    let _data = crate::daemon::subchats::TempDataDir::new();
    let st = state();
    let open = |chat: &str| -> Vec<card_log::CardEntry> {
        card_log::read(chat).into_iter().filter(|e| e.alert.as_deref() == Some(Alert::Vault.slug()) && !e.retracted).collect()
    };
    // No main chat at all: nothing to write the row in, so the caller is told and tries again.
    assert!(!tell_joe(&st, outage_text(&Fail::Push("x".into()))).await);
    // A main chat that is closed: the row is written there and no card is raised (no window to show it in).
    st.registry.upsert_interactive("closed-main", Path::new("."), "proj", "2026-12-15T01:00:00Z");
    crate::sessions::chat_config::set_subchats_on("closed-main", true);
    st.registry.mark_ended("closed-main", crate::types::EndReason::Moved, "2026-12-15T02:00:00Z");
    assert!(tell_joe(&st, outage_text(&Fail::Push("x".into()))).await, "a row is something to show");
    let rows = open("closed-main");
    assert_eq!(rows.len(), 1, "{rows:?}");
    assert!(rows[0].by_app && rows[0].kind == card_log::KIND_BLOCKER && rows[0].sub_id.is_none());
    assert!(rows[0].text.contains("could not be pushed"), "{}", rows[0].text);
    assert!(st.list_prompts().await.is_empty(), "no live window, so no card");
    // The next tick of the same outage adds nothing.
    tell_joe(&st, outage_text(&Fail::Push("x".into()))).await;
    assert_eq!(open("closed-main").len(), 1);
    // The vault syncs again: the row is retracted.
    settle_outage(&st);
    assert!(open("closed-main").is_empty());
    assert!(card_log::read("closed-main").iter().any(|e| e.alert.as_deref() == Some("vault") && e.retracted));
    reset_outage();
}

/// A row an earlier run left (its in-memory handle is gone) is found by the first successful sync of this run, and
/// the row moves with the newest chat instead of being left in an older one.
#[tokio::test]
async fn alert_sources_leave_a_card_vault_row_of_an_earlier_run_is_taken_down() {
    use crate::daemon::subchats::card_log::{self, Alert};
    let _data = crate::daemon::subchats::TempDataDir::new();
    let st = state();
    let open = |chat: &str| card_log::read(chat).into_iter().filter(|e| e.alert.as_deref() == Some(Alert::Vault.slug()) && !e.retracted).count();
    st.registry.upsert_interactive("old-main", Path::new("."), "proj", "2026-12-15T01:00:00Z");
    crate::sessions::chat_config::set_subchats_on("old-main", true);
    assert!(tell_joe(&st, outage_text(&Fail::Push("x".into()))).await);
    assert_eq!(open("old-main"), 1);
    // A newer chat opens and the outage goes on: the row follows it, one row only.
    st.registry.upsert_interactive("new-main", Path::new("."), "proj", "2026-12-15T05:00:00Z");
    crate::sessions::chat_config::set_subchats_on("new-main", true);
    tell_joe(&st, outage_text(&Fail::Push("x".into()))).await;
    assert_eq!((open("old-main"), open("new-main")), (0, 1));
    // The daemon restarts: the slot is empty and the boot sweep has not run yet.
    *OUTAGE_ROW.lock().unwrap() = None;
    BOOT_SWEPT.store(false, Ordering::Release);
    settle_outage(&st);
    assert_eq!(open("new-main"), 0, "the first sync of a run finds the row an earlier run left");
    reset_outage();
}

/// The push backs off for up to half an hour, but a note that is written meanwhile is still committed.
#[tokio::test]
async fn a_push_that_is_backing_off_still_commits() {
    let rig = rig();
    rig.write("Brain/a/new.md", "a note");
    let out = sync_with(rig.path(), rig.state.as_ref(), &rig.key(), NOW, false);
    assert_eq!(out, Outcome::Done { committed: true, pushed: false });
    assert_eq!(plain(rig.path(), &["log", "-1", "--format=%s"]), SUBJECT, "the note is committed");
    assert!(!rig.remote_log().contains(SUBJECT), "nothing went to the remote");
    // The next pass that may use the network sends it.
    assert_eq!(rig.sync(NOW), Outcome::Done { committed: false, pushed: true });
    assert!(rig.remote_log().contains(SUBJECT));
}

/// A review's notes are committed by the review itself (no quiet period, no push), not by the next minute's tick.
#[tokio::test]
async fn the_commit_after_a_review_needs_no_quiet_period_and_does_not_push() {
    let rig = rig();
    rig.write("Brain/a/just-written.md", "a note written a moment ago");
    start(&rig.state, rig.path().to_path_buf(), Duration::ZERO, false);
    for _ in 0..200 {
        if plain(rig.path(), &["log", "-1", "--format=%s"]) == SUBJECT {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert_eq!(plain(rig.path(), &["log", "-1", "--format=%s"]), SUBJECT, "committed right away, though the file is seconds old");
    assert!(!rig.remote_log().contains(SUBJECT), "the push waits for the sweep");
}

#[test]
fn a_rename_entry_in_the_status_lists_one_path() {
    // `git status -z` prints a rename as "R  new\0old\0"; the source is not a second changed note.
    let rig = tempfile::tempdir().unwrap();
    plain(rig.path(), &["init", "-b", "main"]);
    identify(rig.path());
    fs::create_dir_all(rig.path().join("Brain")).unwrap();
    fs::write(rig.path().join("Brain/old.md"), "a note long enough to be seen as a rename").unwrap();
    plain(rig.path(), &["add", "."]);
    plain(rig.path(), &["commit", "-m", "init"]);
    plain(rig.path(), &["mv", "Brain/old.md", "Brain/new.md"]);
    assert_eq!(brain_dirty(rig.path()), Some(vec!["Brain/new.md".to_string()]));
}
