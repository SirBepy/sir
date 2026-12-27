use super::claims::{claim, release, ClaimKind};
use super::complete::complete;
use super::file::{file_todo, NewTodo, Section};
use super::guard;
use super::ids;
use super::{Env, FileStore, Owner};
use std::path::Path;
use std::time::{Duration, SystemTime};

fn store() -> (tempfile::TempDir, FileStore) {
    let dir = tempfile::tempdir().unwrap();
    let todos = dir.path().join(".claude").join("todos");
    std::fs::create_dir_all(&todos).unwrap();
    let s = FileStore::at(todos);
    (dir, s)
}

fn owner(session: &str) -> Owner {
    Owner { session: session.into(), pid: 4_000_000, start_ticks: Some(1), on_behalf_of: None }
}

fn dead(_pid: u32, _ticks: Option<i64>) -> bool {
    false
}

fn alive(_pid: u32, _ticks: Option<i64>) -> bool {
    true
}

fn no_session(_: &str) -> bool {
    false
}

fn env_with(alive: &'static (dyn Fn(u32, Option<i64>) -> bool + Sync)) -> Env<'static> {
    Env { now: SystemTime::now(), alive, session_live: &no_session }
}

fn write_todo(s: &FileStore, name: &str, body: &str) {
    std::fs::write(s.dir().join(name), body).unwrap();
}

fn backdate(p: &Path, hours: u64) {
    let f = std::fs::OpenOptions::new().write(true).open(p).unwrap();
    f.set_modified(SystemTime::now() - Duration::from_secs(hours * 3600)).unwrap();
}

fn ids_of(rs: &[super::claims::ClaimResult]) -> Vec<ClaimKind> {
    rs.iter().map(|r| r.kind).collect()
}

fn new_todo(title: &str) -> NewTodo {
    NewTodo {
        title: title.into(),
        kind: "task".into(),
        origin: "ai".into(),
        summary: "A plain sentence.".into(),
        due: None,
        sections: vec![Section { heading: "Goal".into(), body: "Do the thing.".into() }],
        duplicate_checked: None,
    }
}

// ---- claims ----

#[test]
fn two_claims_on_one_todo_have_exactly_one_winner() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# t\n");
    let wins = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..8)
            .map(|i| {
                let s = &s;
                sc.spawn(move || claim(s, &["pc-7".into()], &owner(&format!("s{i}")), "pc", &env_with(&dead)).remove(0).kind)
            })
            .collect();
        hs.into_iter().map(|h| h.join().unwrap()).filter(|k| *k == ClaimKind::Claimed).count()
    });
    assert_eq!(wins, 1);
}

#[test]
fn a_claim_file_the_powershell_script_wrote_blocks_an_app_claim() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# t\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    std::fs::write(s.claims_dir().join("pc-0007.claim"), "session: ps\r\npid: 12\r\nprocStartTicks: 5\r\nstarted: x\r\n").unwrap();
    let r = claim(&s, &["pc-0007".into()], &owner("app"), "pc", &env_with(&alive));
    assert_eq!(ids_of(&r), vec![ClaimKind::Conflict]);
}

#[test]
fn an_app_claim_has_the_scripts_file_name_and_lines() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# t\n");
    claim(&s, &["7".into()], &owner("sess-a"), "pc", &env_with(&dead));
    let text = std::fs::read_to_string(s.claims_dir().join("pc-0007.claim")).unwrap();
    assert!(text.contains("session: sess-a") && text.contains("pid: 4000000") && text.contains("procStartTicks: 1"), "{text}");
}

#[test]
fn a_claim_under_a_legacy_name_still_blocks() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# t\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    std::fs::write(s.claims_dir().join("7.claim"), "session: old\r\npid: 12\r\n").unwrap();
    let r = claim(&s, &["pc-0007".into()], &owner("app"), "pc", &env_with(&alive));
    assert_eq!(ids_of(&r), vec![ClaimKind::Conflict]);
    assert!(!s.claims_dir().join("pc-0007.claim").exists());
}

#[test]
fn a_claim_is_stale_only_when_old_and_its_owner_is_gone() {
    for (hours, alive_owner, want) in [
        (5, false, ClaimKind::Reclaimed),
        (5, true, ClaimKind::Conflict),
        (1, false, ClaimKind::Conflict),
    ] {
        let (_d, s) = store();
        write_todo(&s, "pc-0007-thing.md", "# t\n");
        claim(&s, &["pc-0007".into()], &owner("first"), "pc", &env_with(&dead));
        backdate(&s.claims_dir().join("pc-0007.claim"), hours);
        let probe: &'static (dyn Fn(u32, Option<i64>) -> bool + Sync) = if alive_owner { &alive } else { &dead };
        let r = claim(&s, &["pc-0007".into()], &owner("second"), "pc", &env_with(probe));
        assert_eq!(r[0].kind, want, "{hours}h alive={alive_owner}");
    }
}

