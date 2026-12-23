//! Journal writer pins: round trip through `ChatLog`, flush at turn end, a torn last line, and
//! that a Claude chat writes none.

use super::*;
use crate::chat_core::ext::TurnEnd;
use crate::chat_core::log::{ChatLog, Partial};
use crate::daemon::session::new_session_map;
use crate::daemon::settings_cache::SettingsCache;
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::TempDataDir;
use crate::types::chat::ContentBlock;
use crate::types::Settings;

fn chunk(text: &str, ts: i64) -> CcpEvent {
    CcpEvent::AgentMessageChunk { content: ContentBlock::Text { text: text.into() }, block: 0, timestamp: ts }
}

fn turn_end() -> CcpEvent {
    CcpEvent::TurnEnd(TurnEnd {
        stop_reason: Default::default(),
        usage: Default::default(),
        is_error: false,
        ok_stated: true,
        error_kind: None,
        interrupted: false,
        awaiting: None,
        autopilot_changed: None,
        has_thinking: false,
        cost_usd: 0.25,
        duration_ms: 10,
        result_text: "done".into(),
        timestamp: 9,
    })
}

fn path(dir: &Path) -> PathBuf {
    journal_fmt::journal_path(dir, "native-1").unwrap()
}

fn read_all(p: &Path) -> Vec<(u64, CcpEvent)> {
    ChatLog::journal(p).lines_from(0, Partial::Take).unwrap().map(|l| l.unwrap()).flat_map(|l| l.events.into_iter().map(move |e| (l.offset, e))).collect()
}

#[test]
fn events_round_trip_through_chat_log_with_their_offsets_and_in_both_directions() {
    let dir = tempfile::tempdir().unwrap();
    let p = path(dir.path());
    let mut w = JournalWriter::open(p.clone()).unwrap();
    let sent = vec![
        CcpEvent::TurnStarted,
        chunk("he", 1),
        chunk("llo", 2),
        CcpEvent::Notification { kind: "waiting_on".into(), body: "x".into() },
        turn_end(),
    ];
    for (i, e) in sent.iter().enumerate() {
        w.append_at(e.clone(), 1_700_000_000_000 + i as i64).unwrap();
    }
    assert_eq!(w.next_seq(), 5);

    let body = std::fs::read_to_string(&p).unwrap();
    let starts: Vec<u64> = std::iter::once(0).chain(body.match_indices('\n').map(|(i, _)| i as u64 + 1).filter(|&o| o < body.len() as u64)).collect();

    let got = read_all(&p);
    assert_eq!(got.iter().map(|(_, e)| e.clone()).collect::<Vec<_>>(), sent);
    assert_eq!(got.iter().map(|(o, _)| *o).collect::<Vec<_>>(), starts, "an offset is the line's start");

    let log = ChatLog::journal(&p);
    let back: Vec<CcpEvent> = log.lines_before(None).unwrap().flat_map(|l| l.unwrap().events).collect();
    let mut fwd = sent.clone();
    fwd.reverse();
    assert_eq!(back, fwd, "newest first");
    let one = log.line_at(starts[2]).unwrap();
    assert_eq!(one.events, vec![sent[2].clone()]);
    assert_eq!(journal_fmt::decode(&one.raw).unwrap().seq, 2);
    assert_eq!(journal_fmt::decode(&one.raw).unwrap().ts, 1_700_000_000_002);
}

#[test]
fn events_reach_the_file_only_when_a_turn_ends() {
    let dir = tempfile::tempdir().unwrap();
    let p = path(dir.path());
    let mut w = JournalWriter::open(p.clone()).unwrap();
    w.append(CcpEvent::TurnStarted).unwrap();
    w.append(chunk("a", 1)).unwrap();
    assert_eq!(std::fs::metadata(&p).unwrap().len(), 0, "a turn in progress is held in memory");
    w.append(turn_end()).unwrap();
    assert_eq!(read_all(&p).len(), 3, "the turn end writes the whole turn");

    w.append(chunk("b", 2)).unwrap();
    assert_eq!(read_all(&p).len(), 3);
    w.append(CcpEvent::SessionEnded { exit_code: Some(0), timestamp: 3 }).unwrap();
    assert_eq!(read_all(&p).len(), 5, "the session end flushes too");

    w.append(chunk("c", 4)).unwrap();
    w.flush().unwrap();
    assert_eq!(read_all(&p).len(), 6, "an explicit flush writes what is held");
}

#[test]
fn a_full_buffer_is_written_out_before_the_turn_ends() {
    let dir = tempfile::tempdir().unwrap();
    let p = path(dir.path());
    let mut w = JournalWriter::open(p.clone()).unwrap();
    let big = "x".repeat(BUFFER);
    w.append(chunk(&big, 1)).unwrap();
    w.append(chunk("tail", 2)).unwrap();
    assert!(std::fs::metadata(&p).unwrap().len() > 0, "an unbounded turn cannot pile up in memory");
}

