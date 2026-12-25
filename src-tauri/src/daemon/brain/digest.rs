//! The brain's daily digest: once a day, ONE `claude -p` call on the subscription turns the day's typed lines and notes into
//! a short summary per topic, which the brain's own `digest` verb checks and writes. No model call is ever made inside a
//! hook; this is the only place one is made for the digest (`brain/digest.py` in the brain repo, DIGEST.md).
//!
//! **Off by default** (`Settings` switch `brainDigest`, and the brain itself must be on): every run spends Joe's usage.
//! Each rule is held by a test in `digest_tests.rs`:
//!
//! - **Once a day, after the day note.** The run is for yesterday, only once the brain has written that day's note
//!   (`Brain/journal/day-<day>-*.md`, `day_note_exists`), and a day settled is never run again. A day whose summary the brain took is not called again even when its settle
//!   could not be saved: a later tick of the same process settles it with no model call. A failed run may try again
//!   after an hour, at most [`MAX_TRIES`] times a day, and a try is counted BEFORE the model is called, in
//!   `<data_dir>/brain-digest.json`: a restart loop cannot hand the tries back, and an unreadable file reads as "tries used
//!   up for today", never as empty.
//! - **Nothing of a client.** The folder the brain verbs run from (the vault) goes through the session review's client
//!   check (`review_clients::skip_reason`) under a timeout before anything is read: a client's remote, a client list that
//!   cannot be read, a git that cannot run or a vault with no personal repository all skip the run, and a timeout is a skip.
//!   What the model reads is only what `brain.py digest --sources` printed, and that verb already leaves out a client's
//!   folder, a folder no repository maps to, a look that did not finish, anything off the record and anything that looks
//!   like a secret. The model gets no tool and no file (`digest_run::args`), and its answer is only a file the brain checks
//!   again, point by point, before it writes a note.
//! - **A day with nothing to summarise costs nothing.** Zero typed lines and notes settle the day without a model call.
//! - **The cost is logged.** Every call's tokens (and the CLI's own notional dollar figure) go in the state file's `runs`,
//!   and the brain's health line (`brain_health::health_line`) shows the last run's tokens.
//! - **One at a time, and no recursion.** A flag is taken before the task exists, and nothing starts while
//!   `CC_BRAIN_REVIEW` is set in the daemon's own environment (the child carries it too).

use super::digest_run::{self, DigestHost, Ended, Usage};
use super::review::{self, Clock};
use super::review_clients;
use crate::daemon::methods::brain_health::{plugin_script, python, run_output_capped, verb_command};
use crate::daemon::state::DaemonState;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// Joe's switch in Settings, in `Settings.extra` (the frontend writes the same key). Off when absent.
pub const SETTING_KEY: &str = "brainDigest";

/// Runs started for one day's digest, per local day: one, and one more after a failure.
const MAX_TRIES: u32 = 2;
/// A failed run is not tried again sooner than this.
const RETRY_GAP_SECS: i64 = 3600;
/// Runs kept in the state file: a month of cost log.
const MAX_RUNS: usize = 30;
/// The client check looks at one folder with a few git calls; one that has not answered by now is hung.
const CLIENT_CHECK_TIMEOUT: Duration = Duration::from_secs(60);
/// One verb call (`--sources`, `--apply`). The client look inside the brain has up to 20 s of its own.
const VERB_TIMEOUT: Duration = Duration::from_secs(120);
/// What is read of a verb's stdout. A day's material is far smaller; a full buffer is a failure, never a cut answer.
const MAX_VERB_OUTPUT: u64 = 4 * 1024 * 1024;
/// What goes to the model: the day's material is cut to this, oldest typed lines first.
const MAX_INPUT_BYTES: usize = 200_000;

pub(crate) fn wanted(settings: &crate::types::Settings) -> bool {
    settings.brain_enabled() && settings.brain_digest()
}

// ---- the state file -----------------------------------------------------------------------------------------------