#[test]
fn a_batch_claims_the_free_ones_and_reports_the_bad_one() {
    let (_d, s) = store();
    write_todo(&s, "pc-0001-a.md", "# a\n");
    write_todo(&s, "pc-0002-b.md", "# b\n");
    claim(&s, &["pc-0002".into()], &owner("other"), "pc", &env_with(&alive));
    let r = claim(&s, &["pc-0001".into(), "pc-0002".into(), "pc-0099".into()], &owner("me"), "pc", &env_with(&alive));
    assert_eq!(ids_of(&r), vec![ClaimKind::Claimed, ClaimKind::Conflict, ClaimKind::Error]);
}

#[test]
fn release_deletes_only_this_sessions_claims() {
    let (_d, s) = store();
    write_todo(&s, "pc-0001-a.md", "# a\n");
    write_todo(&s, "pc-0002-b.md", "# b\n");
    claim(&s, &["pc-0001".into()], &owner("me"), "pc", &env_with(&alive));
    claim(&s, &["pc-0002".into()], &owner("peer"), "pc", &env_with(&alive));
    let r = release(&s, &["pc-0001".into(), "pc-0002".into(), "pc-0003".into()], &owner("me"), "pc", &env_with(&alive));
    assert!(r[0].released);
    assert!(!r[1].released && r[1].message.contains("another session"));
    assert!(!r[2].released);
    assert!(!s.claims_dir().join("pc-0001.claim").exists());
    assert!(s.claims_dir().join("pc-0002.claim").exists());
}

// ---- ids ----

#[test]
fn concurrent_reservations_get_different_ids() {
    let (_d, s) = store();
    write_todo(&s, "pc-0010-a.md", "# a\n");
    let mut got: Vec<u64> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..8)
            .map(|i| {
                let s = &s;
                sc.spawn(move || ids::reserve(s, "pc", &owner(&format!("s{i}")), &env_with(&dead)).unwrap().number)
            })
            .collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    got.sort();
    got.dedup();
    assert_eq!(got.len(), 8);
    assert_eq!(got[0], 11);
}

#[test]
fn a_reservation_counts_the_done_folder_and_only_its_own_label() {
    let (_d, s) = store();
    std::fs::create_dir_all(s.done_dir()).unwrap();
    std::fs::write(s.done_dir().join("pc-0050-x.md"), "# x\n").unwrap();
    write_todo(&s, "mac-0900-y.md", "# y\n");
    assert_eq!(ids::reserve(&s, "pc", &owner("a"), &env_with(&dead)).unwrap().number, 51);
    assert_eq!(ids::reserve(&s, "mac", &owner("a"), &env_with(&dead)).unwrap().number, 901);
}

#[test]
fn a_stale_marker_is_reused_and_a_fresh_one_is_not() {
    let (_d, s) = store();
    let first = ids::reserve(&s, "pc", &owner("a"), &env_with(&dead)).unwrap();
    assert_eq!(first.number, 1);
    let second = ids::reserve(&s, "pc", &owner("b"), &env_with(&dead)).unwrap();
    assert_eq!(second.number, 2, "a fresh marker holds its id");
    backdate(&s.dir().join("pc-0002-.reserved"), 5);
    let third = ids::reserve(&s, "pc", &owner("c"), &env_with(&dead)).unwrap();
    assert_eq!(third.number, 2, "a marker over four hours old with a dead owner is pruned and its id reused");
    backdate(&s.dir().join("pc-0002-.reserved"), 5);
    let fourth = ids::reserve(&s, "pc", &owner("d"), &env_with(&alive)).unwrap();
    assert_eq!(fourth.number, 3, "an old marker whose owner still runs is kept");
}

#[test]
fn a_marker_without_a_start_time_waits_a_day() {
    let (_d, s) = store();
    std::fs::write(s.dir().join("pc-0001-.reserved"), "session: x\r\npid: 3\r\n").unwrap();
    backdate(&s.dir().join("pc-0001-.reserved"), 5);
    let two = ids::reserve(&s, "pc", &owner("a"), &env_with(&dead)).unwrap();
    assert_eq!(two.number, 2);
    ids::drop_marker(&s, &two);
    backdate(&s.dir().join("pc-0001-.reserved"), 25);
    assert_eq!(ids::reserve(&s, "pc", &owner("a"), &env_with(&dead)).unwrap().number, 1);
}

