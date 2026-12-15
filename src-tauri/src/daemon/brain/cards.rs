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
//! **Answer order.** The click is held in memory ([`PENDING`]) and written to `<data_dir>/brain-answers/<id>.json`
//! first, then `card-answer` runs; the file is marked `applied` only once the brain says the card is spent. A restart
//! or a failed run between the two leaves an unapplied file, which [`spawn_replay`] (boot) applies. No model is
//! woken: the brain tells the chat the outcome in its next prompt's hook context.
//!
//! **The answer file is a crash journal, never a way to make a click.** Anything that can write a file in the data
//! folder (a model with a shell, any process of the same user) could otherwise write `card-<id>.json` and have the
//! daemon run `card-answer` for it. So:
//! - at runtime the daemon applies only what is in [`PENDING`], which only a real click ([`settle`]) fills; it never
//!   reads a file to decide what to apply;
//! - at boot it reads a file only when its `sig` is the HMAC of its fields under the daemon's own key file
//!   (`brain-answer.key`, made on first use); a file with a missing or wrong `sig` is ignored;
//! - the verb itself is run with a one-use grant ([`super::grants`]) that the brain checks with the daemon, so a
//!   `card-answer` nobody asked for is refused whatever file exists.
//!
//! **Limit.** The key file is readable by the user's own processes, so a process that reads it and then waits for a
//! daemon restart can still plant a click that replays at boot. A shell that only writes the file, runs the verb or
//! posts an id cannot. The same-user case cannot be fully stopped; this raises the bar from "write a JSON file" to
//! "read a key, sign, and wait for a crash".
//!
//! **Restart.** A daemon card is memory only (`state/pending_questions.rs`), so a restart drops the card. The
//! brain keeps it waiting and posts its pending ids again at every SessionStart, which raises it again.
//!
//! **Who wrote the words.** A note's title or check can be written by a model (`remember`, a sub's learned rows, a
//! review's findings). Such text is shown as a quote labelled "a chat wrote", never inside the frame, and a make-it-a-rule
//! card for a note a model wrote is a full card that shows the words, not a tiny card ([`Origin`], [`compose`]). A card
//! the brain sends with no `quoted` has all its text quoted, labelled as the brain's text that may hold a chat's words.

use crate::daemon::brain::grants;
use crate::daemon::methods::brain_health::{plugin_script, python, run_output, verb_command};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::cards::{raise_card_with, raise_tiny_card, CardAnswer, CardOption, RaisedCard};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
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
const MAX_QUESTION: usize = 1500;
/// One model-written text shown on a card, and how many a card shows.
const MAX_QUOTED: usize = 400;
const MAX_QUOTES: usize = 4;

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
    /// `env` is the proof the verb checks with the daemon before it changes anything (`card-answer`: its grant and its
    /// scope grant); `card-show` only reads and carries none.
    fn run(cwd: &Path, verb: &[&str], timeout: Duration, env: &[(&str, &str)]) -> Option<Value> {
        let script = plugin_script(&dirs::home_dir()?.join(".claude"))?;
        let mut cmd = verb_command(python(), &script, verb, cwd);
        for (name, value) in env {
            cmd.env(name, value);
        }
        let (_, out) = run_output(cmd, timeout)?;
        serde_json::from_str::<Value>(out.trim()).ok().filter(Value::is_object)
    }
}

impl BrainVerbs for Installed {
    fn show(&self, cwd: &Path, id: &str) -> Option<Value> {
        Self::run(cwd, &["card-show", id], SHOW_TIMEOUT, &[])
    }

    fn answer(&self, cwd: &Path, id: &str, choice: &Choice) -> Option<Value> {
        // `--label=<value>`, one argument: a value that starts with a dash is never read as a flag.
        let (arg, bind) = match choice {
            Choice::Label(label) => (format!("--label={label}"), grants::answer_bind(id, Some(label), None)),
            Choice::Text(text) => (format!("--text={text}"), grants::answer_bind(id, None, Some(text))),
        };
        // Held until the verb has finished: dropping them withdraws the grants. The first is spent by the verb's own
        // check; the scope grant answers the checks of `rules.ground`, `promote` and `end` inside the run.
        let grant = grants::mint(&bind);
        let scope = grants::mint_scope(id);
        Self::run(cwd, &["card-answer", id, &arg], ANSWER_TIMEOUT, &answer_env(&grant, &scope))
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
    /// The saved note's source as the brain says it: `user` (Joe's own words), `agent`, `review`, `sub`. Empty when the
    /// brain does not say, which reads as written by a model.
    source: String,
    /// Words a model wrote (a note's title, its check) that the brain keeps OUT of `question`: `(what it is, the text)`.
    quoted: Vec<(String, String)>,
}

/// Who put a card in front of the daemon, as far as the daemon itself knows. A card the daemon raises for a sub's
/// finish or a session review is about words a model wrote, whatever the brain's answer says.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Origin {
    /// A hook in a chat posted the id (`/hooks/brain/card`): the card's `source` decides.
    Hook,
    /// The rows of a finished sub (`brain::feed`).
    Sub,
    /// The findings of a session review (`brain::review`).
    Review,
}

