use super::*;
use crate::daemon::brain::cards::Choice;
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::subchats::TempDataDir;
use crate::types::Settings;
use std::sync::Mutex;

const CARD: &str = "card-0123456789";

fn record(sub: &str, learned: &[&str], decided: &[&str]) -> FinishRecord {
    FinishRecord {
        sub_id: sub.into(),
        parent_id: Some("main".into()),
        round: 1,
        learned: learned.iter().map(|s| s.to_string()).collect(),
        decided: decided.iter().map(|s| s.to_string()).collect(),
        ..Default::default()
    }
}

/// A brain that records every import and answers like the real one: each row is imported with a card.
#[derive(Default)]
struct FakeImport {
    calls: Mutex<Vec<(PathBuf, Vec<Value>)>>,
    /// None is a brain that did not run; Some(false) one that refused.
    works: Mutex<Option<bool>>,
}

impl FakeImport {
    fn new() -> Arc<Self> {
        Arc::new(Self { works: Mutex::new(Some(true)), ..Default::default() })
    }

    fn set(&self, works: Option<bool>) {
        *self.works.lock().unwrap() = works;
    }

    fn sent(&self) -> Vec<String> {
        self.calls.lock().unwrap().iter().flat_map(|(_, rows)| rows.iter().map(|r| r["key"].as_str().unwrap().to_string())).collect()
    }
}

impl BrainImport for FakeImport {
    fn import(&self, cwd: &Path, rows: &[Value]) -> Option<Value> {
        self.calls.lock().unwrap().push((cwd.to_path_buf(), rows.to_vec()));
        match *self.works.lock().unwrap() {
            None => None,
            Some(false) => Some(json!({"ok": false, "error": "no"})),
            Some(true) => Some(json!({
                "ok": true,
                "imported": rows.iter().map(|r| json!({"key": r["key"], "id": "n-1", "card": CARD})).collect::<Vec<_>>(),
                "skipped": [],
            })),
        }
    }

    fn import_personal(&self, _cwd: &Path, _vault: &Path, _rows: &[Value]) -> Option<Value> {
        None
    }
}

#[test]
fn learned_rows_are_lesson_candidates_and_nothing_is_skipped() {
    let rows = rows_of(&record("s1", &["Worktree cargo reads another tree's permissions (memory x)", "nothing", "  ", "short"], &[]), true);
    assert_eq!(rows.len(), 1);
    let v = &rows[0].value;
    assert_eq!(v["type"], "lesson");
    assert_eq!(v["statement"], "Worktree cargo reads another tree's permissions (memory x)");
    assert_eq!(v["confidence"], "inferred");
    assert_eq!(v["key"], json!(rows[0].key));
}

/// A row carries words only, so the brain has nothing to enforce and nothing to make live.
#[test]
fn a_row_never_asks_to_be_live_or_to_block_anything() {
    let rows = rows_of(&record("s1", &["A lesson long enough to keep"], &["rule: never push a build folder to master"]), true);
    assert_eq!(rows.len(), 2);
    let allowed = ["key", "type", "statement", "confidence", "quote", "why"];
    for row in &rows {
        let object = row.value.as_object().unwrap();
        assert!(object.keys().all(|k| allowed.contains(&k.as_str())), "{object:?}");
        for forbidden in ["source", "status", "keep_out", "no_commands", "replaces"] {
            assert!(!object.contains_key(forbidden), "{forbidden} must come from the brain, never from a sub");
        }
        assert_eq!(object["quote"], "", "a sub has no words of Joe's to quote");
    }
}

#[test]
fn rule_rows_are_the_decided_rows_that_start_with_rule_and_only_when_the_work_landed() {
    let rec = record("s1", &[], &["Rule: Never merge a sub into a dirty tree", "picked the small option", "rule:"]);
    assert!(rows_of(&rec, false).is_empty(), "an unlanded merge feeds no rule");
    let rows = rows_of(&rec, true);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].value["type"], "rule");
    assert_eq!(rows[0].value["statement"], "Never merge a sub into a dirty tree");
    // Lessons are true whether or not the code landed.
    let both = record("s1", &["The CLI keeps a transcript under its cwd"], &["rule: always bootstrap a worktree first"]);
    assert_eq!(rows_of(&both, false).len(), 1);
    assert_eq!(rows_of(&both, true).len(), 2);
}