#[test]
fn an_unknown_label_is_refused() {
    let (_d, s) = store();
    assert!(ids::reserve(&s, "Not A Label", &owner("a"), &env_with(&dead)).is_err());
}

// ---- file_todo and the guards ----

#[test]
fn concurrent_filings_get_different_ids_and_leave_no_marker() {
    let (_d, s) = store();
    let ids: Vec<String> = std::thread::scope(|sc| {
        let hs: Vec<_> = (0..6)
            .map(|i| {
                let s = &s;
                sc.spawn(move || {
                    let t = new_todo(&format!("Subject{i}zeta unrelated{i}omega topic{i}kappa"));
                    file_todo(s, "pc", &t, &owner(&format!("s{i}")), &env_with(&dead)).unwrap().id
                })
            })
            .collect();
        hs.into_iter().map(|h| h.join().unwrap()).collect()
    });
    let mut u = ids.clone();
    u.sort();
    u.dedup();
    assert_eq!(u.len(), 6);
    let markers = std::fs::read_dir(s.dir()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".reserved")).count();
    assert_eq!(markers, 0);
}

#[test]
fn a_filed_todo_has_the_format_the_readers_expect() {
    let (_d, s) = store();
    let mut t = new_todo("Backlog panel gets a finish button");
    t.due = Some("2026-12-30".into());
    t.sections.push(Section { heading: "Acceptance".into(), body: "- It works.".into() });
    let f = file_todo(&s, "pc", &t, &owner("a"), &env_with(&dead)).unwrap();
    assert_eq!(f.id, "pc-0001");
    let text = std::fs::read_to_string(&f.path).unwrap();
    assert!(text.starts_with("<!-- Claim before executing: .claude/todos/.claims/ per refs/ai-todos-format.md -->\n# Backlog panel gets a finish button\n\n**Type:** task\n**Origin:** ai\n**Summary:** A plain sentence.\n**Due:** 2026-12-30\n"), "{text}");
    assert!(text.contains("\n## Goal\n\nDo the thing.\n") && text.contains("\n## Acceptance\n\n- It works.\n"));
    let head = crate::project_dashboard::todo_read::parse_head(&text, "x");
    assert_eq!(head.title, "Backlog panel gets a finish button");
}

#[test]
fn a_second_filing_on_the_same_subject_is_refused_naming_the_first() {
    let (_d, s) = store();
    file_todo(&s, "pc", &new_todo("Backlog filters needing Joe input lens"), &owner("a"), &env_with(&dead)).unwrap();
    let err = file_todo(&s, "pc", &new_todo("Backlog lens filters for Joe input"), &owner("a"), &env_with(&dead)).unwrap_err();
    assert!(err.contains("possible duplicate") && err.contains("pc-0001-"), "{err}");
    let mut again = new_todo("Backlog lens filters for Joe input");
    again.duplicate_checked = Some("this one is the phone view".into());
    let ok = file_todo(&s, "pc", &again, &owner("a"), &env_with(&dead)).unwrap();
    assert_eq!(ok.id, "pc-0002");
    // The claim line stays first (the contract); the marker follows it.
    assert!(std::fs::read_to_string(ok.path).unwrap().lines().nth(1).unwrap().starts_with("<!-- duplicate-checked: this one is the phone view -->"));
}

#[test]
fn a_refused_filing_frees_its_id() {
    let (_d, s) = store();
    file_todo(&s, "pc", &new_todo("Backlog filters needing Joe input lens"), &owner("a"), &env_with(&dead)).unwrap();
    assert!(file_todo(&s, "pc", &new_todo("Backlog lens filters for Joe input"), &owner("a"), &env_with(&dead)).is_err());
    let next = file_todo(&s, "pc", &new_todo("Voice recorder uploads stall overnight"), &owner("a"), &env_with(&dead)).unwrap();
    assert_eq!(next.id, "pc-0002");
}

#[test]
fn a_done_todo_counts_for_the_duplicate_check() {
    let (_d, s) = store();
    std::fs::create_dir_all(s.done_dir()).unwrap();
    std::fs::write(s.done_dir().join("pc-0003-old.md"), "# Backlog filters needing Joe input lens\n\n## Goal\n\nx\n").unwrap();
    let err = file_todo(&s, "pc", &new_todo("Backlog lens filters for Joe input"), &owner("a"), &env_with(&dead)).unwrap_err();
    assert!(err.contains("pc-0003-old.md"), "{err}");
}

