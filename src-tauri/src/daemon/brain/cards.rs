//! The brain's own cards in Conductor: "new rule learned: keep or drop", "you said this before: make it a
//! rule?" and the clash "which holds". The brain writes and signs each card in its own store (`brain/pending.py`)
//! and tells the daemon only its id, with `POST /hooks/brain/card?session_id=<chat>` (`hooks_server/brain_card.rs`).
//!
//! **A model can post an id, never words.** The route takes nothing but the id; the wording, the options and the
//! kind come from `brain.py card-show <id>`, read from the brain's signed list, so a chat cannot make the daemon
//! show "new rule learned: X, keep?" for an X it chose. An id the brain does not hold is refused. The click is
//! applied by `brain.py card-answer`, which takes the card from the same list once, so a second click or a second
//! post finds nothing.
//!
//! Keep-or-drop and make-it-a-rule are TINY cards (Feed only, no frame, push or sound, `raise_tiny_card`) whose
//! buttons are the brain's own option labels; the clash is a full card. A sub's card shows in its main chat.
//!
//! **Answer order.** The click is written to `<data_dir>/brain-answers/<id>.json` first, then `card-answer` runs;
//! the file is marked `applied` only once the brain says the card is spent. A restart or a failed run between the
//! two leaves an unapplied file, which [`spawn_replay`] (boot) and the next post of that id apply. No model is
//! woken: the brain tells the chat the outcome in its next prompt's hook context.
//!
//! **Restart.** A daemon card is memory only (`state/pending_questions.rs`), so a restart drops the card. The
//! brain keeps it waiting and posts its pending ids again at every SessionStart, which raises it again.

use crate::daemon::methods::brain_health::{plugin_script, python, run_output, verb_command};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::cards::{raise_card_with, raise_tiny_card, CardAnswer, CardOption, RaisedCard};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// The `card_kind` of every card this module raises.
pub(crate) const CARD_KIND: &str = "brain_card";
/// Brain card kinds drawn as a tiny card; every other kind (the clash) is a full card.
const TINY_KINDS: [&str; 2] = ["candidate", "confirm"];
/// Open brain cards one chat's window may hold: a chat that posts ids in a loop cannot flood the window.
const MAX_OPEN: usize = 12;
const SHOW_TIMEOUT: Duration = Duration::from_secs(4);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(15);
/// An unapplied answer older than this is left alone: the brain's own state moved on.
const REPLAY_WINDOW_SECS: i64 = 14 * 24 * 3600;
const KEEP_APPLIED_SECS: i64 = 30 * 24 * 3600;
const MAX_REPLAY: usize = 50;
/// Runs of `card-answer` that may fail before a click stops being retried (boot and every post count). A refusal the
/// daemon cannot tell from an outage would otherwise be retried, and hide the card, for the whole replay window.
const MAX_TRIES: u32 = 5;
/// Lookups (`card-show` child processes) in flight at once: a flood of well-formed ids cannot spawn without bound.
const MAX_SHOWS: usize = 4;
/// What the brain's `card-answer` keeps of free words.
const MAX_WORDS: usize = 600;

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 15 && id.starts_with("card-") && id[5..].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The two brain verbs the daemon calls. A trait so the tests run the whole path against a fake brain.
pub(crate) trait BrainVerbs: Send + Sync {
    /// `card-show <id>`: the parsed JSON object, or None when the brain cannot be asked.
    fn show(&self, cwd: &Path, id: &str) -> Option<Value>;
    /// `card-answer <id> --label L | --text T`: the parsed JSON object, or None when it did not run.
    fn answer(&self, cwd: &Path, id: &str, choice: &Choice) -> Option<Value>;
}

/// The installed brain plugin, run as `python -I -B scripts/brain.py` (see `brain_health`).
pub(crate) struct Installed;

impl Installed {
    fn run(cwd: &Path, verb: &[&str], timeout: Duration) -> Option<Value> {
        let script = plugin_script(&dirs::home_dir()?.join(".claude"))?;
        let (_, out) = run_output(verb_command(python(), &script, verb, cwd), timeout)?;
        serde_json::from_str::<Value>(out.trim()).ok().filter(Value::is_object)
    }
}

impl BrainVerbs for Installed {
    fn show(&self, cwd: &Path, id: &str) -> Option<Value> {
        Self::run(cwd, &["card-show", id], SHOW_TIMEOUT)
    }

    fn answer(&self, cwd: &Path, id: &str, choice: &Choice) -> Option<Value> {
        match choice {
            // `--label=<value>`, one argument: a value that starts with a dash is never read as a flag.
            Choice::Label(label) => Self::run(cwd, &["card-answer", id, &format!("--label={label}")], ANSWER_TIMEOUT),
            Choice::Text(text) => Self::run(cwd, &["card-answer", id, &format!("--text={text}")], ANSWER_TIMEOUT),
        }
    }
}