#[test]
fn a_key_is_the_same_for_the_same_words_in_any_round_and_differs_per_sub() {
    let a = rows_of(&record("s1", &["Same words, said twice over"], &[]), true);
    let b = rows_of(&record("s1", &["  same words,   said twice over "], &[]), true);
    let other = rows_of(&record("s2", &["Same words, said twice over"], &[]), true);
    assert_eq!(a[0].key, b[0].key);
    assert_ne!(a[0].key, other[0].key);
    let long_id = rows_of(&record("0123456789abcdef-0123456789abcdef-0123", &["Same words, said twice over"], &[]), true);
    assert!(long_id[0].key.chars().count() <= 80, "the brain reports a key cut to 80 characters, and the ledger matches on it");
    // The same text as a lesson and as a rule is two different rows.
    let two = rows_of(&record("s1", &["Use the helper for it"], &["rule: Use the helper for it"]), true);
    assert_eq!(two.len(), 2);
}

/// The brain runs in the main repo, never in the worktree the sub ran in.
#[test]
fn the_import_runs_in_the_main_repo_not_the_worktree() {
    let repo = "C:/work/main-repo";
    let tree = Path::new("C:/work/main-repo/.claude/worktrees/sub-x/tree");
    assert_eq!(project_cwd(Some(repo), Some(tree)), Some(PathBuf::from(repo)));
    assert_eq!(project_cwd(Some("  "), Some(tree)), Some(tree.to_path_buf()), "a sub with no worktree ran in the checkout itself");
    assert_eq!(project_cwd(None, None), None);
    assert_eq!(project_cwd(None, Some(Path::new(""))), None);
}

#[test]
fn feed_runs_the_brain_where_it_is_told_and_returns_the_cards() {
    let data = tempfile::tempdir().unwrap();
    let brain = FakeImport::new();
    let main = Path::new("C:/work/main-repo");
    let fed = feed(data.path(), &record("s1", &["A thing worth remembering"], &[]), true, main, brain.as_ref());
    assert_eq!(fed, Fed { settled: 1, cards: vec![CARD.to_string()] });
    let calls = brain.calls.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, main);
}

/// A second round of the same sub imports nothing twice.
#[test]
fn round_two_imports_nothing_twice() {
    let data = tempfile::tempdir().unwrap();
    let brain = FakeImport::new();
    let main = Path::new("C:/work/main-repo");
    let round1 = record("s1", &["First thing it learned", "Second thing it learned"], &["rule: keep the first one"]);
    assert_eq!(feed(data.path(), &round1, true, main, brain.as_ref()).settled, 3);
    assert_eq!(brain.sent().len(), 3);

    // The record is overwritten each round: round 2 says the same rows again and adds one.
    let mut round2 = round1.clone();
    round2.round = 2;
    round2.learned.push("A third thing from round two".into());
    let fed = feed(data.path(), &round2, true, main, brain.as_ref());
    assert_eq!(fed.settled, 1);
    let sent = brain.sent();
    assert_eq!(sent.len(), 4, "only the new row went: {sent:?}");
    let unique: HashSet<_> = sent.iter().collect();
    assert_eq!(unique.len(), 4, "no key was sent twice");

    // Round 3 with nothing new does not even start the brain.
    let before = brain.calls.lock().unwrap().len();
    assert_eq!(feed(data.path(), &round2, true, main, brain.as_ref()), Fed::default());
    assert_eq!(brain.calls.lock().unwrap().len(), before);
}