#[test]
fn an_em_dash_is_refused_unless_the_todo_is_about_it() {
    let (_d, s) = store();
    let mut t = new_todo("Stop the dash hook misfiring");
    t.sections[0].body = "Fix the \u{2014} hook.".into();
    let err = file_todo(&s, "pc", &t, &owner("a"), &env_with(&dead)).unwrap_err();
    assert!(err.contains("em dash"), "{err}");
    t.sections.push(Section { heading: "Notes".into(), body: guard::EM_DASH_EXEMPT.into() });
    assert!(file_todo(&s, "pc", &t, &owner("a"), &env_with(&dead)).is_ok());
}

#[test]
fn the_required_fields_are_checked() {
    let (_d, s) = store();
    let cases: Vec<(&str, Box<dyn Fn(&mut NewTodo)>)> = vec![
        ("title", Box::new(|t| t.title = " ".into())),
        ("summary", Box::new(|t| t.summary = "".into())),
        ("one line", Box::new(|t| t.summary = "a\nb".into())),
        ("kind", Box::new(|t| t.kind = "bug".into())),
        ("origin", Box::new(|t| t.origin = "me".into())),
        ("Goal", Box::new(|t| t.sections.clear())),
        ("not a day", Box::new(|t| t.due = Some("soon".into()))),
    ];
    for (want, mutate) in cases {
        let mut t = new_todo("Some fresh subject entirely");
        mutate(&mut t);
        let err = file_todo(&s, "pc", &t, &owner("a"), &env_with(&dead)).unwrap_err();
        assert!(err.contains(want), "{want}: {err}");
    }
    assert_eq!(std::fs::read_dir(s.dir()).unwrap().count(), 0, "nothing written or reserved");
}

// ---- complete ----

fn todo_with_plan(s: &FileStore) {
    write_todo(s, "pc-0007-thing.md", "# Thing\n\n## Acceptance\n\n- ok\n");
    write_todo(s, "PLAN.md", "# Plan\n\n- [ ] pc-0007 - the thing\n- [ ] pc-0008 - other\n");
}

#[test]
fn completing_moves_the_file_notes_it_clears_the_claim_and_prunes_the_plan() {
    let (_d, s) = store();
    todo_with_plan(&s);
    claim(&s, &["pc-0007".into()], &owner("me"), "pc", &env_with(&alive));
    complete(&s, "pc-0007", Some("built, sha abc"), &owner("me"), "pc", &env_with(&alive)).unwrap();
    assert!(!s.dir().join("pc-0007-thing.md").exists());
    let done = std::fs::read_to_string(s.done_dir().join("pc-0007-thing.md")).unwrap();
    assert!(done.contains("## Notes") && done.contains("- built, sha abc"), "{done}");
    assert!(!s.claims_dir().join("pc-0007.claim").exists());
    let plan = std::fs::read_to_string(s.dir().join("PLAN.md")).unwrap();
    assert!(!plan.contains("pc-0007") && plan.contains("pc-0008"), "{plan}");
}

#[test]
fn a_live_claim_of_another_session_refuses_completion_and_changes_nothing() {
    let (_d, s) = store();
    todo_with_plan(&s);
    claim(&s, &["pc-0007".into()], &owner("peer"), "pc", &env_with(&alive));
    let err = complete(&s, "pc-0007", None, &owner("me"), "pc", &env_with(&alive)).unwrap_err();
    assert!(err.contains("another session"), "{err}");
    assert!(s.dir().join("pc-0007-thing.md").exists());
    assert!(s.claims_dir().join("pc-0007.claim").exists());
}

/// pc-1996 (b): a dead session's old claim does not block completion, but the caller takes it
/// over with a claim first: completing a todo this chat does not hold is refused.
#[test]
fn a_dead_sessions_old_claim_is_taken_over_by_a_claim_then_completed() {
    let (_d, s) = store();
    todo_with_plan(&s);
    claim(&s, &["pc-0007".into()], &owner("gone"), "pc", &env_with(&dead));
    backdate(&s.claims_dir().join("pc-0007.claim"), 6);
    let err = complete(&s, "pc-0007", None, &owner("me"), "pc", &env_with(&dead)).unwrap_err();
    assert!(err.contains("not claimed by this chat") && err.contains("claim_todo"), "{err}");
    assert!(s.dir().join("pc-0007-thing.md").exists(), "a refused completion moves nothing");
    assert_eq!(ids_of(&claim(&s, &["pc-0007".into()], &owner("me"), "pc", &env_with(&dead))), vec![ClaimKind::Reclaimed]);
    complete(&s, "pc-0007", None, &owner("me"), "pc", &env_with(&dead)).unwrap();
    assert!(s.done_dir().join("pc-0007-thing.md").exists());
    assert!(!s.claims_dir().join("pc-0007.claim").exists());
}

