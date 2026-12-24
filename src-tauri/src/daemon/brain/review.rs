//! The brain's session review: after a chat has gone quiet, ONE `claude -p` call on the subscription reads what Joe said
//! in the stretch since the last review, saves what the chat left unsaved (through the brain's own `remember`, recall
//! only) and checks the stretch against the saved rules. A rule it finds broken becomes a keep-or-drop CARD, never a
//! live rule (`feed`/`cards`).
//!
//! **Off by default** (`Settings` switch `brainReview`, and the brain itself must be on): every review spends Joe's
//! usage, so it is dark until he turns it on. What keeps the spend bounded, each held by a test in `review_tests.rs`:
//!
//! - **A daily cap** (`brainReviewDailyCap`, default [`DEFAULT_DAILY_CAP`]), counted when a review STARTS, so a failing
//!   or timed-out one costs its slot too. The count lives in `<data_dir>/brain-review.json`: a restart loop cannot
//!   reset it, and an unreadable file reads as "cap used for today", never as empty.
//! - **One at a time, once per chat.** A process-wide flag and an in-flight set of chat ids ([`begin`]) are taken before
//!   the task is spawned, so three triggers for one chat (an idle freeze, a finish, a tick) are one review.
//! - **A cursor that moves only on success.** It is the uuid of the last reviewed message (a resumed chat copies its
//!   history, so a byte offset would lie). A failure leaves it, and costs a per-chat backoff, then a park until the chat
//!   grows; three failures in a row pause every review for an hour.
//! - **A recursion guard.** The child runs with `CC_BRAIN_REVIEW=1`, and the daemon starts nothing while that is set in
//!   its own environment ([`guarded`]).
//! - **No Joe words, no review.** A message counts as his only when it contains words the provenance ledger holds as
//!   typed (`provenance::joes_words`); a restart empties the ledger, so a chat he has not written to since reads as
//!   having none, which is the closed side.
//!
//! What a review may write: notes through `remember` (a prompt of its own is never typed, so the brain saves them as
//! recall only and refuses any `replaces`), and up to three findings through the door (`review_ctl`), which become
//! candidate notes with a card. The same report lists what Joe said about himself or floated to make: up to 5 ideas, 8
//! details of ideas and 5 journal bullets, each kept only when its quote is found in the words he typed in the stretch,
//! and saved by the brain's `import --personal` as a recall-only note of source `agent` (`personal_rows_of`). They ride
//! the same one call: no new model call, and a stretch with none of his typed words never reaches the model. (The
//! brain refuses these three types from the child's own `remember`, so the report is the only way in.) Nothing else: no
//! file, shell or web tool exists in the child (`review_run::args`).
//!
//! **Off the record**: messages between Joe's "off the record" and "back on the record" (the brain's own phrases, ported
//! in `review_switch`) never reach the model, whichever stretch they fall in: the state is walked from the transcript's
//! start on every review. An off the ledger cannot attribute still turns it off; only his typed "back on" turns it on.
//!
//! **Client repositories are never reviewed** (`review_clients`): a chat whose repository has a remote on the person's
//! `refs/client-repos.txt` is skipped before its transcript is read, by the same remote match the brain uses. A missing
//! or unreadable list skips every chat, and so does a git that cannot run. A worktree whose main checkout moved is read
//! from its own `.git` file, else skipped; every chat is also judged by the checkouts its transcript shows it worked in
//! (a client's one skips it; `$HOME`, `%USERPROFILE%`, `/mnt/c` paths and a relative `cd` are resolved first), and one
//! launched outside every repository needs a personal one among them. A repository with no remote is unknown and skipped.
//! The check runs on a blocking thread under a timeout, and a timeout is a skip. Each skip is counted in the state file
//! (`client_skips`), and so is each look let through on a readable but empty list (`empty_list_looks`): "no clients" is
//! believed but reported, as a warning in the log with the running total.
//!
//! Skipped chats: Jarvis and its workers, subs (their rows go in through `feed`), a chat moving under a main chat,
//! external chats, a chat that lives on or is mirrored from another machine, ended or closing chats, anything with a
//! turn open, work in flight or held messages, an account at its limit, and a freeze that is not the idle sweep's own.

use super::feed::{self, BrainImport};
use super::review_clients;
use super::review_ctl::{self, DoorGuard, Report, ReviewCtl, Said};
use super::review_run::{self, End, Launch, ReviewHost};
use super::review_switch::{self, Origin};
use crate::daemon::brain::cards::{self, BrainVerbs};
use crate::daemon::state::DaemonState;
use crate::sessions::kinds::InstanceKind;
use crate::types::Instance;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// Joe's switch in Settings, in `Settings.extra` (the frontend writes the same key). Off when absent.
pub const SETTING_KEY: &str = "brainReview";
/// The optional cap override in `Settings.extra`.
pub const CAP_KEY: &str = "brainReviewDailyCap";
pub const DEFAULT_DAILY_CAP: u32 = 8;

/// The client check looks at up to 50 checkouts with a few git calls each; a git that has not answered by now is hung.
const CLIENT_CHECK_TIMEOUT: Duration = Duration::from_secs(60);