#[test]
fn a_torn_last_line_is_skipped_by_the_reader() {
    let dir = tempfile::tempdir().unwrap();
    let p = path(dir.path());
    let mut w = JournalWriter::open(p.clone()).unwrap();
    w.append(chunk("whole", 1)).unwrap();
    w.append(turn_end()).unwrap();
    drop(w);
    let torn = journal_fmt::encode(&JournalLine { seq: 2, ts: 5, event: chunk("torn", 2) });
    let mut f = OpenOptions::new().append(true).open(&p).unwrap();
    f.write_all(&torn.as_bytes()[..torn.len() / 2]).unwrap();
    drop(f);

    let got = read_all(&p);
    assert_eq!(got.len(), 2, "the torn tail says nothing");
    assert!(matches!(got[1].1, CcpEvent::TurnEnd(_)));
    let log = ChatLog::journal(&p);
    assert_eq!(log.lines_before(None).unwrap().count(), 3, "the torn line is still a line, with no events");
    assert!(log.lines_before(None).unwrap().next().unwrap().unwrap().events.is_empty());
}

#[test]
fn reopening_carries_seq_on_and_never_joins_a_torn_line_to_new_ones() {
    let dir = tempfile::tempdir().unwrap();
    let p = path(dir.path());
    let mut w = JournalWriter::open(p.clone()).unwrap();
    w.append(chunk("a", 1)).unwrap();
    w.append(turn_end()).unwrap();
    drop(w);
    assert_eq!(JournalWriter::open(p.clone()).unwrap().next_seq(), 2, "a clean file resumes after its last seq");

    let torn = journal_fmt::encode(&JournalLine { seq: 2, ts: 5, event: chunk("torn", 2) });
    let mut f = OpenOptions::new().append(true).open(&p).unwrap();
    f.write_all(&torn.as_bytes()[..torn.len() - 6]).unwrap();
    drop(f);

    let mut w = JournalWriter::open(p.clone()).unwrap();
    assert_eq!(w.next_seq(), 2, "a torn line does not count");
    w.append(chunk("after", 3)).unwrap();
    w.append(turn_end()).unwrap();
    drop(w);

    let lines: Vec<JournalLine> = std::fs::read_to_string(&p).unwrap().lines().filter_map(journal_fmt::decode).collect();
    assert_eq!(lines.iter().map(|l| l.seq).collect::<Vec<_>>(), vec![0, 1, 2, 3], "the new lines read back whole");
    assert_eq!(lines[2].event, chunk("after", 3));
}

#[test]
fn dropping_the_writer_keeps_what_it_held() {
    let dir = tempfile::tempdir().unwrap();
    let p = path(dir.path());
    let mut w = JournalWriter::open(p.clone()).unwrap();
    w.append(chunk("held", 1)).unwrap();
    drop(w);
    assert_eq!(read_all(&p).len(), 1);
}

#[test]
fn a_claude_chat_writes_no_journal() {
    let dir = tempfile::tempdir().unwrap();
    assert!(writer_for(dir.path(), "claude-1", ChatSource::Claude).unwrap().is_none());
    assert!(!dir.path().join("journal").exists(), "not even the folder");

    let w = writer_for(dir.path(), "native-1", ChatSource::Native).unwrap().unwrap();
    assert_eq!(w.path(), path(dir.path()));
    assert!(writer_for(dir.path(), "../escape", ChatSource::Native).unwrap().is_none(), "an id that leaves the folder makes none");
}

#[test]
fn chat_log_open_reads_the_journal_when_the_chat_has_one_and_the_transcript_when_not() {
    let data = TempDataDir::new();
    let st = DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()));
    st.registry.upsert_interactive("native-open", Path::new("C:/work/none"), "p", "2026-12-15T00:00:00Z");
    st.registry.upsert_interactive("claude-open", Path::new("C:/work/none"), "p", "2026-12-15T00:00:00Z");
    let native = st.registry.get("native-open").unwrap();
    let claude = st.registry.get("claude-open").unwrap();

    let mut w = writer_for(data.path(), "native-open", ChatSource::Native).unwrap().unwrap();
    w.append(chunk("hi", 1)).unwrap();
    w.append(turn_end()).unwrap();
    let log = ChatLog::open(&native).unwrap();
    assert_eq!(log.path(), w.path());
    assert_eq!(log.lines_from(0, Partial::Take).unwrap().count(), 2);

    assert!(ChatLog::open(&claude).is_err(), "no journal, no transcript: nothing to read");
}