/// pc-1996 (b): with no claim at all, completion is refused and nothing moves.
#[test]
fn completing_an_unclaimed_todo_is_refused() {
    let (_d, s) = store();
    todo_with_plan(&s);
    let err = complete(&s, "pc-0007", Some("done"), &owner("me"), "pc", &env_with(&alive)).unwrap_err();
    assert!(err.contains("not claimed by this chat"), "{err}");
    assert!(s.dir().join("pc-0007-thing.md").exists());
    assert!(std::fs::read_to_string(s.dir().join("PLAN.md")).unwrap().contains("pc-0007"));
}

/// A finish run's main chat claims the todo and its sub completes it: the main chat's claim
/// counts as the sub's own, and it is cleared with the move. Another chat's sub gets no such pass.
#[test]
fn a_sub_completes_the_todo_its_main_chat_claimed() {
    let (_d, s) = store();
    todo_with_plan(&s);
    claim(&s, &["pc-0007".into()], &owner("main"), "pc", &env_with(&alive));
    let mut stranger = owner("sub-x");
    stranger.on_behalf_of = Some("other-main".into());
    assert!(complete(&s, "pc-0007", None, &stranger, "pc", &env_with(&alive)).unwrap_err().contains("another session"));
    let mut sub = owner("sub-1");
    sub.on_behalf_of = Some("main".into());
    complete(&s, "pc-0007", Some("built"), &sub, "pc", &env_with(&alive)).unwrap();
    assert!(s.done_dir().join("pc-0007-thing.md").exists());
    assert!(!s.claims_dir().join("pc-0007.claim").exists());
}

#[test]
fn completing_a_todo_that_is_already_done_is_a_no_op_not_a_second_move() {
    let (_d, s) = store();
    todo_with_plan(&s);
    claim(&s, &["pc-0007".into()], &owner("me"), "pc", &env_with(&dead));
    let first = complete(&s, "pc-0007", None, &owner("me"), "pc", &env_with(&dead)).unwrap();
    assert!(!first.already_done);
    let again = complete(&s, "pc-0007", None, &owner("me"), "pc", &env_with(&dead)).unwrap();
    assert!(again.already_done && again.id == "pc-0007", "{again:?}");
    assert!(again.done_path.ends_with("pc-0007-thing.md"), "{again:?}");
    assert!(complete(&s, "pc-9999", None, &owner("me"), "pc", &env_with(&dead)).is_err(), "an id that never existed is still an error");
}

#[test]
fn a_refused_completion_keeps_the_callers_claim_when_a_peer_holds_an_older_spelling() {
    let (_d, s) = store();
    todo_with_plan(&s);
    // This session's claim under the slug spelling sorts before the peer's canonical one, so it
    // is reached first and would be deleted before the refusal.
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    std::fs::write(s.claims_dir().join("pc-0007-thing.claim"), owner("me").file_text("started")).unwrap();
    std::fs::write(s.claims_dir().join("pc-0007.claim"), owner("peer").file_text("started")).unwrap();
    let err = complete(&s, "pc-0007", None, &owner("me"), "pc", &env_with(&alive)).unwrap_err();
    assert!(err.contains("another session"), "{err}");
    assert!(s.claims_dir().join("pc-0007-thing.claim").exists(), "the refusal must not strip this session's own claim");
}

#[test]
fn a_chats_own_claim_under_an_older_name_is_not_a_conflict_with_itself() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    std::fs::write(s.claims_dir().join("pc-0007-thing.claim"), owner("me").file_text("started")).unwrap();
    let r = claim(&s, &["pc-0007".into()], &owner("me"), "pc", &env_with(&alive));
    assert_eq!(ids_of(&r), vec![ClaimKind::Claimed], "{r:?}");
    assert!(s.claims_dir().join("pc-0007.claim").exists() && !s.claims_dir().join("pc-0007-thing.claim").exists());
    // A peer's live claim under the older name still blocks.
    std::fs::write(s.claims_dir().join("pc-0007-thing.claim"), owner("peer").file_text("started")).unwrap();
    let r = claim(&s, &["pc-0007".into()], &owner("other"), "pc", &env_with(&alive));
    assert_eq!(ids_of(&r), vec![ClaimKind::Conflict]);
}