/// A chat must have been silent this long (its transcript's last write) before it is reviewed.
const QUIET_SECS: i64 = 10 * 60;
/// A chat silent for longer than this is old news: turning the switch on does not review last week's chats.
const MAX_AGE_SECS: i64 = 12 * 3600;
/// The same chat is not looked at again sooner than this, whatever it did.
const MIN_GAP_SECS: i64 = 30 * 60;
const BACKOFF_BASE_SECS: i64 = 30 * 60;
const BACKOFF_MAX_SECS: i64 = 6 * 3600;
/// Failures in a row after which a chat waits for new messages instead of for the clock.
const MAX_FAILS: u32 = 3;
/// Failed starts or reviews in a row, across chats, after which every review waits [`GLOBAL_PAUSE_SECS`]: a broken
/// account or plugin must not be retried chat by chat.
const GLOBAL_FAILS: u32 = 3;
const GLOBAL_PAUSE_SECS: i64 = 3600;
/// What goes to the model: the newest messages that fit.
const MAX_CHARS: usize = 40_000;
const MAX_MSG: usize = 3_000;
const MAX_PROGRAM_MSG: usize = 400;
/// A transcript larger than this is not read (the review would be the least of its problems).
const MAX_TRANSCRIPT_BYTES: u64 = 64 * 1024 * 1024;
const MAX_MARKS: usize = 400;
/// Typed words shorter than this are matched as a whole message only.
const SHORT_WORDS: usize = 12;

pub(crate) fn wanted(settings: &crate::types::Settings) -> bool {
    settings.brain_enabled() && settings.brain_review()
}

/// True while `CC_BRAIN_REVIEW` is set in this process's environment: something started a daemon (or a test) inside a
/// review's child, or by hand. No review starts then. A belt only: the child gets no tool that could start one, and it is
/// no registry chat, which is what actually keeps a review from reviewing itself.
pub(crate) fn guarded() -> bool {
    std::env::var_os(review_run::GUARD_ENV).is_some_and(|v| !v.is_empty())
}

// ---- the state file -----------------------------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct Mark {
    /// The uuid of the last message a review (or a skip) has covered.
    #[serde(default)]
    pub cursor: String,
    /// Unix seconds of the last attempt or skip: the gap before the next look counts from here.
    #[serde(default)]
    pub at: i64,
    #[serde(default)]
    pub fails: u32,
    #[serde(default)]
    pub retry_at: i64,
    /// The last message of the stretch that failed; a chat that failed [`MAX_FAILS`] times waits until this changes.
    #[serde(default)]
    pub failed_tail: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct State {
    /// The local day the count is for.
    #[serde(default)]
    pub day: String,
    /// Reviews started on `day`.
    #[serde(default)]
    pub count: u32,
    #[serde(default)]
    pub pause_until: i64,
    #[serde(default)]
    pub global_fails: u32,
    /// Looks at chats that ended unread because they are a client's (or the client list could not be trusted), in
    /// total: a chat looked at again after its gap counts again. The review's own status: a nonzero count with the switch on is the proof the guard is working.
    #[serde(default)]
    pub client_skips: u32,
    /// Looks at chats that were let through only because the client list was readable and held no client. A nonzero
    /// count means nothing was checked for those looks: the person should see it and confirm the list is meant to be empty.
    #[serde(default)]
    pub empty_list_looks: u32,
    #[serde(default)]
    pub chats: BTreeMap<String, Mark>,
}

fn state_path(root: &Path) -> PathBuf {
    root.join("brain-review.json")
}

/// Serialises every read-modify-write of the file.
static STATE_LOCK: Mutex<()> = Mutex::new(());

/// The stored state for `today`, or None when it cannot be read (the review waits). A file that is not our JSON is kept
/// as `.bad` and read as "the cap is used up for today": starting from zero would let a corrupt file reset the cap.
fn load(root: &Path, today: &str, cap: u32) -> Option<State> {
    let path = state_path(root);
    let mut state = match std::fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str::<State>(&text) {
            Ok(s) => s,
            Err(_) => {
                let bad = path.with_extension("json.bad");
                log::warn!("brain review: {} is not readable, kept as {}; no review starts today", path.display(), bad.display());
                let _ = std::fs::rename(&path, &bad);
                // Written at once: left in memory only, the next tick would find no file, read "empty" and hand the
                // cap back, with every chat's cursor gone. A file that cannot be written means no review.
                let mut used = State { day: today.to_string(), count: cap, ..State::default() };
                if !save(root, &mut used) {
                    return None;
                }
                used
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => State::default(),
        Err(_) => return None,
    };
    // A day that is not later than the stored one (the clock or the zone moved back) is the same day: only a later date
    // hands the cap back.
    if today > state.day.as_str() {
        state.day = today.to_string();
        state.count = 0;
    }
    Some(state)
}

fn save(root: &Path, state: &mut State) -> bool {
    if state.chats.len() > MAX_MARKS {
        let mut by_age: Vec<(i64, String)> = state.chats.iter().map(|(k, m)| (m.at, k.clone())).collect();
        by_age.sort();
        for (_, id) in by_age.into_iter().take(state.chats.len() - MAX_MARKS) {
            state.chats.remove(&id);
        }
    }
    let Ok(json) = serde_json::to_string(state) else { return false };
    match std::fs::create_dir_all(root).and_then(|()| crate::util::write_json_atomic(&state_path(root), &json)) {
        Ok(()) => true,
        Err(e) => {
            log::warn!("brain review: its state file was not saved: {e}");
            false
        }
    }
}

/// Reads the state, applies `f`, writes it back; the result of `f` and whether the write landed. None when the state
/// could not be read.
fn edit<T>(root: &Path, today: &str, cap: u32, f: impl FnOnce(&mut State) -> T) -> Option<(T, bool)> {
    let _guard = STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load(root, today, cap)?;
    let out = f(&mut state);
    let saved = save(root, &mut state);
    Some((out, saved))
}

/// The state as it stands, for the sweep's choice (not written back).
fn read(root: &Path, today: &str, cap: u32) -> Option<State> {
    let _guard = STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load(root, today, cap)
}

fn backoff_secs(fails: u32) -> i64 {
    BACKOFF_BASE_SECS.saturating_mul(1 << fails.saturating_sub(1).min(8)).min(BACKOFF_MAX_SECS)
}

// ---- which chat -----------------------------------------------------------------------------------------------------

/// What the row cannot say by itself.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct Facts {
    /// A peer machine owns this chat (it is mirrored here).
    pub mirrored: bool,
    pub compacting: bool,
    /// The chat is frozen by the idle sweep itself (nothing else about it changed).
    pub idle_frozen: bool,
    pub now_ts: i64,
}