/// What Joe answered: a button (the card's own label) or words typed on a full card.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Choice {
    Label(String),
    Text(String),
}

/// What the brain says a waiting card looks like. Every field is the brain's, none the poster's.
#[derive(Clone, Debug)]
struct Shown {
    kind: String,
    header: String,
    question: String,
    options: Vec<CardOption>,
    free_text: bool,
}

fn clip(text: &str, max: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

/// The card from a `card-show` object, or None when it is not the answer for `id`.
fn parse_show(v: &Value, id: &str) -> Option<Shown> {
    if v.get("ok")?.as_bool()? != true || v.get("id")?.as_str()? != id {
        return None;
    }
    let question = clip(v.get("question")?.as_str()?, 1500);
    let options: Vec<CardOption> = v
        .get("options")?
        .as_array()?
        .iter()
        .filter_map(|o| Some(CardOption::new(&clip(o.get("label")?.as_str()?, 80), &clip(o.get("description").and_then(Value::as_str).unwrap_or(""), 240))))
        .filter(|o| !o.label.is_empty())
        .collect();
    // A card with no question or no choice would be one Joe cannot answer.
    if question.is_empty() || options.is_empty() || options.len() > 4 {
        return None;
    }
    Some(Shown {
        kind: clip(v.get("kind").and_then(Value::as_str).unwrap_or(""), 40),
        header: clip(v.get("header").and_then(Value::as_str).unwrap_or(""), 60),
        question,
        options,
        free_text: v.get("free_text").and_then(Value::as_bool).unwrap_or(false),
    })
}

// ---- the answer file ----------------------------------------------------------------------------------------------

/// One click, kept until the brain has applied it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub(crate) struct AnswerRecord {
    #[serde(default)]
    pub id: String,
    /// The chat folder the brain keys its project by: `card-answer` runs there.
    #[serde(default)]
    pub cwd: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    /// Unix seconds of the click.
    #[serde(default)]
    pub at: i64,
    /// True once `card-answer` says the card is spent (applied, or answered or gone already).
    #[serde(default)]
    pub applied: bool,
    /// Runs of `card-answer` that did not finish; at [`MAX_TRIES`] the click is given up.
    #[serde(default)]
    pub tries: u32,
}

impl AnswerRecord {
    /// Still owed to the brain: not applied and not given up.
    fn owed(&self) -> bool {
        !self.applied && self.tries < MAX_TRIES
    }

    fn choice(&self) -> Option<Choice> {
        match (&self.label, &self.text) {
            (Some(l), _) => Some(Choice::Label(l.clone())),
            (None, Some(t)) => Some(Choice::Text(t.clone())),
            _ => None,
        }
    }
}

fn answers_dir() -> Option<PathBuf> {
    Some(crate::settings::paths::data_dir().ok()?.join("brain-answers"))
}

fn record_path(id: &str) -> Option<PathBuf> {
    // The id is checked here too: it is a file name.
    valid_id(id).then(|| answers_dir().map(|d| d.join(format!("{id}.json")))).flatten()
}

fn write_record(rec: &AnswerRecord) -> Result<(), String> {
    let path = record_path(&rec.id).ok_or("no folder for the answer file")?;
    let json = serde_json::to_string(rec).map_err(|e| e.to_string())?;
    crate::util::write_json_atomic(&path, &json).map_err(|e| e.to_string())
}

fn read_record(id: &str) -> Option<AnswerRecord> {
    let rec: AnswerRecord = serde_json::from_str(&std::fs::read_to_string(record_path(id)?).ok()?).ok()?;
    (rec.id == id).then_some(rec)
}

fn now() -> i64 {
    chrono::Utc::now().timestamp()
}

/// True when `card-answer`'s reply means there is nothing left to apply: it did, or the card was answered or never made.
fn spent(reply: &Value) -> bool {
    if reply.get("ok").and_then(Value::as_bool) == Some(true) {
        return true;
    }
    let why = reply.get("error").and_then(Value::as_str).unwrap_or("");
    why.starts_with("unknown card") || why.starts_with("that card was answered already")
}