impl Origin {
    /// Who the quote says wrote the words.
    fn author(self, source: &str) -> &'static str {
        match (self, source) {
            (Origin::Sub, _) | (_, "sub") => "A sub chat",
            (Origin::Review, _) | (_, "review") => "A session review",
            _ => "A chat",
        }
    }
}

/// A model's hand is in the note: the daemon knows it (`origin`) or the brain says so, or does not say it was Joe's.
fn model_made(origin: Origin, shown: &Shown) -> bool {
    origin != Origin::Hook || shown.source != "user"
}

/// Quote lines for `text`: one line, every character of it inside the quote, so words cannot step out of it.
fn quote(author: &str, what: &str, text: &str, max: usize) -> String {
    let label = if what.is_empty() { format!("{author} wrote:") } else { format!("{author} wrote ({what}):") };
    quote_labelled(&label, text, max)
}

fn quote_labelled(label: &str, text: &str, max: usize) -> String {
    format!("> **{label}**\n> {}", clip(text, max))
}

/// The card's question: the brain's own frame, with everything a model wrote shown as a labelled quote.
fn compose(shown: &Shown, origin: Origin) -> String {
    let author = origin.author(&shown.source);
    if !shown.quoted.is_empty() {
        let quotes: Vec<String> = shown.quoted.iter().map(|(what, text)| quote(author, what, text, MAX_QUOTED)).collect();
        return format!("{}\n\n{}", shown.question, quotes.join("\n\n"));
    }
    if model_made(origin, shown) {
        // The brain did not separate its frame from the model's words (the rule-check and still-true cards pass no
        // `quoted`), so all of it stays inside the quote: words a model put in it cannot read as the card's own
        // sentence. The label says only what is known (the text may hold a chat's words), because the brain's own
        // frame is in there too and "a chat wrote this" would be wrong for it.
        let label = format!("The brain's card text, which may include words {} wrote:", author.to_lowercase());
        return format!("This card does not separate the brain's own words from what a chat wrote, so all of it is quoted. It is not words you said.\n\n{}", quote_labelled(&label, &shown.question, MAX_QUESTION));
    }
    shown.question.clone()
}

/// Whether a button on the card makes a rule: the confirm card is that question, and a keep-or-drop card of a note with a
/// check carries it as a second button.
fn offers_rule(shown: &Shown) -> bool {
    shown.kind == "confirm" || shown.options.iter().any(|o| o.label.to_lowercase().contains("make it a rule"))
}

/// Keep-or-drop is tiny. A card that offers to make a rule is tiny only for Joe's own words: a rule a model wrote is
/// shown whole, on a full card, so one tap on a tiny card cannot enforce a check the model chose.
fn is_tiny(shown: &Shown, origin: Origin) -> bool {
    TINY_KINDS.contains(&shown.kind.as_str()) && !(offers_rule(shown) && model_made(origin, shown))
}

fn clip(text: &str, max: usize) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(max).collect()
}

/// The card from a `card-show` object, or None when it is not the answer for `id`.
fn parse_show(v: &Value, id: &str) -> Option<Shown> {
    if v.get("ok")?.as_bool()? != true || v.get("id")?.as_str()? != id {
        return None;
    }
    let question = clip(v.get("question")?.as_str()?, MAX_QUESTION);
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
        source: clip(v.get("source").and_then(Value::as_str).unwrap_or(""), 20),
        quoted: v
            .get("quoted")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|q| Some((clip(q.get("what").and_then(Value::as_str).unwrap_or(""), 40), clip(q.get("text")?.as_str()?, MAX_QUOTED))))
                    .filter(|(_, text)| !text.is_empty())
                    .take(MAX_QUOTES)
                    .collect()
            })
            .unwrap_or_default(),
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
    /// HMAC-SHA256 of every other field under the daemon's key file ([`sign`]); boot reads only a record that checks.
    #[serde(default)]
    pub sig: String,
}

/// One field of a record in the signed text: its length first, so no field can run into the next.
fn field(out: &mut String, tag: char, value: &str) {
    out.push_str(&format!("{tag}{}:{value};", value.len()));
}