#[test]
fn a_conflict_after_the_own_older_claim_was_seen_leaves_that_claim_in_place() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    // The own older claim sorts first, the live peer's second: the conflict must not cost the
    // chat the claim it already held.
    std::fs::write(s.claims_dir().join("pc-0007-thing.claim"), owner("me").file_text("started")).unwrap();
    std::fs::write(s.claims_dir().join("pc-0007-zzz.claim"), owner("peer").file_text("started")).unwrap();
    let r = claim(&s, &["pc-0007".into()], &owner("me"), "pc", &env_with(&alive));
    assert_eq!(ids_of(&r), vec![ClaimKind::Conflict], "{r:?}");
    assert!(s.claims_dir().join("pc-0007-thing.claim").exists(), "the chat's own claim must survive a conflict");
}

#[test]
fn an_ambiguous_id_is_an_error_even_when_a_done_file_matches() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-a.md", "# A\n");
    write_todo(&s, "pc-0007-b.md", "# B\n");
    std::fs::create_dir_all(s.done_dir()).unwrap();
    write_todo(&s, "done/pc-0007-c.md", "# C\n");
    let err = complete(&s, "pc-0007", None, &owner("me"), "pc", &env_with(&dead)).unwrap_err();
    assert!(err.contains("several"), "{err}");
}

/// pc-2043: a release of an id that matches several todos says so, never "no claim" or "not a todo id".
#[test]
fn releasing_an_ambiguous_id_says_several_todos_match() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-a.md", "# A\n");
    write_todo(&s, "pc-0007-b.md", "# B\n");
    write_todo(&s, "mac-0009-c.md", "# C\n");
    write_todo(&s, "pc2-0009-d.md", "# D\n");
    for id in ["pc-0007", "9"] {
        let r = release(&s, &[id.into()], &owner("me"), "pc", &env_with(&alive));
        assert!(!r[0].released && r[0].message.contains("several todos match"), "{id}: {r:?}");
    }
}

#[test]
fn a_failed_move_leaves_the_callers_claim_in_place() {
    let (_d, s) = store();
    todo_with_plan(&s);
    claim(&s, &["pc-0007".into()], &owner("me"), "pc", &env_with(&alive));
    // archive refuses to overwrite an existing done/ file, so the move fails; the claim was never cleared.
    std::fs::create_dir_all(s.done_dir()).unwrap();
    write_todo(&s, "done/pc-0007-thing.md", "old");
    assert!(complete(&s, "pc-0007", None, &owner("me"), "pc", &env_with(&alive)).is_err());
    let text = std::fs::read_to_string(s.claims_dir().join("pc-0007.claim")).unwrap();
    assert!(text.contains("session: me"), "{text}");
    assert!(s.dir().join("pc-0007-thing.md").exists());
}

#[test]
fn a_claim_older_than_four_hours_stays_live_while_its_chat_is_running() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing
");
    claim(&s, &["pc-0007".into()], &owner("a"), "pc", &env_with(&dead));
    backdate(&s.claims_dir().join("pc-0007.claim"), 6);
    // The chat was resumed on another process: its recorded pid is dead but the session runs.
    let running = |sess: &str| sess == "a";
    let with_session = Env { now: SystemTime::now(), alive: &dead, session_live: &running };
    let r = claim(&s, &["pc-0007".into()], &owner("b"), "pc", &with_session);
    assert_eq!(ids_of(&r), vec![ClaimKind::Conflict], "{r:?}");
    let r = claim(&s, &["pc-0007".into()], &owner("b"), "pc", &env_with(&dead));
    assert_eq!(ids_of(&r), vec![ClaimKind::Reclaimed], "no running session, dead pid: stale as before");
}

#[test]
fn clearing_a_stale_claim_never_takes_a_claim_published_in_its_place() {
    let (_d, s) = store();
    let path = s.claims_dir().join("pc-0007.claim");
    write_todo(&s, "pc-0007-thing.md", "# Thing
");
    claim(&s, &["pc-0007".into()], &owner("gone"), "pc", &env_with(&dead));
    backdate(&path, 6);
    // Stale and written by the session that was read: removed, and no tombstone is left behind.
    assert!(super::claims::take_stale(&path, Some("gone"), &env_with(&dead)));
    assert!(!path.exists());
    // A peer won the clear first and published a live claim under the same name.
    claim(&s, &["pc-0007".into()], &owner("winner"), "pc", &env_with(&alive));
    assert!(!super::claims::take_stale(&path, Some("gone"), &env_with(&alive)));
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("session: winner"), "{text}");
    let leftovers = std::fs::read_dir(s.claims_dir()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains(".dead-")).count();
    assert_eq!(leftovers, 0);
}

// ---- claims: a file that changes between this call's read and its removal ----