/// One `card-answer` at a time: boot's replay, a post of the same id and a click can all arrive together after a
/// restart, and the second finds the first's file already marked applied.
static APPLYING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// Runs `card-answer` for a written record and marks it applied when the card is spent; true when it is. A run that
/// did not finish is counted on the file, and the click is given up after [`MAX_TRIES`]. The brain call is blocking
/// (a child process), so it runs off the runtime's threads.
async fn apply(rec: AnswerRecord, verbs: Arc<dyn BrainVerbs>) -> bool {
    let _one_at_a_time = APPLYING.lock().await;
    let rec = match read_record(&rec.id) {
        Some(current) if current.applied => return true,
        Some(current) => current,
        None => rec,
    };
    let Some(choice) = rec.choice() else { return false };
    let (id, cwd) = (rec.id.clone(), PathBuf::from(&rec.cwd));
    let reply = tokio::task::spawn_blocking(move || verbs.answer(&cwd, &id, &choice)).await.ok().flatten();
    match reply {
        Some(r) if spent(&r) => {
            if let Err(e) = write_record(&AnswerRecord { applied: true, ..rec.clone() }) {
                log::warn!("brain card {}: applied, but the answer file could not be marked: {e}", rec.id);
            }
            true
        }
        // Left unapplied: boot and the next post of this id try again, up to MAX_TRIES.
        other => {
            log::warn!("brain card {}: card-answer did not finish ({other:?}); the answer file stays for a retry", rec.id);
            let _ = write_record(&AnswerRecord { tries: rec.tries + 1, ..rec });
            false
        }
    }
}

/// Joe's click on card `id`: the file first, then the brain. `labels` are the choices the card showed; words that
/// are none of them count only where the card takes free text.
async fn settle(id: String, cwd: PathBuf, said: String, labels: Vec<String>, free_text: bool, verbs: Arc<dyn BrainVerbs>) {
    let (label, text) = if labels.iter().any(|l| *l == said) {
        (Some(said), None)
    } else if free_text {
        (None, Some(clip(&said, MAX_WORDS)))
    } else {
        log::warn!("brain card {id}: {said:?} is none of the card's choices; nothing was applied");
        return;
    };
    let rec = AnswerRecord { id, cwd: cwd.to_string_lossy().into_owned(), label, text, at: now(), applied: false, tries: 0 };
    if let Err(e) = write_record(&rec) {
        // The click still goes to the brain: losing it would be worse than losing the restart insurance.
        log::error!("brain card {}: the answer file was not written ({e}); applying anyway", rec.id);
    }
    apply(rec, verbs).await;
}

/// Every owed answer file inside the replay window, oldest first. Files past a month, whatever their state, are deleted.
fn unapplied() -> Vec<AnswerRecord> {
    let Some(dir) = answers_dir() else { return Vec::new() };
    let mut found = Vec::new();
    for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let Some(rec) = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str::<AnswerRecord>(&s).ok()) else { continue };
        if !valid_id(&rec.id) || path.file_stem().and_then(|s| s.to_str()) != Some(rec.id.as_str()) {
            continue;
        }
        let age = now() - rec.at;
        if age > KEEP_APPLIED_SECS {
            // Applied, given up or past the replay window: nothing will read it again.
            let _ = std::fs::remove_file(&path);
        } else if rec.owed() && age <= REPLAY_WINDOW_SECS {
            found.push(rec);
        }
    }
    found.sort_by_key(|r| r.at);
    found.truncate(MAX_REPLAY);
    found
}

/// At boot: applies the clicks a restart or a failed run left behind.
pub(crate) fn spawn_replay() {
    tokio::spawn(async {
        let verbs: Arc<dyn BrainVerbs> = Arc::new(Installed);
        for rec in tokio::task::spawn_blocking(unapplied).await.unwrap_or_default() {
            apply(rec, verbs.clone()).await;
        }
    });
}

// ---- the post -------------------------------------------------------------------------------------------------------

/// What a post did, for the route's reply.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Posted {
    Raised,
    /// The card is already open in its window: posting twice shows it once.
    Already,
    /// A click that was written but never applied was applied now.
    Applied,
}

impl Posted {
    pub(crate) fn word(self) -> &'static str {
        match self {
            Posted::Raised => "raised",
            Posted::Already => "already_open",
            Posted::Applied => "applied",
        }
    }
}

/// One post at a time past the wording lookup, so two posts of an id cannot both find no open card.
static GATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static SHOWS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(MAX_SHOWS);

async fn open_cards(state: &Arc<DaemonState>, display: &str) -> Vec<Value> {
    state
        .list_prompts()
        .await
        .into_iter()
        .filter(|p| p["payload"]["card_kind"].as_str() == Some(CARD_KIND))
        .filter(|p| display.is_empty() || p["payload"]["display_session_id"].as_str() == Some(display))
        .collect()
}

/// Ok(true) when the card is open already, Err when its window is full: the two checks that cost no brain lookup.
fn open_or_full(open: &[Value], card_id: &str, display: &str) -> Result<bool, String> {
    if open.iter().any(|p| p["payload"]["brain_card"].as_str() == Some(card_id)) {
        return Ok(true);
    }
    if open.iter().filter(|p| p["payload"]["display_session_id"].as_str() == Some(display)).count() >= MAX_OPEN {
        return Err(format!("{MAX_OPEN} brain cards are already open in that window: answer some first"));
    }
    Ok(false)
}