/// Why a chat may not be reviewed now; `None` means it may.
pub(crate) fn blocker(i: &Instance, f: &Facts) -> Option<&'static str> {
    if !matches!(i.kind, InstanceKind::Interactive) {
        return Some("not an interactive chat");
    }
    if i.jarvis || i.worker_of.is_some() {
        return Some("Jarvis or a Jarvis worker");
    }
    // A sub's rows reach the brain through `feed`. A chat moving under a main chat is not quiet either: its turn is
    // still running as a plain chat until `subchats::adopt` completes the move.
    if i.subchat_of.is_some() || i.subchat_moving || i.turning_main.is_some() {
        return Some("a sub, or moving under a main chat");
    }
    if i.machine.is_some() || f.mirrored {
        return Some("lives on another machine");
    }
    if i.ended_at.is_some() || i.end_reason.is_some() || i.closing {
        return Some("ended or closing");
    }
    if i.frozen && !f.idle_frozen {
        return Some("frozen by a limit or by Joe");
    }
    if i.busy || f.compacting {
        return Some("working");
    }
    // `none`, `done` and `question` mean nothing is owed from the chat; anything else is a turn still open.
    if !matches!(i.awaiting.as_deref(), None | Some("done") | Some("question")) {
        return Some("a turn is open");
    }
    if i.local_task_running {
        return Some("a background task runs");
    }
    if i.held_count > 0 {
        return Some("it has held messages");
    }
    if i.rate_limited_resets_at.is_some_and(|t| t > f.now_ts) {
        return Some("its account is at a limit");
    }
    None
}

/// Whether a chat silent for `age_secs` is due: quiet long enough, not old news, past its gap and its backoff.
pub(crate) fn due(mark: Option<&Mark>, age_secs: i64, now: i64) -> bool {
    if age_secs < QUIET_SECS || age_secs > MAX_AGE_SECS {
        return false;
    }
    match mark {
        None => true,
        Some(m) => now >= m.retry_at && now - m.at >= MIN_GAP_SECS,
    }
}

// ---- one at a time ----------------------------------------------------------------------------------------------------

/// One review in the whole process.
static RUNNING: AtomicBool = AtomicBool::new(false);
/// The chats a review is claimed for. Belt and braces with [`RUNNING`]: a second trigger for the same chat is refused
/// by name even if the flag logic is ever loosened.
static CLAIMED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

/// Held for the length of a review; dropping it (on any exit, a dropped task included) frees both claims.
pub(crate) struct InFlight(String);

/// Claims the one review slot for `chat`. None while any review runs or `chat` is claimed.
pub(crate) fn begin(chat: &str) -> Option<InFlight> {
    if RUNNING.swap(true, Ordering::AcqRel) {
        return None;
    }
    let mut claimed = CLAIMED.lock().unwrap_or_else(|e| e.into_inner());
    if !claimed.get_or_insert_with(HashSet::new).insert(chat.to_string()) {
        RUNNING.store(false, Ordering::Release);
        return None;
    }
    Some(InFlight(chat.to_string()))
}

impl Drop for InFlight {
    fn drop(&mut self) {
        if let Some(set) = CLAIMED.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            set.remove(&self.0);
        }
        RUNNING.store(false, Ordering::Release);
    }
}

// ---- the stretch --------------------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Who {
    Joe,
    Claude,
    Program,
}

struct Rec {
    uuid: String,
    who: Who,
    text: String,
}