impl AnswerRecord {
    /// The text the signature covers: every field but `sig`, `None` and `Some("")` told apart.
    fn signed_text(&self) -> String {
        let mut s = String::new();
        field(&mut s, 'i', &self.id);
        field(&mut s, 'c', &self.cwd);
        field(&mut s, 'l', self.label.as_deref().unwrap_or(""));
        field(&mut s, 'L', if self.label.is_some() { "1" } else { "0" });
        field(&mut s, 't', self.text.as_deref().unwrap_or(""));
        field(&mut s, 'T', if self.text.is_some() { "1" } else { "0" });
        field(&mut s, 'a', &self.at.to_string());
        field(&mut s, 'd', if self.applied { "1" } else { "0" });
        field(&mut s, 'n', &self.tries.to_string());
        s
    }

    fn signature(&self, key: &[u8]) -> String {
        crate::util::to_hex(&crate::daemon::broker::session::hmac_sha256(key, self.signed_text().as_bytes()))
    }

    fn verifies(&self, key: &[u8]) -> bool {
        crate::daemon::broker::session::constant_time_eq(self.signature(key).as_bytes(), self.sig.as_bytes())
    }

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

/// The daemon's own signing key: 32 random bytes in `<data_dir>/brain-answer.key`, made on first use. Read whole every
/// time (a test swaps the data folder, and the file is 64 bytes). A file that is not a key is replaced, which makes
/// every record signed under the old one unreadable: the click it held is lost, never forged.
fn signing_key() -> Option<Vec<u8>> {
    // One reader-or-maker at a time, so two first calls never each write a different key.
    static ONE_AT_A_TIME: Mutex<()> = Mutex::new(());
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let path = crate::settings::paths::data_dir().ok()?.join("brain-answer.key");
    match std::fs::read_to_string(&path) {
        Ok(s) => {
            if let Some(key) = decode_key(s.trim()) {
                return Some(key);
            }
        }
        // A read that failed for any reason but a missing file (a sharing violation, say) never makes a new key: that
        // would strand every signed record still owed.
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return None,
        Err(_) => {}
    }
    let key: [u8; 32] = rand::random();
    let hex = crate::util::to_hex(&key);
    let _ = std::fs::create_dir_all(path.parent()?);
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    use std::io::Write;
    opts.open(&path).ok()?.write_all(hex.as_bytes()).ok()?;
    Some(key.to_vec())
}

fn decode_key(hex: &str) -> Option<Vec<u8>> {
    (hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
        .then(|| (0..32).filter_map(|i| u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).ok()).collect::<Vec<u8>>())
        .filter(|k| k.len() == 32)
}

/// Writes `rec` signed. The file is a crash journal: nothing reads it at runtime.
fn write_record(rec: &AnswerRecord) -> Result<(), String> {
    let path = record_path(&rec.id).ok_or("no folder for the answer file")?;
    let key = signing_key().ok_or("no signing key")?;
    let signed = AnswerRecord { sig: rec.signature(&key), ..rec.clone() };
    let json = serde_json::to_string(&signed).map_err(|e| e.to_string())?;
    crate::util::write_json_atomic(&path, &json).map_err(|e| e.to_string())
}

/// The record on disk for `id`, only when its signature checks: a file anything else wrote reads as no file.
fn read_record(id: &str) -> Option<AnswerRecord> {
    let rec: AnswerRecord = serde_json::from_str(&std::fs::read_to_string(record_path(id)?).ok()?).ok()?;
    (rec.id == id && rec.verifies(&signing_key()?)).then_some(rec)
}

/// The clicks that are owed and not yet applied, by (data folder, card id): the only thing the daemon applies. A real
/// click puts its record here ([`settle`]); at boot the records that verify come back ([`load_owed`]). A file never
/// does at any other time. The folder is part of the key so two data folders (a test's) never share a click.
static PENDING: Mutex<Option<HashMap<String, AnswerRecord>>> = Mutex::new(None);

fn pending_key(id: &str) -> Option<String> {
    Some(format!("{}|{id}", answers_dir()?.display()))
}

fn pending() -> std::sync::MutexGuard<'static, Option<HashMap<String, AnswerRecord>>> {
    PENDING.lock().unwrap_or_else(|e| e.into_inner())
}

fn pending_get(id: &str) -> Option<AnswerRecord> {
    pending().as_ref()?.get(&pending_key(id)?).cloned()
}