/// The post of card `card_id` by chat `chat`. Every refusal is an `Err` that names why.
pub(crate) async fn post(state: &Arc<DaemonState>, chat: &str, card_id: &str, verbs: Arc<dyn BrainVerbs>) -> Result<Posted, String> {
    post_in(state, chat, card_id, verbs, None).await
}

/// [`post`] with the folder the brain is asked in: a card made by an import in the main repo is found, and answered,
/// there, whatever folder the chat that shows it runs in. None is the chat's own folder.
pub(crate) async fn post_in(state: &Arc<DaemonState>, chat: &str, card_id: &str, verbs: Arc<dyn BrainVerbs>, brain_cwd: Option<PathBuf>) -> Result<Posted, String> {
    if !valid_id(card_id) {
        return Err(format!("{card_id:?} is not a brain card id (the word card, a dash and ten hex digits)"));
    }
    if !state.settings.snapshot().brain_enabled() {
        return Err("the brain is switched off in Settings, so it has no cards".to_string());
    }
    let inst = state
        .registry
        .get(chat)
        .filter(|i| i.ended_at.is_none())
        .ok_or_else(|| format!("chat {chat:?} is unknown or has ended: a brain card has no window to show in"))?;
    let cwd = brain_cwd.unwrap_or_else(|| inst.cwd.clone());
    // A click that was written and never applied (a restart, a failed run): apply it, whoever posts the id. A run that
    // fails again is an error to the poster, not a quiet "applied"; after MAX_TRIES the click is given up and the card
    // can be shown (and answered) again.
    if let Some(rec) = read_record(card_id).filter(AnswerRecord::owed) {
        return if apply(rec, verbs).await { Ok(Posted::Applied) } else { Err(format!("the answer to {card_id} is saved, but the brain did not take it yet: it is tried again")) };
    }
    // The cheap refusals come before the child process: an open card or a full window costs no lookup.
    let display_of = |inst: &crate::types::Instance| match inst.subchat_of.as_deref().filter(|_| crate::daemon::subchats::is_sub(inst)) {
        Some(main) => (main.to_string(), Some(chat.to_string())),
        None => (chat.to_string(), None),
    };
    let (display, sub_id) = display_of(&inst);
    if open_or_full(&open_cards(state, "").await, card_id, &display)? {
        return Ok(Posted::Already);
    }
    let _lookup = SHOWS.try_acquire().map_err(|_| "the brain is already being asked about several cards: try again in a moment".to_string())?;
    let shown = {
        let (verbs, cwd, id) = (verbs.clone(), cwd.clone(), card_id.to_string());
        tokio::task::spawn_blocking(move || verbs.show(&cwd, &id)).await.ok().flatten()
    };
    drop(_lookup);
    let shown = shown
        .and_then(|v| parse_show(&v, card_id))
        .ok_or_else(|| format!("the brain holds no waiting card {card_id:?} (answered already, never made, or the brain could not be asked)"))?;
    let _one_at_a_time = GATE.lock().await;
    // The lookup took time: a click on this card may have landed (its file is written before the brain is asked) or
    // another post may have raised it, so the checks run again under the gate.
    if read_record(card_id).is_some_and(|r| r.owed()) {
        return Ok(Posted::Already);
    }
    if open_or_full(&open_cards(state, "").await, card_id, &display)? {
        return Ok(Posted::Already);
    }
    let tiny = TINY_KINDS.contains(&shown.kind.as_str());
    let labels: Vec<String> = shown.options.iter().map(|o| o.label.clone()).collect();
    let card = RaisedCard {
        kind: CARD_KIND,
        display_session_id: display,
        sub_id,
        header: shown.header.clone(),
        question: shown.question.clone(),
        options: shown.options.clone(),
        domain: None,
    };
    let mut extra = json!({ "brain_card": card_id });
    if tiny {
        // The Feed draws these as the card's buttons, and `respond_tiny_question` refuses any other answer.
        extra["tiny_choices"] = json!(labels);
    }
    let handle = if tiny { raise_tiny_card(state, card, extra).await? } else { raise_card_with(state, card, extra).await? };
    // Words settle nothing on a card of choices (the brain says so too); only a forget card can be asked in words.
    let (id, free_text) = (card_id.to_string(), shown.free_text && shown.kind == "forget");
    handle.on_answer(move |answer| async move {
        // A skip, or a card that was taken down, is no answer: the brain keeps the card waiting and posts it again.
        if let CardAnswer::Picked(said) = answer {
            settle(id, cwd, said, labels, free_text, verbs).await;
        }
    });
    Ok(Posted::Raised)
}

#[cfg(test)]
#[path = "cards_tests.rs"]
mod tests;
