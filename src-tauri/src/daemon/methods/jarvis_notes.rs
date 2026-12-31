//! Jarvis's memory notes (pc-2080): `<jarvis-home>/notes.md`, a numbered list that only the daemon
//! writes. Jarvis changes it through its `jarvis_note` tool with three operations, each citing the
//! message it rests on: `add` applies at once (nothing is lost by it), while `change` and `remove`
//! of an existing note become a question card to Joe (Approve or Reject) and apply only on
//! Approve. Skipping or withdrawing the card, or a restart that drops it, keeps the note, so no
//! fact is replaced without his yes. Jarvis re-proposes on the next weekly hygiene pass.
//!
//! Not an RPC method (no `TRANSPORT_TABLE` row, no phone or peer reach): the route re-checks that
//! the caller is the Jarvis singleton, the same rule `job_defaults` follows.

use super::jarvis_defaults::caller_is_jarvis;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::cards::{raise_card, CardAnswer, CardOption, RaisedCard};
use crate::daemon::subchats::decisions::one_line;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

pub(crate) const APPROVE: &str = "Approve";
pub(crate) const REJECT: &str = "Reject";
const CARD_KIND: &str = "jarvis_note_proposal";
/// Also the name `hooks_server::jarvis_notes_guard` keeps Jarvis's own file tools away from.
pub(crate) const FILE: &str = "notes.md";
const TEXT_CAP: usize = 500;
const SOURCE_CAP: usize = 200;
const HEADER: &str = "# Jarvis notes\n\nWritten by the Conductor daemon only: Jarvis changes this file with its `jarvis_note` tool and never by editing it. One numbered note per line, ending with the message it rests on. Changing or removing a note waits for Joe's approval.\n";

/// Serializes every read-modify-write of the file.
static LOCK: Mutex<()> = Mutex::new(());
/// Notes with a proposal waiting on Joe, so a second one for the same note is refused instead of
/// stacking cards.
static OPEN: Mutex<Option<HashSet<(PathBuf, u32)>>> = Mutex::new(None);

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Note {
    pub n: u32,
    pub text: String,
    pub source: String,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Book {
    /// The number the next added note gets. Never goes back down, so a note's number is not
    /// reused after it was removed and a proposal naming it cannot land on a different fact.
    pub next: u32,
    pub notes: Vec<Note>,
}

pub(crate) fn parse(text: &str) -> Book {
    let mut notes = Vec::new();
    let mut declared = 1u32;
    for line in text.lines() {
        if let Some(n) = line.strip_prefix("<!-- next: ").and_then(|r| r.strip_suffix(" -->")).and_then(|r| r.trim().parse::<u32>().ok()) {
            declared = n;
            continue;
        }
        let Some((num, rest)) = line.split_once(". ") else { continue };
        let Ok(n) = num.parse::<u32>() else { continue };
        let Some((body, source)) = rest.strip_suffix(']').and_then(|r| r.rsplit_once(" [source: ")) else { continue };
        notes.push(Note { n, text: body.to_string(), source: source.to_string() });
    }
    let next = notes.iter().map(|n| n.n + 1).max().unwrap_or(1).max(declared);
    Book { next, notes }
}

pub(crate) fn render(book: &Book) -> String {
    let mut out = format!("{HEADER}\n<!-- next: {} -->\n", book.next);
    for n in &book.notes {
        out.push_str(&format!("{}. {} [source: {}]\n", n.n, n.text, n.source));
    }
    out
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Op {
    Add { text: String, source: String },
    Change { n: u32, text: String, source: String },
    Remove { n: u32, source: String },
}

fn field(raw: Option<&str>, what: &str, cap: usize) -> Result<String, String> {
    // A source or note is one line, and a bracket in a source would end it early on the next read.
    let flat = one_line(raw.unwrap_or_default()).replace('[', "(").replace(']', ")");
    if flat.is_empty() {
        return Err(format!("{what} is required"));
    }
    if flat.chars().count() > cap {
        return Err(format!("{what} is over {cap} characters: keep a note to one short fact"));
    }
    Ok(flat)
}

impl Op {
    pub(crate) fn parse(action: &str, n: Option<u64>, text: Option<&str>, source: Option<&str>) -> Result<Op, String> {
        let source = field(source, "source (the message this rests on)", SOURCE_CAP)?;
        let number = || -> Result<u32, String> {
            n.filter(|n| *n >= 1).and_then(|n| u32::try_from(n).ok()).ok_or_else(|| "n (the note's number, 1 or more) is required".to_string())
        };
        match action {
            "add" => Ok(Op::Add { text: field(text, "text", TEXT_CAP)?, source }),
            "change" => Ok(Op::Change { n: number()?, text: field(text, "text", TEXT_CAP)?, source }),
            "remove" => Ok(Op::Remove { n: number()?, source }),
            other => Err(format!("unknown action {other:?}: use add, change or remove")),
        }
    }
}

/// Applies one operation and returns the note's number.
pub(crate) fn apply(book: &mut Book, op: &Op) -> Result<u32, String> {
    let missing = |n: u32| format!("there is no note {n}");
    match op {
        Op::Add { text, source } => {
            let n = book.next;
            book.notes.push(Note { n, text: text.clone(), source: source.clone() });
            book.next += 1;
            Ok(n)
        }
        Op::Change { n, text, source } => {
            let note = book.notes.iter_mut().find(|x| x.n == *n).ok_or_else(|| missing(*n))?;
            note.text = text.clone();
            note.source = source.clone();
            Ok(*n)
        }
        Op::Remove { n, .. } => {
            let at = book.notes.iter().position(|x| x.n == *n).ok_or_else(|| missing(*n))?;
            book.notes.remove(at);
            Ok(*n)
        }
    }
}

fn load(dir: &Path) -> Book {
    parse(&std::fs::read_to_string(dir.join(FILE)).unwrap_or_default())
}

/// Runs `f` on the freshly read book and writes the result whole through a temp file and a rename.
fn with_book<T>(dir: &Path, f: impl FnOnce(&mut Book) -> Result<T, String>) -> Result<T, String> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut book = load(dir);
    let out = f(&mut book)?;
    let path = dir.join(FILE);
    let tmp = dir.join(format!("{FILE}.tmp"));
    std::fs::write(&tmp, render(&book)).and_then(|()| std::fs::rename(&tmp, &path)).map_err(|e| format!("could not save the notes: {e}"))?;
    Ok(out)
}

fn open_set<R>(f: impl FnOnce(&mut HashSet<(PathBuf, u32)>) -> R) -> R {
    let mut g = OPEN.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(HashSet::new))
}