fn content_text(content: &Value) -> String {
    match content {
        Value::String(s) => s.clone(),
        Value::Array(blocks) => blocks
            .iter()
            .filter(|b| b.get("type").and_then(Value::as_str) == Some("text"))
            .filter_map(|b| b.get("text").and_then(Value::as_str))
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

fn clip(text: &str, max: usize) -> String {
    let t = text.trim();
    if t.chars().count() <= max {
        return t.to_string();
    }
    format!("{} [cut]", t.chars().take(max).collect::<String>())
}

/// The text messages of a transcript, in order, each marked by who wrote it. A user message is Joe's only through the
/// words `joes` says he typed; the words shown are those, never the program text around them.
fn records(jsonl: &str, joes: &[String]) -> Vec<Rec> {
    let typed: Vec<&str> = joes.iter().map(|j| j.trim()).filter(|j| j.chars().count() >= 2).collect();
    // A short word ("ok", "no") is found by `contains` in any program text; it counts only as the whole message.
    let is_his = |text: &str, t: &str| if t.chars().count() >= SHORT_WORDS { text.contains(t) } else { text.trim() == t };
    let mut out = Vec::new();
    for line in jsonl.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        if ["isMeta", "isSidechain", "isCompactSummary"].iter().any(|k| v.get(k).and_then(Value::as_bool) == Some(true)) {
            continue;
        }
        let Some(uuid) = v.get("uuid").and_then(Value::as_str).filter(|u| !u.is_empty()) else { continue };
        let role = v.get("type").and_then(Value::as_str).unwrap_or("");
        if role != "user" && role != "assistant" {
            continue;
        }
        let text = v.pointer("/message/content").map(content_text).unwrap_or_default();
        if text.trim().is_empty() {
            continue;
        }
        let (who, text) = if role == "assistant" {
            (Who::Claude, text)
        } else if let Some(words) = typed.iter().filter(|t| is_his(&text, t)).max_by_key(|t| t.len()) {
            (Who::Joe, (*words).to_string())
        } else {
            (Who::Program, text)
        };
        out.push(Rec { uuid: uuid.to_string(), who, text });
    }
    out
}

/// Message text with every square bracket turned into a parenthesis: the speaker tags are the only bracketed words the
/// model is told to trust, and Claude's or a program's text is not Joe's. Matching the tag names instead would leave the
/// spellings that read as one (`[Joe]`, zero-width letters, lookalike letters); no bracket, no tag.
fn defang(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '[' | '\u{FF3B}' => '(',
            ']' | '\u{FF3D}' => ')',
            c => c,
        })
        .collect()
}