#[test]
fn a_brain_that_did_not_take_the_rows_is_offered_them_again() {
    let data = tempfile::tempdir().unwrap();
    let brain = FakeImport::new();
    let main = Path::new("C:/work/main-repo");
    let rec = record("s1", &["Something it learned today"], &[]);
    for broken in [None, Some(false)] {
        brain.set(broken);
        assert_eq!(feed(data.path(), &rec, true, main, brain.as_ref()), Fed::default());
    }
    brain.set(Some(true));
    assert_eq!(feed(data.path(), &rec, true, main, brain.as_ref()).settled, 1);
    assert_eq!(brain.sent().len(), 3, "the two failed tries and the one that worked");
}

#[test]
fn a_rule_that_did_not_land_goes_once_a_later_round_lands() {
    let data = tempfile::tempdir().unwrap();
    let brain = FakeImport::new();
    let main = Path::new("C:/work/main-repo");
    let rec = record("s1", &["It learned a thing"], &["rule: always check the merge first"]);
    assert_eq!(feed(data.path(), &rec, false, main, brain.as_ref()).settled, 1);
    assert_eq!(brain.sent().len(), 1);
    assert_eq!(feed(data.path(), &rec, true, main, brain.as_ref()).settled, 1);
    assert_eq!(brain.sent().len(), 2, "only the rule was new");
}

#[test]
fn a_row_the_brain_skips_for_good_is_not_asked_again_but_one_it_never_named_is() {
    let data = tempfile::tempdir().unwrap();
    struct Picky;
    impl BrainImport for Picky {
        fn import(&self, _cwd: &Path, rows: &[Value]) -> Option<Value> {
            // Names the first row as skipped (a secret, say) and leaves the second out of its answer.
            Some(json!({"ok": true, "imported": [], "skipped": [{"key": rows[0]["key"], "why": "it holds something that looks like a secret value"}]}))
        }

        fn import_personal(&self, _cwd: &Path, _vault: &Path, _rows: &[Value]) -> Option<Value> {
            None
        }
    }
    let rec = record("s1", &["First row that is skipped", "Second row never named"], &[]);
    assert_eq!(feed(data.path(), &rec, true, Path::new("."), &Picky).settled, 1);
    let brain = FakeImport::new();
    feed(data.path(), &rec, true, Path::new("."), brain.as_ref());
    assert_eq!(brain.sent().len(), 1, "the skipped row stays settled");
}

#[test]
fn the_brain_is_asked_only_where_it_is_on_and_the_sub_is_not_a_visitor() {
    assert!(wanted(false, true));
    assert!(!wanted(false, false), "the brain is off by default");
    assert!(!wanted(true, true), "a visiting sub's rows belong to its home machine's brain");
}

/// A visiting sub imports nothing on the host (the home side is the home's own brain, UNVERIFIED here).
#[test]
fn a_stored_visiting_sub_is_not_wanted() {
    let _data = TempDataDir::new();
    crate::daemon::subchats::store_visiting_brief("visitor", "main-on-home", "home-pc");
    crate::daemon::subchats::store_sub_brief("local", "main");
    assert!(crate::daemon::subchats::is_visiting("visitor"));
    assert!(!wanted(crate::daemon::subchats::is_visiting("visitor"), true));
    assert!(wanted(crate::daemon::subchats::is_visiting("local"), true));
}

// ---- the whole task, against a state --------------------------------------------------------------------------------

const MAIN_REPO: &str = "C:/work/main-repo";

/// A brain that answers `card-show` for any id and records the folder it was asked in.
#[derive(Default)]
struct FakeVerbs {
    asked_in: Mutex<Vec<PathBuf>>,
}

impl BrainVerbs for FakeVerbs {
    fn show(&self, cwd: &Path, id: &str) -> Option<Value> {
        self.asked_in.lock().unwrap().push(cwd.to_path_buf());
        Some(json!({
            "ok": true, "id": id, "kind": "candidate", "header": "Keep this?", "session": "", "free_text": false,
            "question": "A chat worked this out: \"It learned a thing\" (lesson). Keep it?",
            "options": [{"label": "Keep it", "description": "recalled"}, {"label": "Drop it", "description": "forget"}],
        }))
    }