/// Whether the daemon itself holds a click on card `id` that the brain has not applied yet: a real click, or a signed
/// record read at boot. This is what lets the brain's own crash recovery (`decide.recover`) ask the daemon instead of
/// trusting a journal in its own folder.
pub(crate) fn click_owed(id: &str, label: Option<&str>, text: Option<&str>) -> bool {
    // The choice is part of the question: a journal that names another button than Joe's click is not his.
    let want = match (label, text) {
        (Some(l), None) => Choice::Label(l.to_string()),
        (None, Some(t)) => Choice::Text(t.to_string()),
        _ => return false,
    };
    // Not while the daemon's own `card-answer` for it is running: a second apply beside it would be a double apply.
    valid_id(id) && !in_flight(id) && pending_get(id).is_some_and(|r| r.owed() && r.choice().as_ref() == Some(&want))
}

/// Cards whose `card-answer` run is going right now, by [`pending_key`].
static RUNNING: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn in_flight(id: &str) -> bool {
    pending_key(id).is_some_and(|k| RUNNING.lock().unwrap_or_else(|e| e.into_inner()).contains(&k))
}

/// Marks a card's run as going for as long as it lives.
struct Running(Option<String>);

impl Running {
    fn start(id: &str) -> Self {
        let key = pending_key(id);
        if let Some(k) = &key {
            RUNNING.lock().unwrap_or_else(|e| e.into_inner()).push(k.clone());
        }
        Running(key)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Some(k) = self.0.take() {
            let mut run = RUNNING.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(i) = run.iter().position(|x| *x == k) {
                run.remove(i);
            }
        }
    }
}

/// The environment of a `card-answer` run: its one-use grant and its scope grant.
fn answer_env<'a>(grant: &'a grants::Grant, scope: &'a grants::ScopeGrant) -> [(&'static str, &'a str); 2] {
    [(grants::ENV, grant.token()), (grants::ENV_SCOPE, scope.token())]
}

/// A click held in memory as a real click leaves it, for the route's test.
#[cfg(test)]
pub(crate) fn tests_hold_click(id: &str) {
    pending_put(&AnswerRecord { id: id.into(), cwd: ".".into(), label: Some("Keep it".into()), at: now(), ..AnswerRecord::default() });
}

fn pending_put(rec: &AnswerRecord) {
    if let Some(key) = pending_key(&rec.id) {
        pending().get_or_insert_with(HashMap::new).insert(key, rec.clone());
    }
}