/// An alive probe that, on its `nth` call for `pid`, overwrites `path` with `text` (backdated
/// `hours` when given): a peer writing the claim right after this call read it, since
/// `read_held` asks the probe only after it has read the file. `live` answers every call.
fn race(path: std::path::PathBuf, pid: u32, nth: usize, text: &str, hours: Option<u64>, live: fn(u32) -> bool) -> impl Fn(u32, Option<i64>) -> bool {
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let text = text.to_string();
    move |p, _| {
        if p == pid && calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1 == nth {
            std::fs::write(&path, &text).unwrap();
            if let Some(h) = hours {
                backdate(&path, h);
            }
        }
        live(p)
    }
}

const PEER_TEXT: &str = "session: peer\r\npid: 77\r\nstarted: y\r\n";

fn only_peer_alive(p: u32) -> bool {
    p == 77
}

fn racing_env<'a>(probe: &'a dyn Fn(u32, Option<i64>) -> bool) -> Env<'a> {
    Env { now: SystemTime::now(), alive: probe, session_live: &no_session }
}

#[test]
fn an_own_older_claim_that_changed_after_the_read_is_never_deleted() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    let older = s.claims_dir().join("pc-0007-thing.claim");
    std::fs::write(&older, "session: me\r\npid: 555\r\nstarted: x\r\n").unwrap();
    let probe = race(older.clone(), 555, 1, PEER_TEXT, None, only_peer_alive);
    let r = claim(&s, &["pc-0007".into()], &owner("me"), "pc", &racing_env(&probe));
    assert_eq!(ids_of(&r), vec![ClaimKind::Conflict], "{r:?}");
    assert!(std::fs::read_to_string(&older).unwrap().contains("session: peer"), "the peer's claim must survive");
    assert!(!s.claims_dir().join("pc-0007.claim").exists(), "the claim just published is withdrawn");
}

#[test]
fn a_same_chat_rewrite_never_deletes_a_claim_written_after_the_read() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    let path = s.claims_dir().join("pc-0007.claim");
    std::fs::write(&path, "session: me\r\npid: 555\r\nprocStartTicks: 1\r\nstarted: x\r\n").unwrap();
    let probe = race(path.clone(), 555, 1, PEER_TEXT, None, only_peer_alive);
    let r = claim(&s, &["pc-0007".into()], &owner("me"), "pc", &racing_env(&probe));
    assert_eq!(ids_of(&r), vec![ClaimKind::Conflict], "{r:?}");
    assert!(std::fs::read_to_string(&path).unwrap().contains("session: peer"));
}

#[test]
fn a_reused_pid_with_another_start_time_is_not_already_yours() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    let path = s.claims_dir().join("pc-0007.claim");
    std::fs::write(&path, "session: me\r\npid: 4000000\r\nprocStartTicks: 99999999999\r\nstarted: x\r\n").unwrap();
    let r = claim(&s, &["pc-0007".into()], &owner("me"), "pc", &env_with(&alive));
    assert_eq!(ids_of(&r), vec![ClaimKind::Claimed], "{r:?}");
    assert!(!r[0].message.contains("already yours"), "{r:?}");
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("procStartTicks: 1\r\n"), "the claim is rewritten for this process: {text}");
}

#[test]
fn a_stale_claim_that_changes_while_being_cleared_is_not_called_not_stale() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    let path = s.claims_dir().join("pc-0007.claim");
    std::fs::write(&path, "session: gone\r\npid: 555\r\nstarted: x\r\n").unwrap();
    backdate(&path, 6);
    // The clear's own re-read is the second look at pid 555: another dead chat's claim lands then.
    let probe = race(path.clone(), 555, 2, "session: gone2\r\npid: 556\r\nstarted: y\r\n", Some(6), |_| false);
    let r = claim(&s, &["pc-0007".into()], &owner("me"), "pc", &racing_env(&probe));
    assert_eq!(ids_of(&r), vec![ClaimKind::Conflict], "{r:?}");
    assert!(r[0].message.contains("stale") && !r[0].message.contains("not stale"), "{r:?}");
    assert!(std::fs::read_to_string(&path).unwrap().contains("session: gone2"));
}

#[test]
fn release_never_deletes_a_claim_written_after_the_read() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    let path = s.claims_dir().join("pc-0007.claim");
    std::fs::write(&path, "session: me\r\npid: 555\r\nstarted: x\r\n").unwrap();
    let probe = race(path.clone(), 555, 1, PEER_TEXT, None, only_peer_alive);
    let r = release(&s, &["pc-0007".into()], &owner("me"), "pc", &racing_env(&probe));
    assert!(!r[0].released && r[0].message.contains("changed"), "{r:?}");
    assert!(std::fs::read_to_string(&path).unwrap().contains("session: peer"));
}