    fn answer(&self, _cwd: &Path, _id: &str, _choice: &Choice) -> Option<Value> {
        None
    }
}

fn target() -> Target {
    Target { cwd: PathBuf::from(MAIN_REPO), parent: Some("main".into()), landed: true }
}

fn world(on: bool) -> Arc<DaemonState> {
    let mut settings = Settings::default();
    if on {
        settings.extra.insert(crate::daemon::brain::SETTING_KEY.into(), json!(true));
    }
    let st = DaemonState::new(new_session_map(), SettingsCache::new(settings));
    st.registry.upsert_interactive("main", Path::new("C:/elsewhere"), "proj", "2026-12-15T00:00:00Z");
    st.registry.upsert_interactive("sub", Path::new("C:/work/main-repo/.claude/worktrees/sub-x/tree"), "proj", "2026-12-15T00:00:00Z");
    st.registry.set_subchat_of("sub", Some("main".into()));
    st
}

fn store(rec: &FinishRecord) {
    let root = crate::settings::paths::data_dir().unwrap();
    crate::daemon::subchats::finish::write_record_in(&root, rec).unwrap();
}

fn brief_in_worktree(sub: &str) {
    let mut brief: crate::daemon::subchats::SubchatBrief =
        serde_json::from_str(r#"{"parent":"main","task":"t","goal":"g","done_when":"d"}"#).unwrap();
    brief.worktree_at = Some(
        serde_json::from_value(json!({"cwd": "C:/work/main-repo/.claude/worktrees/sub-x/tree", "path": "C:/work/main-repo/.claude/worktrees/sub-x/tree", "branch": "b", "repo": MAIN_REPO}))
            .unwrap(),
    );
    crate::sessions::chat_config::set_subchat(sub, Some(brief));
}

#[tokio::test]
async fn a_finished_sub_feeds_the_brain_and_its_card_shows_in_the_main_chat() {
    let _data = TempDataDir::new();
    let st = world(true);
    store(&record("sub", &["It learned a thing"], &[]));
    let brain = FakeImport::new();
    let verbs = Arc::new(FakeVerbs::default());
    let fed = run(&st, "sub", target(), brain.clone(), verbs.clone()).await;
    assert_eq!(fed.settled, 1);
    assert_eq!(brain.sent().len(), 1);
    assert_eq!(brain.calls.lock().unwrap()[0].0, Path::new(MAIN_REPO), "the import ran in the main repo");
    let listed: Vec<Value> = st.list_prompts().await.into_iter().filter(|p| p["payload"]["card_kind"] == cards::CARD_KIND).collect();
    assert_eq!(listed.len(), 1, "one keep-or-drop card");
    assert_eq!(listed[0]["payload"]["display_session_id"], "main");
    assert_eq!(listed[0]["payload"]["brain_card"], CARD);
    // The card is looked up where the brain keeps it, not in the main chat's own folder ("C:/elsewhere").
    assert_eq!(*verbs.asked_in.lock().unwrap(), vec![PathBuf::from(MAIN_REPO)]);

    // Round 2 with the same record: nothing is sent and no second card is raised.
    let again = run(&st, "sub", target(), brain.clone(), verbs).await;
    assert_eq!(again, Fed::default());
    assert_eq!(brain.sent().len(), 1);
}

#[tokio::test]
async fn a_sub_with_no_record_feeds_nothing() {
    let _data = TempDataDir::new();
    let st = world(true);
    let brain = FakeImport::new();
    assert_eq!(run(&st, "sub", target(), brain.clone(), Arc::new(FakeVerbs::default())).await, Fed::default());
    assert!(brain.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_main_chat_the_registry_forgot_is_found_in_the_record() {
    let _data = TempDataDir::new();
    let st = world(true);
    store(&record("sub", &["It learned a thing"], &[]));
    let lost = Target { parent: None, ..target() };
    run(&st, "sub", lost, FakeImport::new(), Arc::new(FakeVerbs::default())).await;
    assert_eq!(st.list_prompts().await.len(), 1, "the record's parent_id (main) is where the card goes");
}

/// The target is read at the finish: the worktree's repo, the parent, and whether the merge was refused.
#[test]
fn the_target_is_the_main_repo_the_parent_and_whether_the_work_landed() {
    let _data = TempDataDir::new();
    let st = world(true);
    // A sub that never had a worktree ran in the checkout itself.
    let plain = resolve(&st, "sub").unwrap();
    assert_eq!(plain.cwd, PathBuf::from("C:/work/main-repo/.claude/worktrees/sub-x/tree"));
    assert_eq!(plain.parent.as_deref(), Some("main"));
    assert!(plain.landed);

    brief_in_worktree("sub");
    let in_tree = resolve(&st, "sub").unwrap();
    assert_eq!(in_tree.cwd, PathBuf::from(MAIN_REPO), "never the worktree");

    crate::daemon::subchats::pending_merges::store("sub", crate::daemon::subchats::pending_merges::Cause::Refused, vec![]);
    assert!(!resolve(&st, "sub").unwrap().landed, "a refused merge has not landed");
    crate::daemon::subchats::pending_merges::remove("sub");
    assert!(resolve(&st, "sub").unwrap().landed);
}

/// The hook returns at once and the work runs on a task: with a runtime the brain is asked, with the brain off or a
/// visitor it is not.
#[tokio::test]
async fn on_finished_spawns_a_task_that_feeds_the_brain() {
    let _data = TempDataDir::new();
    store(&record("sub", &["It learned a thing"], &[]));
    let brain = FakeImport::new();
    on_finished_with(&world(false), "sub", brain.clone(), Arc::new(FakeVerbs::default()));
    crate::daemon::subchats::store_visiting_brief("sub", "main-on-home", "home-pc");
    on_finished_with(&world(true), "sub", brain.clone(), Arc::new(FakeVerbs::default()));
    // A real wait, as long as the positive half gives a task to start: a broken guard would have spawned one by now.
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(brain.calls.lock().unwrap().is_empty(), "off, and a visitor: nothing is asked");

    crate::sessions::chat_config::set_subchat("sub", None);
    on_finished_with(&world(true), "sub", brain.clone(), Arc::new(FakeVerbs::default()));
    for _ in 0..200 {
        if !brain.calls.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(brain.sent().len(), 1);
}

/// The target is read when the hook is called, not when its task runs: a merge refused (or a worktree freed) in between
/// changes nothing. The test runtime is single threaded, so the spawned task cannot start before the first await.
#[tokio::test]
async fn the_target_is_read_at_the_finish_not_when_the_task_runs() {
    let _data = TempDataDir::new();
    let st = world(true);
    store(&record("sub", &[], &["rule: always bootstrap a worktree first"]));
    brief_in_worktree("sub");
    let brain = FakeImport::new();
    on_finished_with(&st, "sub", brain.clone(), Arc::new(FakeVerbs::default()));
    crate::daemon::subchats::pending_merges::store("sub", crate::daemon::subchats::pending_merges::Cause::Refused, vec![]);
    crate::sessions::chat_config::set_subchat("sub", None);
    for _ in 0..200 {
        if !brain.calls.lock().unwrap().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let calls = brain.calls.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, Path::new(MAIN_REPO), "the worktree's repo, though the brief was gone by then");
    assert_eq!(calls[0].1[0]["type"], "rule", "it had landed at the finish, so its rule went");
}

/// With no runtime on the thread the rows stay unsent for the next round instead of panicking.
#[test]
fn on_finished_without_a_runtime_does_nothing() {
    let _data = TempDataDir::new();
    store(&record("sub", &["It learned a thing"], &[]));
    let brain = FakeImport::new();
    on_finished_with(&world(true), "sub", brain.clone(), Arc::new(FakeVerbs::default()));
    assert!(brain.calls.lock().unwrap().is_empty());
}