fn render(r: &Rec) -> String {
    match r.who {
        Who::Joe => format!("[JOE] {}", clip(&defang(&r.text), MAX_MSG)),
        Who::Claude => format!("[CLAUDE] {}", clip(&defang(&r.text), MAX_MSG)),
        Who::Program => format!("[PROGRAM] {}", clip(&defang(&r.text), MAX_PROGRAM_MSG)),
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Stretch {
    /// Nothing past the cursor.
    Nothing,
    /// The cursor's message is not in the transcript any more (it was rewritten): the review starts over from here.
    Lost { tail: String },
    Found(Found),
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Found {
    /// The tagged messages the model reads, oldest first.
    pub text: String,
    /// The last message past the cursor: where the cursor goes when the review succeeds.
    pub tail: String,
    /// At least one of the messages kept is Joe's.
    pub has_joe: bool,
    /// The words of the messages kept that are Joe's: what a quote in the report is checked against.
    pub joe_texts: Vec<String>,
}

/// The stretch of `jsonl` past `cursor` (empty: from the start), cut to the newest messages that fit.
pub(crate) fn read_stretch(jsonl: &str, cursor: &str, joes: &[String]) -> Stretch {
    let recs = records(jsonl, joes);
    let Some(last) = recs.last() else { return Stretch::Nothing };
    let start = if cursor.is_empty() {
        0
    } else {
        match recs.iter().position(|r| r.uuid == cursor) {
            Some(at) => at + 1,
            None => return Stretch::Lost { tail: last.uuid.clone() },
        }
    };
    let new = &recs[start..];
    let Some(tail) = new.last().map(|r| r.uuid.clone()) else { return Stretch::Nothing };
    // Off the record: the switch state is walked from the transcript's start, so a stretch that begins while Joe is still
    // off (he went off in an earlier one) loses its messages from the first. Claude's own text never flips it.
    let origin = |r: &Rec| match r.who {
        Who::Joe => Origin::Joe,
        Who::Program if r.text.chars().count() <= review_switch::PLAIN_MAX && !r.text.contains('<') => Origin::Plain,
        _ => Origin::Other,
    };
    let msgs: Vec<(&str, Origin)> = recs.iter().map(|r| (r.text.as_str(), origin(r))).collect();
    let left_out = review_switch::left_out(&msgs);
    let mut kept: Vec<&Rec> = Vec::new();
    let mut size = 0;
    for (r, _) in new.iter().zip(&left_out[start..]).rev().filter(|(_, out)| !**out) {
        let n = render(r).chars().count() + 2;
        if !kept.is_empty() && size + n > MAX_CHARS {
            break;
        }
        size += n;
        kept.push(r);
    }
    kept.reverse();
    let joe_texts: Vec<String> = kept.iter().filter(|r| r.who == Who::Joe).map(|r| r.text.clone()).collect();
    let has_joe = !joe_texts.is_empty();
    let text = kept.iter().map(|r| render(r)).collect::<Vec<_>>().join("\n\n");
    Stretch::Found(Found { text, tail, has_joe, joe_texts })
}

fn read_transcript(path: &Path) -> Option<String> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > MAX_TRANSCRIPT_BYTES {
        return None;
    }
    String::from_utf8_lossy(&std::fs::read(path).ok()?).into_owned().into()
}

fn age_secs(path: &Path, now: i64) -> Option<i64> {
    let modified = std::fs::metadata(path).ok()?.modified().ok()?;
    let at = modified.duration_since(std::time::UNIX_EPOCH).ok()?.as_secs() as i64;
    Some((now - at).max(0))
}

// ---- the run ------------------------------------------------------------------------------------------------------

/// What one review did, for the tests and the log.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// Nothing past the cursor, or the transcript could not be read.
    Nothing,
    /// The cursor's message was gone: the cursor moved to the end, no model was called.
    Rebaselined,
    /// Nothing in the stretch was Joe's: the cursor moved, no model was called.
    NoJoe,
    /// Three failures in a row and nothing new since.
    Parked,
    /// The daily cap is used up, or reviews are paused after repeated failures.
    Capped,
    /// The state file could not be read or written.
    NoState,
    /// The chat is a client's, or the client list could not be read: nothing of it was read, no model was called.
    ClientSkipped,
    Reviewed { breaks: usize, cards: usize },
    Failed(&'static str),
}

/// Today's date and the clock, injectable so a test can roll the day.
#[derive(Clone, Copy)]
pub(crate) struct Clock {
    pub ts: i64,
    pub day: [u8; 10],
}

impl Clock {
    pub(crate) fn real() -> Self {
        let now = chrono::Local::now();
        Self::at(now.timestamp(), &now.format("%Y-%m-%d").to_string())
    }

    pub(crate) fn at(ts: i64, day: &str) -> Self {
        let mut d = [b'0'; 10];
        for (slot, b) in d.iter_mut().zip(day.bytes()) {
            *slot = b;
        }
        Self { ts, day: d }
    }

    pub(crate) fn day(&self) -> &str {
        std::str::from_utf8(&self.day).unwrap_or("")
    }
}

/// Everything a review needs from outside. The real one is [`Deps::real`]; tests stand in for each part.
pub(crate) struct Deps {
    pub host: Arc<dyn ReviewHost>,
    pub brain: Arc<dyn BrainImport>,
    pub verbs: Arc<dyn BrainVerbs>,
    pub transcript: Box<dyn Fn(&Instance) -> Option<PathBuf> + Send + Sync>,
    pub joes: Box<dyn Fn(&str) -> Vec<String> + Send + Sync>,
    pub clock: Box<dyn Fn() -> Clock + Send + Sync>,
    /// The installed brain's `scripts/brain.py`.
    pub brain_script: Box<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    pub vault: Box<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    /// The person's client list, read afresh for each chat (an edit to it takes effect at once).
    pub client_list: Box<dyn Fn() -> review_clients::ClientList + Send + Sync>,
    /// What a folder is (a repository with its remote URLs, or none); None when that could not be told (the chat is skipped).
    pub remotes: Box<dyn Fn(&Path) -> Option<review_clients::Folder> + Send + Sync>,
    /// How long the client check (git calls and a transcript read) may take before the chat is treated as a client's.
    pub client_check_timeout: Duration,
}

impl Deps {
    pub(crate) fn real(state: &Arc<DaemonState>) -> Arc<Self> {
        let registry = state.registry.clone();
        Arc::new(Self {
            host: Arc::new(review_run::ClaudeHost),
            brain: Arc::new(feed::Installed),
            verbs: Arc::new(cards::Installed),
            transcript: Box::new(move |i| crate::context_status::resolve_transcript(&registry, &i.session_id)),
            joes: Box::new(crate::daemon::provenance::joes_words),
            clock: Box::new(Clock::real),
            brain_script: Box::new(|| crate::daemon::methods::brain_health::plugin_script(&dirs::home_dir()?.join(".claude"))),
            vault: Box::new(crate::people::vault_dir),
            client_list: Box::new(review_clients::real_list),
            remotes: Box::new(review_clients::locate),
            client_check_timeout: CLIENT_CHECK_TIMEOUT,
        })
    }
}

/// The finding rows the brain's `import` takes: candidates only, no status, keyed by the chat and the words so a
/// second report of the same break is one note.
fn rows_of(chat: &str, report: &Report) -> Vec<Value> {
    report
        .breaks
        .iter()
        .map(|b| {
            let digest = Sha256::digest(format!("{chat}\n{}", b.statement.to_lowercase()).as_bytes());
            let hex: String = digest.iter().take(8).map(|x| format!("{x:02x}")).collect();
            let key = format!("review-{}-{hex}", chat.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect::<String>());
            // The model's claim, not a checked fact: nothing here compares it with a saved note.
            let why = if b.why.is_empty() { "a session review thinks it broke a saved note (not checked)".to_string() } else { format!("a session review thinks it broke a saved note (not checked): {}", b.why) };
            json!({
                "key": key,
                "type": "lesson",
                "statement": b.statement,
                "confidence": "inferred",
                "quote": "",
                "why": why,
            })
        })
        .collect()
}

/// A quote shorter than this proves nothing about where it came from.
const MIN_QUOTE: usize = 6;

/// Text as compared for a quote: the brackets turned to parentheses as the model saw them, whitespace folded, case folded.
fn fold(text: &str) -> String {
    defang(text).split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// True when `quote` is a stretch of something Joe typed. Nothing the model writes is saved on its own say: an idea, a
/// detail or a bullet whose quote is not in his words (it came from Claude, a program, or the model's own head) is dropped.
fn typed_by_joe(quote: &str, joe_folded: &[String]) -> bool {
    let q = fold(quote);
    q.chars().count() >= MIN_QUOTE && joe_folded.iter().any(|j| j.contains(&q))
}

fn key_of(chat: &str, kind: &str, statement: &str) -> String {
    let digest = Sha256::digest(format!("{chat}\n{kind}\n{}", statement.to_lowercase()).as_bytes());
    let hex: String = digest.iter().take(8).map(|x| format!("{x:02x}")).collect();
    format!("review-{kind}-{}-{hex}", chat.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect::<String>())
}

/// The rows the brain's `import --personal` takes: the report's ideas, then its details (an idea has to be saved before a
/// detail can name it), then its journal bullets, each only when its quote is found in what Joe typed. The brain makes
/// every one a recall-only note of source `agent`; a row carries no source, status or `replaces` of its own, and the
/// brain drops any it was handed. At most the door's caps, kept again here so the report's shape is not the only guard.
fn personal_rows_of(chat: &str, report: &Report, joes: &[String]) -> Vec<Value> {
    let joe_folded: Vec<String> = joes.iter().map(|j| fold(j)).collect();
    let mut rows = Vec::new();
    let mut add = |kind: &str, said: &Said, extra: Value| {
        if !typed_by_joe(&said.quote, &joe_folded) {
            return;
        }
        let mut row = json!({
            "key": key_of(chat, kind, &said.statement),
            "type": kind,
            "statement": said.statement,
            "confidence": "inferred",
            "quote": said.quote,
        });
        if let (Some(o), Some(e)) = (row.as_object_mut(), extra.as_object()) {
            o.extend(e.clone());
        }
        rows.push(row);
    };
    for s in report.ideas.iter().take(review_ctl::MAX_IDEAS) {
        add("idea", s, json!({"kind": s.kind}));
    }
    for s in report.details.iter().take(review_ctl::MAX_DETAILS) {
        add("detail", s, json!({"about": s.about}));
    }
    for s in report.journal.iter().take(review_ctl::MAX_JOURNAL) {
        add("journal", s, json!({}));
    }
    rows
}

/// What the report said about the person goes to the brain as recall-only notes (one import, off the runtime's threads).
/// Returns how many the brain took. A brain that did not run loses them: the cursor has moved, and the next stretch is a
/// different one.
async fn file_personal(deps: &Deps, chat: &str, cwd: &Path, vault: &Path, report: &Report, joes: &[String]) -> usize {
    let rows = personal_rows_of(chat, report, joes);
    if rows.is_empty() {
        return 0;
    }
    let (brain, dir, vault) = (deps.brain.clone(), cwd.to_path_buf(), vault.to_path_buf());
    let reply = tokio::task::spawn_blocking(move || feed::import_personal_alone(brain.as_ref(), &dir, &vault, &rows)).await.ok().flatten();
    let Some(reply) = reply.filter(|r| r.get("ok").and_then(Value::as_bool) == Some(true)) else {
        log::info!("brain review: the brain did not take {chat}'s notes about the person");
        return 0;
    };
    reply.get("imported").and_then(Value::as_array).map_or(0, Vec::len)
}

/// Reviews `chat` once: the whole path from the stretch to the cursor. Never panics on a bad transcript.
pub(crate) async fn review_chat(state: &Arc<DaemonState>, root: &Path, chat: &Instance, deps: &Arc<Deps>, cap: u32) -> Outcome {
    let id = chat.session_id.clone();
    let clock = (deps.clock)();
    let (now, today) = (clock.ts, clock.day().to_string());
    // First, before any transcript is read: client work must never reach the model or the notes. Not asked of a chat the
    // later checks would skip anyway, but cheap (one list read, one git call), so it is simply asked of every chat.
    let list = (deps.client_list)();
    if !list.broken && list.slugs.is_empty() {
        // A readable list with no client in it is believed (the person may truly have none), but it is the one answer a
        // wrong file can fake, so every look it governed is counted in the status next to the skips.
        note_empty_list(root, &today, cap, &id);
    }
    if let Some(why) = client_skip(deps, &list, chat).await {
        let _ = edit(root, &today, cap, |s| {
            s.client_skips += 1;
            s.chats.entry(id.clone()).or_default().at = now;
        });
        log::info!("brain review: {id} skipped, {why}");
        return Outcome::ClientSkipped;
    }
    let Some(path) = (deps.transcript)(chat) else { return Outcome::Nothing };
    let Some(jsonl) = tokio::task::spawn_blocking(move || read_transcript(&path)).await.ok().flatten() else {
        touch(root, &today, cap, &id, now);
        return Outcome::Nothing;
    };
    let joes = (deps.joes)(&id);
    let Some((mark, _)) = edit(root, &today, cap, |s| s.chats.get(&id).cloned().unwrap_or_default()) else { return Outcome::NoState };
    let found = match read_stretch(&jsonl, &mark.cursor, &joes) {
        Stretch::Nothing => {
            touch(root, &today, cap, &id, now);
            return Outcome::Nothing;
        }
        Stretch::Lost { tail } => {
            move_cursor(root, &today, cap, &id, &tail, now, false);
            return Outcome::Rebaselined;
        }
        Stretch::Found(f) => f,
    };
    if mark.fails >= MAX_FAILS && mark.failed_tail == found.tail {
        touch(root, &today, cap, &id, now);
        return Outcome::Parked;
    }
    if !found.has_joe {
        move_cursor(root, &today, cap, &id, &found.tail, now, false);
        return Outcome::NoJoe;
    }
    // The sweep chose this chat a moment ago, from a row that may have changed while the transcript was read.
    let Some(row) = state.registry.get(&id) else { return Outcome::Nothing };
    let f = facts_for(state, &row, now).await;
    if blocker(&row, &f).is_some() {
        return Outcome::Nothing;
    }
    // A folder that is gone (a removed sub worktree) cannot start a child; that is not the account failing, so it must
    // not count toward the global pause.
    if !chat.cwd.is_dir() {
        touch(root, &today, cap, &id, now);
        return Outcome::Nothing;
    }
    let (Some(brain_script), Some(vault)) = ((deps.brain_script)(), (deps.vault)()) else {
        return fail(root, &today, cap, &id, &found.tail, now, "no brain plugin or vault", false);
    };
    // The slot is taken, and written, BEFORE the model is called: whatever happens next has spent it.
    let started = edit(root, &today, cap, |s| {
        if s.count >= cap || now < s.pause_until {
            return false;
        }
        s.count += 1;
        s.chats.entry(id.clone()).or_default().at = now;
        true
    });
    match started {
        None => return Outcome::NoState,
        Some((false, _)) => return Outcome::Capped,
        // A count that could not be written is a count a restart forgets: no review.
        Some((true, false)) => return Outcome::NoState,
        Some((true, true)) => {}
    }
    let ctl = ReviewCtl::new();
    let _door = DoorGuard::open(&ctl);
    let launch = Launch { chat_id: id.clone(), cwd: chat.cwd.clone(), account_id: chat.account_id.clone(), stretch: found.text.clone(), brain_script, vault: vault.clone() };
    let watch = state.clone();
    let keep_going = move || wanted(&watch.settings.snapshot()) && !guarded();
    let end = deps.host.run(&launch, ctl.clone(), &keep_going).await;
    let report = ctl.report();
    match (&end, report) {
        // A door that stopped a model for spamming after its report still holds a good report (the first one stands and
        // its shape is bounded): throwing it away would review the same stretch again and spend another slot.
        // A run that ended with an error after it had reported (a late crash, a non-zero exit) holds the same good report.
        // A timeout after the report holds the same good report. A switch-off does not: Joe turned the review off, so
        // nothing more is written for that chat (the `Stopped` arm below).
        (End::Exited { .. } | End::Aborted | End::TimedOut, Some(report)) => {
            move_cursor(root, &today, cap, &id, &found.tail, now, true);
            let cards = file_findings(state, deps, &id, &chat.cwd, &report).await;
            let own = file_personal(deps, &id, &chat.cwd, &vault, &report, &found.joe_texts).await;
            log::info!("brain review: {id} reviewed, {} findings, {cards} cards, {own} notes about the person", report.breaks.len());
            // The review's notes are all written by now: commit them at once, the push waits for the sweep.
            super::vault_commit::after_review(state);
            Outcome::Reviewed { breaks: report.breaks.len(), cards }
        }
        (End::StartFailed, _) => fail(root, &today, cap, &id, &found.tail, now, "the child did not start", true),
        (End::Exited { .. }, _) => fail(root, &today, cap, &id, &found.tail, now, "it ended without a report", true),
        (End::TimedOut, _) => fail(root, &today, cap, &id, &found.tail, now, "it timed out", true),
        (End::Aborted, _) => fail(root, &today, cap, &id, &found.tail, now, "the door stopped it", true),
        // Joe turned the review off while it ran: his choice, not the account failing. Three of these in a row must not
        // pause every review for an hour, so nothing counts against the chat or the global tally.
        (End::Stopped, _) => {
            touch(root, &today, cap, &id, now);
            log::info!("brain review: {id} stopped, the switch went off; its cursor stays");
            Outcome::Failed("the switch went off")
        }
    }
}

/// Why `chat` may not be reviewed because of where it lives, None when it may.
///
/// The git calls and the transcript read run on a blocking thread under [`Deps::client_check_timeout`]: they must not
/// stall the runtime, and a git that hangs is "could not be told", which is a client's (fail closed), never a pass.
async fn client_skip(deps: &Arc<Deps>, list: &review_clients::ClientList, chat: &Instance) -> Option<&'static str> {
    let (own_deps, list, chat) = (deps.clone(), list.clone(), chat.clone());
    let work = tokio::task::spawn_blocking(move || {
        review_clients::skip_reason(
            &list,
            || (own_deps.remotes)(&chat.cwd),
            || {
                let jsonl = read_transcript(&(own_deps.transcript)(&chat)?)?;
                Some(review_clients::touched_roots(&jsonl, &chat.cwd)?.iter().map(|root| (own_deps.remotes)(root)).collect())
            },
        )
    });
    match tokio::time::timeout(deps.client_check_timeout, work).await {
        Ok(Ok(why)) => why,
        Ok(Err(_)) => Some("the client check did not finish"),
        Err(_) => Some("the client check timed out"),
    }
}

/// Counts one look let through on a readable, empty client list and says so in the log with the running total, so a
/// wrong file that named no client does not pass unnoticed. The message, for the test.
fn note_empty_list(root: &Path, today: &str, cap: u32, id: &str) -> String {
    let total = edit(root, today, cap, |s| {
        s.empty_list_looks += 1;
        s.empty_list_looks
    })
    .map_or_else(|| "an unknown number of".to_string(), |(n, _)| n.to_string());
    let msg = format!("brain review: {id} reviewed on an empty client list; nothing was checked ({total} such looks so far)");
    log::warn!("{msg}");
    msg
}

/// The cursor of `chat` moves to `tail`; its failure record is cleared. `reviewed` is a real, successful model call: only
/// that clears the global failure count (a skip costs nothing and says nothing about the account).
fn move_cursor(root: &Path, today: &str, cap: u32, chat: &str, tail: &str, now: i64, reviewed: bool) {
    let _ = edit(root, today, cap, |s| {
        let m = s.chats.entry(chat.to_string()).or_default();
        *m = Mark { cursor: tail.to_string(), at: now, ..Mark::default() };
        if reviewed {
            s.global_fails = 0;
        }
    });
}

/// A look that led to no review (nothing new, unreadable, parked): the chat waits out the gap again, so the sweep's
/// freshest-first pick moves on to the next chat instead of choosing this one every tick.
fn touch(root: &Path, today: &str, cap: u32, chat: &str, now: i64) {
    let _ = edit(root, today, cap, |s| s.chats.entry(chat.to_string()).or_default().at = now);
}

/// A review that did not finish: the cursor stays, the chat backs off, and enough failures in a row pause every review.
#[allow(clippy::too_many_arguments)]
fn fail(root: &Path, today: &str, cap: u32, chat: &str, tail: &str, now: i64, why: &'static str, counted: bool) -> Outcome {
    let _ = edit(root, today, cap, |s| {
        let m = s.chats.entry(chat.to_string()).or_default();
        m.fails += 1;
        m.at = now;
        m.retry_at = now + backoff_secs(m.fails);
        m.failed_tail = tail.to_string();
        s.global_fails += 1;
        if s.global_fails >= GLOBAL_FAILS {
            s.pause_until = now + GLOBAL_PAUSE_SECS;
            s.global_fails = 0;
        }
    });
    log::info!("brain review: {chat} failed ({why}); its cursor stays{}", if counted { "" } else { ", no call was made" });
    Outcome::Failed(why)
}

/// The report's findings become candidate notes (one import, off the runtime's threads) and their cards are shown in the
/// reviewed chat. A card that cannot be shown now waits in the brain, which posts it again at the next SessionStart.
async fn file_findings(state: &Arc<DaemonState>, deps: &Deps, chat: &str, cwd: &Path, report: &Report) -> usize {
    let rows = rows_of(chat, report);
    if rows.is_empty() {
        return 0;
    }
    let (brain, dir) = (deps.brain.clone(), cwd.to_path_buf());
    let reply = tokio::task::spawn_blocking(move || feed::import_alone(brain.as_ref(), &dir, &rows)).await.ok().flatten();
    let Some(reply) = reply else {
        log::info!("brain review: the brain did not take {chat}'s findings");
        return 0;
    };
    let mut shown = 0;
    for id in feed::cards_of(&reply) {
        match cards::post_in(state, chat, &id, deps.verbs.clone(), Some(cwd.to_path_buf()), cards::Origin::Review).await {
            Ok(_) => shown += 1,
            Err(why) => log::info!("brain review: card {id} was not shown now: {why}"),
        }
    }
    shown
}

// ---- the sweep ----------------------------------------------------------------------------------------------------

async fn facts_for(state: &Arc<DaemonState>, i: &Instance, now_ts: i64) -> Facts {
    let mut f = Facts { now_ts, ..Facts::default() };
    if blocker(i, &f).is_some() && !i.frozen {
        return f;
    }
    f.mirrored = crate::daemon::machines::mirrored_owner(state, &i.session_id).is_some();
    f.compacting = crate::daemon::subchats::compaction::is_compacting(&i.session_id);
    f.idle_frozen = i.frozen && crate::daemon::subchats::idle_freeze::is_idle_freeze(i, now_ts);
    f
}

/// The watchdog tick's hook. Returns at once: the review runs in a task, one at a time.
pub async fn sweep(state: &Arc<DaemonState>) {
    if !wanted(&state.settings.snapshot()) || guarded() {
        return;
    }
    let Ok(root) = crate::settings::paths::data_dir() else { return };
    let deps = Deps::real(state);
    let _ = sweep_with(state, &root, deps).await;
}

/// [`sweep`] with its parts handed in. The review task, when one started.
pub(crate) async fn sweep_with(state: &Arc<DaemonState>, root: &Path, deps: Arc<Deps>) -> Option<tokio::task::JoinHandle<Outcome>> {
    let settings = state.settings.snapshot();
    if !wanted(&settings) || guarded() || RUNNING.load(Ordering::Acquire) {
        return None;
    }
    let cap = settings.brain_review_cap();
    let clock = (deps.clock)();
    let mut candidates: Vec<Instance> = Vec::new();
    for i in state.registry.list() {
        let f = facts_for(state, &i, clock.ts).await;
        if blocker(&i, &f).is_none() {
            candidates.push(i);
        }
    }
    if candidates.is_empty() {
        return None;
    }
    let (root_owned, today) = (root.to_path_buf(), clock.day().to_string());
    let picked = {
        let deps = deps.clone();
        tokio::task::spawn_blocking(move || {
            let stored = read(&root_owned, &today, cap)?;
            if stored.count >= cap || clock.ts < stored.pause_until {
                return None;
            }
            // The newest activity first: the freshest conversation is the one worth the call.
            let mut best: Option<(i64, Instance)> = None;
            for i in candidates {
                let Some(path) = (deps.transcript)(&i) else { continue };
                let Some(age) = age_secs(&path, clock.ts) else { continue };
                if !due(stored.chats.get(&i.session_id), age, clock.ts) {
                    continue;
                }
                if best.as_ref().is_none_or(|(a, _)| age < *a) {
                    best = Some((age, i));
                }
            }
            best.map(|(_, i)| i)
        })
        .await
        .ok()
        .flatten()
    };
    let chat = picked?;
    // The slot is claimed before the task exists, so a second sweep in the meantime finds it taken.
    let slot = begin(&chat.session_id)?;
    let (state, root) = (state.clone(), root.to_path_buf());
    Some(tokio::spawn(async move {
        let _slot = slot;
        let outcome = review_chat(&state, &root, &chat, &deps, cap).await;
        log::debug!("brain review: {} -> {outcome:?}", chat.session_id);
        outcome
    }))
}

#[cfg(test)]
#[path = "review_tests.rs"]
mod tests;