#[test]
fn a_moved_aside_claim_that_cannot_be_put_back_is_kept_beside_the_new_one() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    let path = s.claims_dir().join("pc-0007.claim");
    std::fs::write(&path, "session: me\r\npid: 555\r\nstarted: x\r\n").unwrap();
    // The removal's own re-read (second look at pid 555) sees the old text while a peer rewrites
    // the file, so the peer's claim is what gets moved aside; while that tombstone is read, a
    // third chat publishes under the canonical name, so the put-back cannot land.
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let probe = |p: u32, _: Option<i64>| {
        if p == 555 && calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1 == 2 {
            std::fs::write(&path, PEER_TEXT).unwrap();
        }
        if p == 77 && !path.exists() {
            std::fs::write(&path, "session: third\r\npid: 88\r\nstarted: z\r\n").unwrap();
        }
        p == 77 || p == 88
    };
    let r = release(&s, &["pc-0007".into()], &owner("me"), "pc", &racing_env(&probe));
    assert!(!r[0].released, "{r:?}");
    assert!(std::fs::read_to_string(&path).unwrap().contains("session: third"));
    let kept: Vec<String> = std::fs::read_dir(s.claims_dir())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().contains(".dead-"))
        .map(|e| std::fs::read_to_string(e.path()).unwrap())
        .collect();
    assert_eq!(kept.len(), 1, "the peer's claim must not be destroyed: {kept:?}");
    assert!(kept[0].contains("session: peer"), "{kept:?}");
}

/// A tombstone no reader sees is swept once the process that made it is gone; one whose maker
/// still runs may be mid-removal and stays.
#[test]
fn a_tombstone_is_swept_once_its_maker_is_gone() {
    let (_d, s) = store();
    write_todo(&s, "pc-0007-thing.md", "# Thing\n");
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    let tomb = s.claims_dir().join("pc-0003-other.claim.dead-4242-7");
    std::fs::write(&tomb, PEER_TEXT).unwrap();
    // A real claim whose slug happens to hold `.dead-<digits>` is never taken for a tombstone.
    let lookalike = s.claims_dir().join("pc-0009-x.dead-5-y.claim");
    std::fs::write(&lookalike, PEER_TEXT).unwrap();
    let only_4242 = |p: u32, _: Option<i64>| p == 4242;
    claim(&s, &["pc-0007".into()], &owner("a"), "pc", &racing_env(&only_4242));
    assert!(tomb.exists(), "its maker still runs");
    release(&s, &["pc-0007".into()], &owner("a"), "pc", &env_with(&dead));
    claim(&s, &["pc-0007".into()], &owner("a"), "pc", &env_with(&dead));
    assert!(!tomb.exists(), "its maker is gone");
    assert!(lookalike.exists(), "a claim file, not a tombstone");
    assert!(s.claims_dir().join("pc-0007.claim").exists(), "the claim itself is untouched");
}

#[test]
fn completing_never_deletes_a_claim_written_after_the_read() {
    let (_d, s) = store();
    todo_with_plan(&s);
    std::fs::create_dir_all(s.claims_dir()).unwrap();
    let path = s.claims_dir().join("pc-0007.claim");
    std::fs::write(&path, "session: me\r\npid: 555\r\nstarted: x\r\n").unwrap();
    // The completion check reads the claim first; the clear after the move reads it second.
    let probe = race(path.clone(), 555, 2, PEER_TEXT, None, only_peer_alive);
    complete(&s, "pc-0007", None, &owner("me"), "pc", &racing_env(&probe)).unwrap();
    assert!(s.done_dir().join("pc-0007-thing.md").exists());
    assert!(std::fs::read_to_string(&path).unwrap().contains("session: peer"));
}

#[test]
fn a_filed_todo_carries_the_claim_line_and_a_one_line_heading() {
    let (_d, s) = store();
    let mut t = new_todo("Heading injection");
    t.sections.push(Section { heading: "Why
# Injected".into(), body: "Because.".into() });
    let f = file_todo(&s, "pc", &t, &owner("a"), &env_with(&dead)).unwrap();
    let text = std::fs::read_to_string(&f.path).unwrap();
    assert_eq!(text.lines().next().unwrap(), "<!-- Claim before executing: .claude/todos/.claims/ per refs/ai-todos-format.md -->");
    assert!(text.contains("
## Why # Injected
") && !text.contains("
# Injected"), "{text}");
}