/// One call of the model: what it spent and how the run ended.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct Run {
    /// The day the digest was for.
    #[serde(default)]
    pub day: String,
    /// Unix seconds when the call ended.
    #[serde(default)]
    pub at: i64,
    /// `written` (the brain took the summary) or the reason it did not.
    #[serde(default)]
    pub outcome: String,
    #[serde(default)]
    pub input: u64,
    #[serde(default)]
    pub output: u64,
    #[serde(default)]
    pub cache_creation: u64,
    #[serde(default)]
    pub cache_read: u64,
    /// The CLI's own figure. A subscription call has no bill; this is only a yardstick.
    #[serde(default)]
    pub cost_usd: f64,
}

impl Run {
    fn total(&self) -> u64 {
        self.input + self.output + self.cache_creation + self.cache_read
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub(crate) struct State {
    /// The newest day whose digest is settled (written, or with nothing to write).
    #[serde(default)]
    pub done: String,
    /// The local day `tries` is for.
    #[serde(default)]
    pub tries_day: String,
    #[serde(default)]
    pub tries: u32,
    #[serde(default)]
    pub last_try_at: i64,
    /// Runs that ended unread because the client check said no (or could not say yes).
    #[serde(default)]
    pub client_skips: u32,
    #[serde(default)]
    pub runs: Vec<Run>,
}

impl State {
    fn tries_on(&self, today: &str) -> u32 {
        if self.tries_day == today { self.tries } else { 0 }
    }
}

fn state_path(root: &Path) -> PathBuf {
    root.join("brain-digest.json")
}

/// Serialises every read-modify-write of the file.
static STATE_LOCK: Mutex<()> = Mutex::new(());

/// The stored state, or None when it cannot be read (no run). A file that is not our JSON is kept as `.bad` and read as
/// "the tries are used up for today": starting from zero would let a corrupt file hand the tries back.
fn load(root: &Path, today: &str) -> Option<State> {
    let path = state_path(root);
    match std::fs::read_to_string(&path) {
        Ok(text) => match serde_json::from_str::<State>(&text) {
            Ok(s) => Some(s),
            Err(_) => {
                let bad = path.with_extension("json.bad");
                log::warn!("brain digest: {} is not readable, kept as {}; no digest runs today", path.display(), bad.display());
                let _ = std::fs::rename(&path, &bad);
                let used = State { tries_day: today.to_string(), tries: MAX_TRIES, ..State::default() };
                save(root, &used).then_some(used)
            }
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some(State::default()),
        Err(_) => None,
    }
}

fn save(root: &Path, state: &State) -> bool {
    let mut state = state.clone();
    if state.runs.len() > MAX_RUNS {
        let cut = state.runs.len() - MAX_RUNS;
        state.runs.drain(..cut);
    }
    let Ok(json) = serde_json::to_string(&state) else { return false };
    match std::fs::create_dir_all(root).and_then(|()| crate::util::write_json_atomic(&state_path(root), &json)) {
        Ok(()) => true,
        Err(e) => {
            log::warn!("brain digest: its state file was not saved: {e}");
            false
        }
    }
}

/// Reads the state, applies `f`, writes it back; the result of `f` and whether the write landed.
fn edit<T>(root: &Path, today: &str, f: impl FnOnce(&mut State) -> T) -> Option<(T, bool)> {
    let _guard = STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load(root, today)?;
    let out = f(&mut state);
    let saved = save(root, &state);
    Some((out, saved))
}

fn read(root: &Path, today: &str) -> Option<State> {
    let _guard = STATE_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load(root, today)
}

/// The words for the brain's health line: what the last digest run cost. None before any run.
pub(crate) fn cost_text(root: &Path) -> Option<String> {
    let state: State = serde_json::from_str(&std::fs::read_to_string(state_path(root)).ok()?).ok()?;
    let run = state.runs.iter().rev().find(|r| r.total() > 0)?;
    let failed = if run.outcome == "written" { "" } else { " (did not finish)" };
    Some(format!("digest {}: {} tokens{failed}", run.day, tokens_text(run.total())))
}

fn tokens_text(n: u64) -> String {
    if n < 1000 { n.to_string() } else { format!("{:.1}k", n as f64 / 1000.0) }
}

// ---- which day ----------------------------------------------------------------------------------------------------

/// The local day before `today`: the digest is for a day that is over, which the day note has been written for.
fn yesterday(today: &str) -> Option<String> {
    let day = chrono::NaiveDate::parse_from_str(today, "%Y-%m-%d").ok()?;
    Some((day - chrono::Duration::days(1)).format("%Y-%m-%d").to_string())
}

/// Whether a run for `target` may start: the day is not settled, and the tries of today are not used up or too recent.
pub(crate) fn due(state: &State, target: &str, today: &str, now: i64) -> bool {
    if state.done.as_str() >= target {
        return false;
    }
    let tries = state.tries_on(today);
    if tries >= MAX_TRIES {
        return false;
    }
    tries == 0 || now >= state.last_try_at + RETRY_GAP_SECS
}

/// The brain writes a day's note at the first session start of the next day; the digest waits for it, so a day the brain
/// never wrote a note for (the option is off, or the vault was unreadable) is never summarised. A link in place of the
/// folder is not read.
pub(crate) fn day_note_exists(vault: &Path, day: &str) -> bool {
    let dir = vault.join("Brain").join("journal");
    if !std::fs::symlink_metadata(&dir).is_ok_and(|m| m.is_dir() && !m.file_type().is_symlink()) {
        return false;
    }
    let prefix = format!("day-{day}-");
    std::fs::read_dir(&dir).is_ok_and(|entries| {
        entries.flatten().any(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            name.starts_with(&prefix) && name.ends_with(".md")
        })
    })
}

// ---- the brain's verbs ----------------------------------------------------------------------------------------------

/// `brain.py digest`, as far as the run needs it. A trait so the tests run the whole path against a fake brain.
pub(crate) trait DigestBrain: Send + Sync {
    /// `digest --day D --sources`: the parsed JSON object it printed, None when it did not run or printed no object.
    fn sources(&self, script: &Path, vault: &Path, day: &str) -> Option<Value>;
    /// `digest --day D --from FILE --apply`.
    fn apply(&self, script: &Path, vault: &Path, day: &str, file: &Path) -> Option<Value>;
}

/// The installed brain plugin, run as `python -I -B scripts/brain.py` from the vault folder.
pub(crate) struct Installed;

fn run_verb(script: &Path, vault: &Path, args: &[&str]) -> Option<Value> {
    let mut cmd = verb_command(python(), script, args, vault);
    cmd.env("BRAIN_VAULT", vault);
    // Exit 1 still prints the object that says why, so the exit code is not asked.
    let (_, out) = run_output_capped(cmd, None, VERB_TIMEOUT, MAX_VERB_OUTPUT)?;
    if out.len() as u64 >= MAX_VERB_OUTPUT {
        return None;
    }
    serde_json::from_str::<Value>(out.trim()).ok().filter(Value::is_object)
}

impl DigestBrain for Installed {
    fn sources(&self, script: &Path, vault: &Path, day: &str) -> Option<Value> {
        run_verb(script, vault, &["digest", "--day", day, "--sources"])
    }

    fn apply(&self, script: &Path, vault: &Path, day: &str, file: &Path) -> Option<Value> {
        let file = file.to_string_lossy();
        run_verb(script, vault, &["digest", "--day", day, "--from", &file, "--apply"])
    }
}

// ---- the run ------------------------------------------------------------------------------------------------------

/// What one run did, for the tests and the log.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    /// The state file could not be read or written.
    NoState,
    /// The folder is a client's, or the client check could not say it is not: nothing was read, no model was called.
    ClientSkipped(&'static str),
    /// The day held no typed line or note: it is settled with no model call.
    Empty,
    /// The brain took the summary.
    Written { topics: usize, rejected: usize },
    Failed(&'static str),
}

/// Everything a run needs from outside. The real one is [`Deps::real`]; tests stand in for each part.
pub(crate) struct Deps {
    pub host: Arc<dyn DigestHost>,
    pub brain: Arc<dyn DigestBrain>,
    pub clock: Box<dyn Fn() -> Clock + Send + Sync>,
    /// The installed brain's `scripts/brain.py`.
    pub brain_script: Box<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    pub vault: Box<dyn Fn() -> Option<PathBuf> + Send + Sync>,
    /// Whether the brain has written the day note of a day.
    pub day_note: Box<dyn Fn(&Path, &str) -> bool + Send + Sync>,
    pub client_list: Box<dyn Fn() -> review_clients::ClientList + Send + Sync>,
    pub remotes: Box<dyn Fn(&Path) -> Option<review_clients::Folder> + Send + Sync>,
    pub client_check_timeout: Duration,
    /// True while this process runs inside a digest or review child.
    pub guarded: Box<dyn Fn() -> bool + Send + Sync>,
    /// The one-at-a-time flag. The real one is process-wide; a test has its own.
    pub running: Arc<AtomicBool>,
}

fn real_running() -> Arc<AtomicBool> {
    static FLAG: OnceLock<Arc<AtomicBool>> = OnceLock::new();
    FLAG.get_or_init(Default::default).clone()
}

impl Deps {
    pub(crate) fn real() -> Arc<Self> {
        Arc::new(Self {
            host: Arc::new(digest_run::ClaudeHost),
            brain: Arc::new(Installed),
            clock: Box::new(Clock::real),
            brain_script: Box::new(|| plugin_script(&dirs::home_dir()?.join(".claude"))),
            vault: Box::new(crate::people::vault_dir),
            day_note: Box::new(day_note_exists),
            client_list: Box::new(review_clients::real_list),
            remotes: Box::new(review_clients::locate),
            client_check_timeout: CLIENT_CHECK_TIMEOUT,
            guarded: Box::new(review::guarded),
            running: real_running(),
        })
    }
}

/// Days whose summary the brain took but whose settle could not be saved, per data folder. In memory only: a restart
/// in between forgets it and the day may run once more, which is the rare case left (the file was unwritable just then).
fn written_unsettled() -> std::sync::MutexGuard<'static, std::collections::HashSet<(PathBuf, String)>> {
    static SET: OnceLock<Mutex<std::collections::HashSet<(PathBuf, String)>>> = OnceLock::new();
    SET.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// True when `target` was written but not settled: no run is due for it. Settles it now when the file takes the write.
/// Older days are forgotten, since `due` only ever asks about yesterday.
fn settle_written(root: &Path, today: &str, target: &str) -> bool {
    let mut set = written_unsettled();
    set.retain(|(r, d)| r != root || d.as_str() >= target);
    if !set.contains(&(root.to_path_buf(), target.to_string())) {
        return false;
    }
    let settled = edit(root, today, |s| {
        if s.done.as_str() < target {
            s.done = target.to_string();
        }
    });
    if matches!(settled, Some(((), true))) {
        set.remove(&(root.to_path_buf(), target.to_string()));
    }
    true
}

/// Held for the length of a run; dropping it (on any exit, a dropped task included) frees the slot.
struct InFlight(Arc<AtomicBool>);

fn begin(flag: &Arc<AtomicBool>) -> Option<InFlight> {
    (!flag.swap(true, Ordering::AcqRel)).then(|| InFlight(flag.clone()))
}

impl Drop for InFlight {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

/// The watchdog tick's hook. Returns at once: the run is a task, one at a time.
pub async fn sweep(state: &Arc<DaemonState>) {
    if !wanted(&state.settings.snapshot()) || review::guarded() {
        return;
    }
    let Ok(root) = crate::settings::paths::data_dir() else { return };
    let _ = sweep_with(state, &root, Deps::real()).await;
}

/// [`sweep`] with its parts handed in. The run's task, when one started.
pub(crate) async fn sweep_with(state: &Arc<DaemonState>, root: &Path, deps: Arc<Deps>) -> Option<tokio::task::JoinHandle<Outcome>> {
    if !wanted(&state.settings.snapshot()) || (deps.guarded)() || deps.running.load(Ordering::Acquire) {
        return None;
    }
    let clock = (deps.clock)();
    let today = clock.day().to_string();
    let target = yesterday(&today)?;
    if settle_written(root, &today, &target) {
        return None;
    }
    let stored = read(root, &today)?;
    if !due(&stored, &target, &today, clock.ts) {
        return None;
    }
    let (script, vault) = ((deps.brain_script)()?, (deps.vault)()?);
    if !(deps.day_note)(&vault, &target) {
        return None;
    }
    // The slot is claimed before the task exists, so a second sweep in the meantime finds it taken.
    let slot = begin(&deps.running)?;
    let (state, root) = (state.clone(), root.to_path_buf());
    Some(tokio::spawn(async move {
        let _slot = slot;
        let outcome = run_day(&state, &root, &deps, &script, &vault, &target, clock).await;
        match &outcome {
            Outcome::Written { .. } | Outcome::Empty => log::info!("brain digest: {target} -> {outcome:?}"),
            _ => log::warn!("brain digest: {target} -> {outcome:?}"),
        }
        outcome
    }))
}

/// Why the folder the verbs run from may not feed a digest, None when it may. Fails closed on every doubt; the git calls
/// run on a blocking thread under a timeout, and a timeout is a skip.
async fn client_skip(deps: &Arc<Deps>, vault: &Path) -> Option<&'static str> {
    let list = (deps.client_list)();
    let (own_deps, dir) = (deps.clone(), vault.to_path_buf());
    // No transcript to read: the folder is judged by where it is alone, and one outside every repository has nothing to
    // say it is personal.
    let work = tokio::task::spawn_blocking(move || review_clients::skip_reason(&list, || (own_deps.remotes)(&dir), || Some(Vec::new())));
    match tokio::time::timeout(deps.client_check_timeout, work).await {
        Ok(Ok(why)) => why,
        Ok(Err(_)) => Some("the client check did not finish"),
        Err(_) => Some("the client check timed out"),
    }
}

/// The material for the model: what `--sources` printed, cut to [`MAX_INPUT_BYTES`] by dropping the oldest typed lines.
/// The existing digests are never cut: a topic's file replaces that topic's whole state, so a model that could not see an
/// old digest would write a smaller one over it. None when the lines alone cannot make it fit.
fn fit(sources: &Value) -> Option<String> {
    let mut v = sources.clone();
    loop {
        let text = serde_json::to_string(&v).ok()?;
        if text.len() <= MAX_INPUT_BYTES {
            return Some(text);
        }
        let len = v.get_mut("lines").and_then(Value::as_array_mut).filter(|a| !a.is_empty()).map(|a| a.len())?;
        if let Some(a) = v.get_mut("lines").and_then(Value::as_array_mut) {
            a.drain(..len.div_ceil(10));
        }
    }
}

/// The JSON object in the model's text, which may sit in a code fence or have a word before it.
fn extract_json(text: &str) -> Option<Value> {
    let (start, end) = (text.find('{')?, text.rfind('}')?);
    serde_json::from_str::<Value>(text.get(start..=end)?).ok().filter(Value::is_object)
}

fn count(v: &Value, key: &str) -> usize {
    v.get(key).and_then(Value::as_array).map_or(0, Vec::len)
}

/// Writes what a model call spent (and how its run ended) to the cost log. True when it was saved.
fn log_run(root: &Path, today: &str, day: &str, now: i64, outcome: &str, usage: Usage, settle: bool) -> bool {
    edit(root, today, |s| {
        s.runs.push(Run {
            day: day.to_string(),
            at: now,
            outcome: outcome.to_string(),
            input: usage.input,
            output: usage.output,
            cache_creation: usage.cache_creation,
            cache_read: usage.cache_read,
            cost_usd: usage.cost_usd,
        });
        if settle {
            s.done = day.to_string();
        }
    })
    .is_some_and(|(_, saved)| saved)
}

/// One digest run for `target`: the whole path from the client check to the written notes. Never panics on a bad answer.
async fn run_day(state: &Arc<DaemonState>, root: &Path, deps: &Arc<Deps>, script: &Path, vault: &Path, target: &str, clock: Clock) -> Outcome {
    let (now, today) = (clock.ts, clock.day().to_string());
    // The try is counted and written BEFORE anything is read or called: whatever happens next has spent it.
    let counted = edit(root, &today, |s| {
        if s.tries_day != today {
            s.tries_day = today.clone();
            s.tries = 0;
        }
        s.tries += 1;
        s.last_try_at = now;
    });
    // A count that could not be written is a count a restart forgets: no run.
    if !matches!(counted, Some(((), true))) {
        return Outcome::NoState;
    }
    if let Some(why) = client_skip(deps, vault).await {
        let _ = edit(root, &today, |s| s.client_skips += 1);
        return Outcome::ClientSkipped(why);
    }
    let (brain, s, v, d) = (deps.brain.clone(), script.to_path_buf(), vault.to_path_buf(), target.to_string());
    let reply = tokio::task::spawn_blocking(move || brain.sources(&s, &v, &d)).await.ok().flatten();
    let Some(sources) = reply
        .filter(|r| r.get("ok").and_then(Value::as_bool) == Some(true))
        .and_then(|r| r.get("sources").cloned())
        .filter(|s| s.get("schema").and_then(Value::as_u64) == Some(1) && s.get("day").and_then(Value::as_str) == Some(target))
    else {
        return Outcome::Failed("the brain gave no usable material");
    };
    // A key that is missing or not a list is a brain whose output shape changed, never an empty day.
    if !["lines", "notes"].iter().all(|k| sources.get(k).is_some_and(Value::is_array)) {
        return Outcome::Failed("the brain gave no usable material");
    }
    if count(&sources, "lines") + count(&sources, "notes") == 0 {
        // Nothing the person typed that day: settled, no call, no cost.
        let settled = edit(root, &today, |s| s.done = target.to_string());
        return if matches!(settled, Some(((), true))) { Outcome::Empty } else { Outcome::NoState };
    }
    let Some(input) = fit(&sources) else { return Outcome::Failed("the day's material is too big to hand over") };
    let watch = state.clone();
    let keep_going = move || wanted(&watch.settings.snapshot()) && !review::guarded();
    let ended: Ended = deps.host.run(&input, &keep_going).await;
    let run = match ended {
        Ok(run) => run,
        Err((why, usage)) => {
            log_run(root, &today, target, now, why, usage, false);
            return Outcome::Failed(why);
        }
    };
    let usage = run.usage;
    let Some(summary) = extract_json(&run.text) else {
        log_run(root, &today, target, now, "the answer was not a JSON object", usage, false);
        return Outcome::Failed("the answer was not a JSON object");
    };
    // The file goes in the data folder (a place of ours, never the vault) and is gone when the verb returns.
    let file = root.join(format!("brain-digest-{target}.json"));
    if std::fs::create_dir_all(root).and_then(|()| crate::util::write_json_atomic(&file, &summary.to_string())).is_err() {
        log_run(root, &today, target, now, "the summary file was not written", usage, false);
        return Outcome::Failed("the summary file was not written");
    }
    let (brain, s, v, d, f) = (deps.brain.clone(), script.to_path_buf(), vault.to_path_buf(), target.to_string(), file.clone());
    let applied = tokio::task::spawn_blocking(move || brain.apply(&s, &v, &d, &f)).await.ok().flatten();
    let _ = std::fs::remove_file(&file);
    let Some(applied) = applied.filter(|r| r.get("ok").and_then(Value::as_bool) == Some(true)) else {
        log_run(root, &today, target, now, "the brain refused the summary", usage, false);
        return Outcome::Failed("the brain refused the summary");
    };
    // A summary the brain took settles the day and logs its cost in one write.
    if !log_run(root, &today, target, now, "written", usage, true) {
        // The notes are written: running the day again would spend a second model call on them.
        written_unsettled().insert((root.to_path_buf(), target.to_string()));
        log::warn!("brain digest: {target} was written but its settle could not be saved; a later tick settles it with no model call");
    }
    Outcome::Written { topics: count(&applied, "written"), rejected: count(&applied, "rejected") }
}

#[cfg(test)]
#[path = "digest_tests.rs"]
mod tests;