fn pending_drop(id: &str) {
    if let (Some(key), Some(map)) = (pending_key(id), pending().as_mut()) {
        map.remove(&key);
    }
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

/// Runs `card-answer` for the owed click of `rec.id` ([`PENDING`]) and marks it applied when the card is spent; true when
/// it is, or when nothing is owed (an earlier run applied it). Only the in-memory click is applied: `rec` names the
/// card and nothing else of it is read, so a record that was not made by a click or a verified boot read applies
/// nothing. A run that did not finish is counted, and the click is given up after [`MAX_TRIES`]. The brain call is
/// blocking (a child process), so it runs off the runtime's threads.
async fn apply(rec: AnswerRecord, verbs: Arc<dyn BrainVerbs>) -> bool {
    let _one_at_a_time = APPLYING.lock().await;
    let Some(rec) = pending_get(&rec.id) else { return true };
    let Some(choice) = rec.choice() else { return false };
    let (id, cwd) = (rec.id.clone(), PathBuf::from(&rec.cwd));
    // Held to the end of the function, past the `pending_drop` below: a gap between the run's end and the click leaving
    // `PENDING` would let the brain's recovery apply a click that was just applied.
    let _running = Running::start(&rec.id);
    let reply = tokio::task::spawn_blocking(move || verbs.answer(&cwd, &id, &choice)).await.ok().flatten();
    match reply {
        Some(r) if spent(&r) => {
            pending_drop(&rec.id);
            if let Err(e) = write_record(&AnswerRecord { applied: true, ..rec.clone() }) {
                log::warn!("brain card {}: applied, but the answer file could not be marked: {e}", rec.id);
            }
            true
        }
        // Left owed: the next post of this id tries again, up to MAX_TRIES; boot reads the file.
        other => {
            log::warn!("brain card {}: card-answer did not finish ({other:?}); the click stays owed for a retry", rec.id);
            let tried = AnswerRecord { tries: rec.tries + 1, ..rec };
            if tried.owed() {
                pending_put(&tried);
            } else {
                pending_drop(&tried.id);
            }
            let _ = write_record(&tried);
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
    let rec = AnswerRecord { id, cwd: cwd.to_string_lossy().into_owned(), label, text, at: now(), ..AnswerRecord::default() };
    // In flight from the moment the click is held, not from when `apply` gets its turn: a run queued behind another
    // one must not read as a click only the brain's recovery can take.
    let _running = Running::start(&rec.id);
    pending_put(&rec);
    if let Err(e) = write_record(&rec) {
        // The click still goes to the brain: losing it would be worse than losing the restart insurance.
        log::error!("brain card {}: the answer file was not written ({e}); applying anyway", rec.id);
    }
    apply(rec, verbs).await;
}

/// Every owed answer file inside the replay window whose signature checks, oldest first. A file with a missing or wrong
/// signature (anything but this daemon wrote it) is never returned. Files past a month, whatever their state, are
/// deleted (a record by its own `at`, a file that does not verify by its modified time).
fn unapplied() -> Vec<AnswerRecord> {
    let Some(dir) = answers_dir() else { return Vec::new() };
    let key = signing_key();
    let mut found = Vec::new();
    for entry in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let path = entry.path();
        let Some(rec) = std::fs::read_to_string(&path).ok().and_then(|s| serde_json::from_str::<AnswerRecord>(&s).ok()) else { continue };
        if !valid_id(&rec.id) || path.file_stem().and_then(|s| s.to_str()) != Some(rec.id.as_str()) {
            continue;
        }
        if !key.as_deref().is_some_and(|k| rec.verifies(k)) {
            log::warn!("brain card {}: an answer file that this daemon did not sign was ignored", rec.id);
            let old = std::fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|e| e.as_secs() as i64 > KEEP_APPLIED_SECS);
            if old {
                let _ = std::fs::remove_file(&path);
            }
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

/// Puts the verified, owed clicks of the answer folder into [`PENDING`], the only place a run is taken from, and returns them.
fn load_owed() -> Vec<AnswerRecord> {
    let owed = unapplied();
    for rec in &owed {
        pending_put(rec);
    }
    owed
}

/// Consecutive runs that did not finish before boot's replay stops: a brain that is not there fails every one for 15 s.
const REPLAY_GIVE_UP: usize = 3;

/// At boot: applies the clicks a restart or a failed run left behind. Not with the brain switched off, and not past
/// [`REPLAY_GIVE_UP`] failures in a row (the click stays in its file for the next boot).
pub(crate) fn spawn_replay(state: &Arc<DaemonState>) {
    spawn_replay_with(state, Arc::new(Installed));
}

fn spawn_replay_with(state: &Arc<DaemonState>, verbs: Arc<dyn BrainVerbs>) -> tokio::task::JoinHandle<()> {
    let state = state.clone();
    tokio::spawn(async move {
        if !state.settings.snapshot().brain_enabled() {
            return;
        }
        let mut failed = 0;
        for rec in tokio::task::spawn_blocking(load_owed).await.unwrap_or_default() {
            if apply(rec, verbs.clone()).await {
                failed = 0;
            } else {
                failed += 1;
                if failed >= REPLAY_GIVE_UP {
                    break;
                }
            }
        }
    })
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
    post_in(state, chat, card_id, verbs, None, Origin::Hook).await
}

/// [`post`] with the folder the brain is asked in: a card made by an import in the main repo is found, and answered,
/// there, whatever folder the chat that shows it runs in. None is the chat's own folder. `origin` is who made the
/// note, as far as the daemon knows.
pub(crate) async fn post_in(
    state: &Arc<DaemonState>,
    chat: &str,
    card_id: &str,
    verbs: Arc<dyn BrainVerbs>,
    brain_cwd: Option<PathBuf>,
    origin: Origin,
) -> Result<Posted, String> {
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
    // A click that was made and never applied (a failed run, a verified boot read): apply it, whoever posts the id. A
    // run that fails again is an error to the poster, not a quiet "applied"; after MAX_TRIES the click is given up and
    // the card can be shown (and answered) again. A file in the answer folder is not a click: only `PENDING` is.
    if let Some(rec) = pending_get(card_id) {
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
    // The lookup took time: a click on this card may have landed (it is held before the brain is asked) or
    // another post may have raised it, so the checks run again under the gate.
    if pending_get(card_id).is_some() {
        return Ok(Posted::Already);
    }
    if open_or_full(&open_cards(state, "").await, card_id, &display)? {
        return Ok(Posted::Already);
    }
    let tiny = is_tiny(&shown, origin);
    let labels: Vec<String> = shown.options.iter().map(|o| o.label.clone()).collect();
    let card = RaisedCard {
        kind: CARD_KIND,
        display_session_id: display,
        sub_id,
        header: shown.header.clone(),
        question: compose(&shown, origin),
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