#[derive(Debug, Default)]
pub(crate) struct Args {
    pub action: String,
    pub n: Option<u64>,
    pub text: Option<String>,
    pub source: Option<String>,
}

pub(crate) async fn jarvis_note(state: &Arc<DaemonState>, jarvis_session_id: &str, args: Args) -> Result<Value, String> {
    if !caller_is_jarvis(state, jarvis_session_id) {
        return Err("caller is not the Jarvis session: only Jarvis keeps these notes".to_string());
    }
    let dir = super::jarvis::jarvis_home_dir().map_err(|e| e.message)?;
    note_in(state, jarvis_session_id, &dir, args).await
}

/// The tool's body with the folder passed in, so a test never touches the real one.
pub(crate) async fn note_in(state: &Arc<DaemonState>, jarvis_session_id: &str, dir: &Path, args: Args) -> Result<Value, String> {
    let op = Op::parse(&args.action, args.n, args.text.as_deref(), args.source.as_deref())?;
    match op {
        Op::Add { .. } => {
            let n = with_book(dir, |b| apply(b, &op))?;
            Ok(json!({"ok": true, "applied": true, "n": n}))
        }
        Op::Change { n, .. } | Op::Remove { n, .. } => propose(state, jarvis_session_id, dir, op.clone(), n).await,
    }
}

