//! Import pins: the journal a shim transcript is copied into reads back as the transcript's history,
//! the transcript is left byte for byte, and a chat is imported only once.

use super::*;
use crate::chat::history_page::read_page_capped;
use crate::chat_core::journal::JournalWriter;
use crate::chat_core::journal_fmt::journal_path;
use crate::types::chat::HistoryPage;
use std::path::PathBuf;

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests").join("fixtures").join("chat_core").join(name)
}

/// A whole page with nothing cut, as JSON: a cut tool result names its line's offset, which the
/// two files do not share.
fn whole_page(path: &Path) -> serde_json::Value {
    let page: HistoryPage = read_page_capped(path, None, 10_000, usize::MAX).unwrap();
    serde_json::to_value(page.events).unwrap()
}

/// Every event the transcript shows, read front to back. The page is not the oracle here: it
/// walks lines newest first and reverses the lot, so the events of one transcript line come out
/// in reverse, while the journal holds one event per line.
fn transcript_events(path: &Path) -> serde_json::Value {
    let events: Vec<_> = ChatLog::at(path).lines_from(0, Partial::Take).unwrap().flat_map(|l| l.unwrap().chat_events()).collect();
    serde_json::to_value(events).unwrap()
}

/// The transcript as the shim stored it, copied into a temp folder so nothing touches the fixture.
fn shim_transcript(dir: &Path, name: &str) -> PathBuf {
    let path = dir.join("projects").join("C--proj").join("shim-old.jsonl");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::copy(fixture(name), &path).unwrap();
    path
}

#[test]
fn a_shim_transcript_and_the_journal_it_is_copied_into_read_as_the_same_history() {
    for name in ["shim-transcript.jsonl", "transcript.jsonl"] {
        let dir = tempfile::tempdir().unwrap();
        let transcript = shim_transcript(dir.path(), name);
        let before = fs::read(&transcript).unwrap();
        let journal = journal_path(&dir.path().join("data"), "shim-old").unwrap();

        let done = import_transcript(&transcript, &journal).unwrap();
        assert!(matches!(done, Imported::Copied { events } if events > 0), "{name}: {done:?}");
        assert_eq!(whole_page(&journal), transcript_events(&transcript), "{name}: the journal's page holds the transcript's events in order");
        assert_eq!(fs::read(&transcript).unwrap(), before, "{name}: the transcript is left as it was");
        let leftovers: Vec<_> = fs::read_dir(journal.parent().unwrap()).unwrap().flatten().map(|e| e.file_name()).collect();
        assert_eq!(leftovers, [std::ffi::OsString::from("shim-old.jsonl")], "{name}: no scratch file is left");
    }
}

#[test]
fn the_shim_fixture_holds_both_turns_with_their_tool_calls() {
    let dir = tempfile::tempdir().unwrap();
    let transcript = shim_transcript(dir.path(), "shim-transcript.jsonl");
    let journal = journal_path(&dir.path().join("data"), "shim-old").unwrap();
    import_transcript(&transcript, &journal).unwrap();
    let text = whole_page(&journal).to_string();
    for want in ["Read the readme", "The title is Shim Project.", "Now run the tests", "cargo test", "1 test failed", "One test failed."] {
        assert!(text.contains(want), "{want:?} missing from {text}");
    }
}

#[test]
fn each_line_keeps_its_transcript_time_and_seq_counts_from_zero() {
    let dir = tempfile::tempdir().unwrap();
    let transcript = shim_transcript(dir.path(), "shim-transcript.jsonl");
    let journal = journal_path(&dir.path().join("data"), "shim-old").unwrap();
    import_transcript(&transcript, &journal).unwrap();
    let lines: Vec<JournalLine> = fs::read_to_string(&journal).unwrap().lines().map(|l| journal_fmt::decode(l).unwrap()).collect();
    assert!(lines.iter().enumerate().all(|(i, l)| l.seq == i as u64), "seq runs 0, 1, 2 ...");
    let first = chrono::DateTime::parse_from_rfc3339("2026-12-20T10:00:00.000Z").unwrap().timestamp_millis();
    assert_eq!(lines[0].ts, first);
}

/// The core's writer opens the imported journal and carries `seq` on after the copied lines.
#[test]
fn the_core_writer_appends_after_the_imported_history() {
    let dir = tempfile::tempdir().unwrap();
    let transcript = shim_transcript(dir.path(), "shim-transcript.jsonl");
    let journal = journal_path(&dir.path().join("data"), "shim-old").unwrap();
    let Imported::Copied { events } = import_transcript(&transcript, &journal).unwrap() else { panic!("not copied") };
    let w = JournalWriter::open(journal.clone()).unwrap();
    assert_eq!(w.next_seq(), events);
}

#[test]
fn a_chat_that_has_a_journal_is_never_imported_again() {
    let dir = tempfile::tempdir().unwrap();
    let transcript = shim_transcript(dir.path(), "shim-transcript.jsonl");
    let journal = journal_path(&dir.path().join("data"), "shim-old").unwrap();
    fs::create_dir_all(journal.parent().unwrap()).unwrap();
    fs::write(&journal, "kept\n").unwrap();
    assert_eq!(import_transcript(&transcript, &journal).unwrap(), Imported::HadJournal);
    assert_eq!(fs::read_to_string(&journal).unwrap(), "kept\n");
}

/// The core's writer creates the journal before `agy` opens, so a start that failed leaves an
/// empty one: the next resume must still copy the transcript in.
#[test]
fn an_empty_journal_left_by_a_failed_start_is_imported_over() {
    let dir = tempfile::tempdir().unwrap();
    let transcript = shim_transcript(dir.path(), "shim-transcript.jsonl");
    let journal = journal_path(&dir.path().join("data"), "shim-old").unwrap();
    drop(JournalWriter::open(journal.clone()).unwrap());
    assert_eq!(fs::metadata(&journal).unwrap().len(), 0, "the writer leaves an empty file");
    assert!(matches!(import_transcript(&transcript, &journal).unwrap(), Imported::Copied { .. }));
    assert!(whole_page(&journal).to_string().contains("One test failed."));
}

#[test]
fn no_transcript_writes_no_journal() {
    let dir = tempfile::tempdir().unwrap();
    let journal = journal_path(&dir.path().join("data"), "shim-old").unwrap();
    assert_eq!(import_transcript(&dir.path().join("missing.jsonl"), &journal).unwrap(), Imported::NoTranscript);
    assert!(!journal.exists());
}