/// Puts a change or a removal in front of Joe. Nothing is written until he approves.
async fn propose(state: &Arc<DaemonState>, jarvis_session_id: &str, dir: &Path, op: Op, n: u32) -> Result<Value, String> {
    let current = load(dir).notes.into_iter().find(|x| x.n == n).ok_or_else(|| format!("there is no note {n}"))?;
    let key = (dir.to_path_buf(), n);
    if !open_set(|s| s.insert(key.clone())) {
        return Err(format!("note {n} already has a proposal waiting for Joe: do not send it again"));
    }
    let question = match &op {
        Op::Change { text, source, .. } => format!("Jarvis wants to change note {n} of its memory.\nNow: {}\nProposed: {text}\nWhy (source): {source}", current.text),
        Op::Remove { source, .. } => format!("Jarvis wants to remove note {n} from its memory.\nNote: {}\nWhy (source): {source}", current.text),
        Op::Add { .. } => unreachable!("an add is applied at once"),
    };
    let card = RaisedCard {
        kind: CARD_KIND,
        display_session_id: jarvis_session_id.to_string(),
        sub_id: None,
        header: "Jarvis memory".into(),
        question,
        options: vec![CardOption::new(APPROVE, "Make the change"), CardOption::new(REJECT, "Keep the note as it is")],
        domain: None,
    };
    let handle = match raise_card(state, card).await {
        Ok(h) => h,
        Err(e) => {
            open_set(|s| s.remove(&key));
            return Err(format!("could not put the proposal in front of Joe, so nothing changed: {e}"));
        }
    };
    let dir = dir.to_path_buf();
    handle.on_answer(move |answer| async move {
        if matches!(&answer, CardAnswer::Picked(label) if label == APPROVE) {
            // The note may have changed while the card was open: a stale proposal is dropped.
            let applied = with_book(&dir, |b| {
                if b.notes.iter().find(|x| x.n == n).map(|x| &x.text) != Some(&current.text) {
                    return Err(format!("note {n} is no longer the one the proposal was about"));
                }
                apply(b, &op)
            });
            if let Err(e) = applied {
                log::warn!("jarvis notes: approved proposal for note {n} not applied: {e}");
            }
        }
        open_set(|s| s.remove(&key));
    });
    Ok(json!({
        "ok": true,
        "proposed": true,
        "n": n,
        "note": "Joe sees a card; the note stays as it is until he approves it. Do not send it again.",
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::methods::permission::respond_question_inner;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::types::Settings;
    use std::time::Duration;

    fn state() -> Arc<DaemonState> {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        st.registry.upsert_interactive("jarvis", Path::new("."), "proj", "2026-12-31T00:00:00Z");
        st.registry.set_jarvis("jarvis", true);
        st
    }

    fn args(action: &str, n: Option<u64>, text: Option<&str>, source: Option<&str>) -> Args {
        Args { action: action.into(), n, text: text.map(str::to_string), source: source.map(str::to_string) }
    }

    async fn add(st: &Arc<DaemonState>, dir: &Path, text: &str) -> u32 {
        let v = note_in(st, "jarvis", dir, args("add", None, Some(text), Some("msg-1"))).await.unwrap();
        v["n"].as_u64().unwrap() as u32
    }

    /// Answers the one open proposal card the way the card's buttons do.
    async fn answer(st: &Arc<DaemonState>, pick: Option<&str>) {
        let listed = st.list_prompts().await;
        let card = listed.iter().find(|p| p["payload"]["questions"][0]["header"] == "Jarvis memory").expect("a proposal card is open");
        let id = card["id"].as_str().unwrap().to_string();
        let question = card["payload"]["questions"][0]["question"].as_str().unwrap().to_string();
        match pick {
            Some(label) => {
                let mut a = serde_json::Map::new();
                a.insert(question, json!(label));
                assert!(respond_question_inner(st, &id, Value::Object(a), false).await);
            }
            None => assert!(respond_question_inner(st, &id, json!({}), true).await),
        }
    }

    async fn settle(dir: &Path, want: impl Fn(&Book) -> bool) {
        for _ in 0..100 {
            if want(&load(dir)) {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[test]
    fn notes_round_trip_and_a_removed_number_is_not_reused() {
        let mut b = Book { next: 1, notes: vec![] };
        let one = Op::parse("add", None, Some("Joe prefers sonnet for subs"), Some("msg-1")).unwrap();
        let two = Op::parse("add", None, Some("hubbub is a client"), Some("msg-2")).unwrap();
        assert_eq!(apply(&mut b, &one).unwrap(), 1);
        assert_eq!(apply(&mut b, &two).unwrap(), 2);
        apply(&mut b, &Op::Remove { n: 2, source: "msg-3".into() }).unwrap();
        assert_eq!(apply(&mut b, &one).unwrap(), 3, "2 is never handed out again");
        let again = parse(&render(&b));
        assert_eq!(again, b);
        assert_eq!(again.notes.iter().map(|n| n.n).collect::<Vec<_>>(), vec![1, 3]);
        // The counter survives the highest note being removed.
        apply(&mut b, &Op::Remove { n: 3, source: "x".into() }).unwrap();
        assert_eq!(parse(&render(&b)).next, 4);
    }

    #[test]
    fn an_operation_needs_its_source_its_number_and_a_short_one_line_text() {
        let err = |a: &str, n, t: Option<&str>, s: Option<&str>| Op::parse(a, n, t, s).unwrap_err();
        assert!(err("add", None, Some("fact"), None).contains("source"));
        assert!(err("add", None, Some("fact"), Some("  ")).contains("source"));
        assert!(err("add", None, None, Some("m")).contains("text"));
        assert!(err("change", None, Some("t"), Some("m")).contains("n"));
        assert!(err("change", Some(0), Some("t"), Some("m")).contains("n"));
        assert!(err("remove", None, None, Some("m")).contains("n"));
        assert!(err("rewrite", None, Some("t"), Some("m")).contains("unknown action"));
        assert!(err("add", None, Some(&"x".repeat(501)), Some("m")).contains("over 500"));
        let op = Op::parse("add", None, Some("line one\nline two"), Some("see [msg] 7")).unwrap();
        assert_eq!(op, Op::Add { text: "line one line two".into(), source: "see (msg) 7".into() });
    }

    #[tokio::test]
    async fn an_add_is_written_at_once_with_its_source() {
        let (st, dir) = (state(), tempfile::tempdir().unwrap());
        let n = add(&st, dir.path(), "Joe answers in English").await;
        assert_eq!(n, 1);
        let book = load(dir.path());
        assert_eq!(book.notes, vec![Note { n: 1, text: "Joe answers in English".into(), source: "msg-1".into() }]);
        let err = note_in(&st, "jarvis", dir.path(), args("add", None, Some("no source"), None)).await.unwrap_err();
        assert!(err.contains("source"), "{err}");
        assert_eq!(load(dir.path()).notes.len(), 1, "a refused add writes nothing");
    }

    #[tokio::test]
    async fn a_change_waits_for_joe_and_applies_only_on_approve() {
        let (st, dir) = (state(), tempfile::tempdir().unwrap());
        add(&st, dir.path(), "hubbub uses Vue").await;
        let out = note_in(&st, "jarvis", dir.path(), args("change", Some(1), Some("hubbub uses React"), Some("msg-9"))).await.unwrap();
        assert_eq!(out["proposed"], true);
        assert_eq!(load(dir.path()).notes[0].text, "hubbub uses Vue", "nothing changes before his yes");
        let listed = st.list_prompts().await;
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0]["payload"]["display_session_id"], "jarvis", "the card shows in Jarvis's window");
        let q = listed[0]["payload"]["questions"][0]["question"].as_str().unwrap();
        assert!(q.contains("hubbub uses Vue") && q.contains("hubbub uses React") && q.contains("msg-9"), "{q}");
        answer(&st, Some(APPROVE)).await;
        settle(dir.path(), |b| b.notes[0].text == "hubbub uses React").await;
        let book = load(dir.path());
        assert_eq!((book.notes[0].text.as_str(), book.notes[0].source.as_str()), ("hubbub uses React", "msg-9"));
    }

    #[tokio::test]
    async fn a_rejected_skipped_or_withdrawn_proposal_keeps_the_note() {
        let (st, dir) = (state(), tempfile::tempdir().unwrap());
        add(&st, dir.path(), "keep me").await;
        for pick in [Some(REJECT), None] {
            let remove = note_in(&st, "jarvis", dir.path(), args("remove", Some(1), None, Some("msg-2"))).await.unwrap();
            assert_eq!(remove["proposed"], true);
            answer(&st, pick).await;
            // The slot frees once the card is settled, which is the signal the answer was handled.
            for _ in 0..100 {
                if open_set(|s| !s.contains(&(dir.path().to_path_buf(), 1))) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            assert_eq!(load(dir.path()).notes.len(), 1, "{pick:?} must not drop the note");
        }
        // Withdrawn by code.
        note_in(&st, "jarvis", dir.path(), args("remove", Some(1), None, Some("msg-3"))).await.unwrap();
        let id = st.list_prompts().await[0]["id"].as_str().unwrap().to_string();
        assert!(crate::daemon::subchats::cards::withdraw_card(&st, &id).await);
        for _ in 0..100 {
            if open_set(|s| !s.contains(&(dir.path().to_path_buf(), 1))) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(load(dir.path()).notes.len(), 1);
    }

    #[tokio::test]
    async fn an_approved_remove_drops_the_note_and_a_stale_proposal_is_dropped() {
        let (st, dir) = (state(), tempfile::tempdir().unwrap());
        add(&st, dir.path(), "old fact").await;
        add(&st, dir.path(), "other fact").await;
        note_in(&st, "jarvis", dir.path(), args("remove", Some(1), None, Some("msg-4"))).await.unwrap();
        answer(&st, Some(APPROVE)).await;
        settle(dir.path(), |b| b.notes.len() == 1).await;
        assert_eq!(load(dir.path()).notes.iter().map(|n| n.text.as_str()).collect::<Vec<_>>(), vec!["other fact"]);

        // A change proposed for note 2 while the note is rewritten under it does not land.
        note_in(&st, "jarvis", dir.path(), args("change", Some(2), Some("proposed"), Some("msg-5"))).await.unwrap();
        with_book(dir.path(), |b| apply(b, &Op::Change { n: 2, text: "edited meanwhile".into(), source: "m".into() })).unwrap();
        answer(&st, Some(APPROVE)).await;
        for _ in 0..100 {
            if open_set(|s| !s.contains(&(dir.path().to_path_buf(), 2))) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        assert_eq!(load(dir.path()).notes[0].text, "edited meanwhile");
    }

    #[tokio::test]
    async fn one_proposal_per_note_and_a_missing_note_is_refused() {
        let (st, dir) = (state(), tempfile::tempdir().unwrap());
        add(&st, dir.path(), "a fact").await;
        let first = note_in(&st, "jarvis", dir.path(), args("remove", Some(1), None, Some("m"))).await;
        assert!(first.is_ok());
        let again = note_in(&st, "jarvis", dir.path(), args("change", Some(1), Some("x"), Some("m"))).await.unwrap_err();
        assert!(again.contains("already has a proposal"), "{again}");
        assert_eq!(st.list_prompts().await.len(), 1, "no second card");
        let none = note_in(&st, "jarvis", dir.path(), args("remove", Some(7), None, Some("m"))).await.unwrap_err();
        assert!(none.contains("no note 7"), "{none}");
    }

    #[tokio::test]
    async fn a_proposal_that_cannot_reach_joe_changes_nothing() {
        let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
        let dir = tempfile::tempdir().unwrap();
        // No Jarvis window exists to show the card in.
        with_book(dir.path(), |b| apply(b, &Op::Add { text: "kept".into(), source: "m".into() })).unwrap();
        let err = note_in(&st, "ghost", dir.path(), args("remove", Some(1), None, Some("m"))).await.unwrap_err();
        assert!(err.contains("nothing changed"), "{err}");
        assert_eq!(load(dir.path()).notes.len(), 1);
        assert!(open_set(|s| !s.contains(&(dir.path().to_path_buf(), 1))), "the slot is free again");
    }

    #[tokio::test]
    async fn only_the_jarvis_session_keeps_the_notes() {
        let st = state();
        st.registry.upsert_interactive("main", Path::new("."), "proj", "2026-12-31T00:00:00Z");
        st.registry.upsert_interactive("sub", Path::new("."), "proj", "2026-12-31T00:00:00Z");
        st.registry.set_jarvis("sub", true);
        st.registry.set_subchat_of("sub", Some("main".into()));
        for who in ["main", "sub", "ghost", ""] {
            let err = jarvis_note(&st, who, args("add", None, Some("t"), Some("m"))).await.unwrap_err();
            assert!(err.contains("not the Jarvis session"), "{who}: {err}");
        }
    }
}
