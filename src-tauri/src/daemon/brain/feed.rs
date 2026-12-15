//! What a finished sub learned, handed to the brain as CANDIDATES: a sub's `learned` rows become lesson candidates and
//! its `rule:` decided rows become rule candidates, through `brain.py import --source agent --candidate`.
//!
//! **A candidate is never a live rule.** The brain saves each row with source `agent` and status `candidate`, which
//! nothing recalls or enforces, and raises a keep-or-drop card for it (`brain/cards.rs` shows that card). Only Joe's
//! click on the card makes a note count, so a sub cannot write itself a rule around "only Joe's click counts".
//!
//! - **Detached.** `subchats::finished_rest` runs on the pump or on the merge thread, so this spawns a task and returns;
//!   the record read, the python child and the card posts all run off that thread.
//! - **The main repo, not the worktree.** The brain keys a project by its git toplevel, and a sub's worktree is freed
//!   soon after it ends (`worktree/land.rs`), so the import runs in the main checkout (`WorktreeInfo.repo`).
//! - **Idempotent.** A sub's record is overwritten each round, so round 2 offers round 1's rows again. A ledger per sub
//!   (`<data_dir>/brain-feed/<sub_id>.json`) holds the keys the brain has taken; only the rest is sent, and the brain
//!   dedupes by the same key too.
//! - **Rule rows only when the work landed.** A merge that was refused leaves a rule the sub wanted for code that is
//!   not in the repo; its rows go once a later round lands it. Lessons are true either way.
//! - **A visiting sub imports nothing on the host.** Its project and its main chat are on its home machine, which
//!   feeds its own brain; `subchats::on_finished` returns before this for it and [`wanted`] says no again.
//!
//! The brain is off by default (`Settings` switch `brainEnabled`), and an absent plugin or a refusing brain is a log
//! line: the rows stay unsent and the next round offers them again.

use crate::daemon::brain::cards::{self, BrainVerbs};
use crate::daemon::brain::grants;
use crate::daemon::methods::brain_health::{plugin_script, python, run_output_with, verb_command};
use crate::daemon::state::DaemonState;
use crate::daemon::subchats::decisions::is_nothing;
use crate::daemon::subchats::finish::{read_record_in, FinishRecord};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

/// The longest the brain may take to import one finish's rows (a few notes and a card each).
const IMPORT_TIMEOUT: Duration = Duration::from_secs(30);
/// The brain refuses a statement under this many characters, so shorter rows are not sent.
const MIN_STATEMENT: usize = 8;
/// A rule row starts with this, as `finish_subchat` tells a sub to write a convention every later sub must follow.
const RULE_PREFIX: &str = "rule:";
/// Keys the ledger keeps per sub: a sub finishes a few rounds, each with at most 16 rows.
const LEDGER_KEPT: usize = 200;

/// One row the brain may take: its stable key and the JSON the brain's `import` reads.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Row {
    pub key: String,
    pub value: Value,
}

fn flat(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The text after a leading `rule:` (any case), or None when the row does not start with it.
fn rule_text(row: &str) -> Option<String> {
    let t = row.trim();
    let head = t.get(..RULE_PREFIX.len())?;
    head.eq_ignore_ascii_case(RULE_PREFIX).then(|| flat(&t[RULE_PREFIX.len()..]))
}

/// `sub-<id>-<kind>-<16 hex of the sha256 of the text>`: the same words from the same sub always get the same key,
/// whichever round says them.
fn key_of(sub_id: &str, kind: &str, text: &str) -> String {
    let digest = Sha256::digest(text.to_lowercase().as_bytes());
    let hex: String = digest.iter().take(8).map(|b| format!("{b:02x}")).collect();
    format!("sub-{sub_id}-{kind}-{hex}")
}

/// The candidate rows of a finish record. `landed` is whether the sub's work is in the repo: rule rows wait for it.
pub(crate) fn rows_of(record: &FinishRecord, landed: bool) -> Vec<Row> {
    let mut rows: Vec<Row> = Vec::new();
    let mut add = |kind: &str, brain_type: &str, text: String| {
        if text.chars().count() < MIN_STATEMENT || is_nothing(&text) {
            return;
        }
        let key = key_of(&record.sub_id, kind, &text);
        if rows.iter().any(|r| r.key == key) {
            return;
        }
        // No `status`, no `keep_out`, no `no_commands`: a candidate carries words only. The brain forces source `agent`
        // and status `candidate` itself, and a rule it makes live from the card is a reminder, never a block.
        let value = json!({
            "key": key,
            "type": brain_type,
            "statement": text,
            "confidence": "inferred",
            "quote": "",
            "why": "a sub chat listed it when it finished its job",
        });
        rows.push(Row { key, value });
    };
    for row in &record.learned {
        add("lesson", "lesson", flat(row));
    }
    if landed {
        for row in &record.decided {
            if let Some(text) = rule_text(row) {
                add("rule", "rule", text);
            }
        }
    }
    rows
}

// ---- the ledger ---------------------------------------------------------------------------------------------------

fn ledger_path(root: &Path, sub_id: &str) -> Option<PathBuf> {
    // The id becomes a file name, as in `finish::record_path`.
    if sub_id.is_empty() || sub_id.contains(['/', '\\', '.']) {
        return None;
    }
    Some(root.join("brain-feed").join(format!("{sub_id}.json")))
}

fn read_ledger(root: &Path, sub_id: &str) -> Vec<String> {
    let Some(path) = ledger_path(root, sub_id) else { return Vec::new() };
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
        .unwrap_or_default()
}

fn write_ledger(root: &Path, sub_id: &str, keys: &[String]) {
    let Some(path) = ledger_path(root, sub_id) else { return };
    let kept = &keys[keys.len().saturating_sub(LEDGER_KEPT)..];
    let Ok(json) = serde_json::to_string(kept) else { return };
    if let Err(e) = std::fs::create_dir_all(path.parent().unwrap_or(root)).and_then(|()| crate::util::write_json_atomic(&path, &json)) {
        // The brain dedupes by the same key, so a lost ledger costs one more run, never a duplicate note.
        log::warn!("brain feed: the ledger of {sub_id} was not saved: {e}");
    }
}

// ---- the brain ----------------------------------------------------------------------------------------------------

/// `brain.py import --source agent --candidate`. A trait so the tests run the whole path against a fake brain.
pub(crate) trait BrainImport: Send + Sync {
    /// The parsed JSON object the verb printed, or None when it did not run.
    fn import(&self, cwd: &Path, rows: &[Value]) -> Option<Value>;

    /// `brain.py import --source agent --personal`: ideas, details and journal bullets a session review found, saved as
    /// recall-only notes in the vault (no candidate, no card). `vault` is where the brain writes: this child has no
    /// plugin option to say so.
    fn import_personal(&self, cwd: &Path, vault: &Path, rows: &[Value]) -> Option<Value>;
}

/// The installed brain plugin, run as `python -I -B scripts/brain.py` (see `brain_health`).
pub(crate) struct Installed;

impl BrainImport for Installed {
    fn import(&self, cwd: &Path, rows: &[Value]) -> Option<Value> {
        let script = plugin_script(&dirs::home_dir()?.join(".claude"))?;
        let cmd = verb_command(python(), &script, &["import", "--source", "agent", "--candidate"], cwd);
        run_import(cmd, rows, "candidate")
    }

    fn import_personal(&self, cwd: &Path, vault: &Path, rows: &[Value]) -> Option<Value> {
        let script = plugin_script(&dirs::home_dir()?.join(".claude"))?;
        let mut cmd = verb_command(python(), &script, &["import", "--source", "agent", "--personal"], cwd);
        cmd.env("BRAIN_VAULT", vault);
        run_import(cmd, rows, "personal")
    }
}

/// Runs an `import` (`mode` is its flag: `candidate` or `personal`). The verb asks the daemon whether it started this
/// exact import (`grants`); the grant is held until the run ends.
fn run_import(mut cmd: std::process::Command, rows: &[Value], mode: &str) -> Option<Value> {
    let input = serde_json::to_vec(&json!({ "rows": rows })).ok()?;
    let grant = grants::mint(&grants::import_bind_mode("agent", mode, &input));
    cmd.env(grants::ENV, grant.token());
    // Exit 1 still prints the object that says why, so the exit code is not asked.
    let (_, out) = run_output_with(cmd, Some(input), IMPORT_TIMEOUT)?;
    serde_json::from_str::<Value>(out.trim()).ok().filter(Value::is_object)
}

/// Every import into the brain, a sub's rows and a session review's, takes this: `brain.py import` has no lock across its
/// read and its write.
static ONE_AT_A_TIME: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// `brain.import(cwd, rows)` as the only import running. Blocking: call it off the runtime's threads.
pub(crate) fn import_alone(brain: &dyn BrainImport, cwd: &Path, rows: &[Value]) -> Option<Value> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    brain.import(cwd, rows)
}

/// `brain.import_personal(cwd, vault, rows)` as the only import running; blocking, like [`import_alone`].
pub(crate) fn import_personal_alone(brain: &dyn BrainImport, cwd: &Path, vault: &Path, rows: &[Value]) -> Option<Value> {
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    brain.import_personal(cwd, vault, rows)
}

/// The ids of the keep-or-drop cards an `import` answer raised (empty when it did not say `ok`).
pub(crate) fn cards_of(reply: &Value) -> Vec<String> {
    if reply.get("ok").and_then(Value::as_bool) != Some(true) {
        return Vec::new();
    }
    let imported = reply.get("imported").and_then(Value::as_array).map(|a| a.as_slice()).unwrap_or_default();
    imported.iter().filter_map(|r| r.get("card").and_then(Value::as_str)).filter(|id| cards::valid_id(id)).map(str::to_string).collect()
}

/// What one feed did.
#[derive(Debug, Default, PartialEq)]
pub(crate) struct Fed {
    /// Rows the brain took or refused for good (recorded in the ledger).
    pub settled: usize,
    /// The ids of the keep-or-drop cards the import raised.
    pub cards: Vec<String>,
}

/// Sends the rows of `record` the ledger does not hold to the brain, running in `cwd` (the main repo). The ledger
/// gains a row only when the brain's answer names it, so a refusing or absent brain loses nothing.
pub(crate) fn feed(root: &Path, record: &FinishRecord, landed: bool, cwd: &Path, brain: &dyn BrainImport) -> Fed {
    // One feed at a time: round 2 can finish while round 1's import is still running, and two imports at once can save
    // the same title twice (`brain.py import` takes no lock across its read and its write). The ledger is read inside.
    let _one = ONE_AT_A_TIME.lock().unwrap_or_else(|e| e.into_inner());
    let sub_id = record.sub_id.as_str();
    let held: HashSet<String> = read_ledger(root, sub_id).into_iter().collect();
    let fresh: Vec<Row> = rows_of(record, landed).into_iter().filter(|r| !held.contains(&r.key)).collect();
    if fresh.is_empty() {
        return Fed::default();
    }
    let values: Vec<Value> = fresh.iter().map(|r| r.value.clone()).collect();
    let Some(reply) = brain.import(cwd, &values) else {
        log::info!("brain feed: the brain did not take {sub_id}'s {} rows; the next round offers them again", fresh.len());
        return Fed::default();
    };
    if reply.get("ok").and_then(Value::as_bool) != Some(true) {
        log::info!("brain feed: the brain refused {sub_id}'s rows: {}", reply.get("error").and_then(Value::as_str).unwrap_or("no reason given"));
        return Fed::default();
    }
    let listed = |field: &str| -> Vec<&Value> { reply.get(field).and_then(Value::as_array).map(|a| a.iter().collect()).unwrap_or_default() };
    let (imported, skipped) = (listed("imported"), listed("skipped"));
    let named: HashSet<&str> = imported.iter().chain(skipped.iter()).filter_map(|r| r.get("key").and_then(Value::as_str)).collect();
    let mut ledger = read_ledger(root, sub_id);
    let mut settled = 0;
    for row in &fresh {
        if named.contains(row.key.as_str()) {
            ledger.push(row.key.clone());
            settled += 1;
        }
    }
    if settled > 0 {
        write_ledger(root, sub_id, &ledger);
    }
    let cards = imported
        .iter()
        .filter_map(|r| r.get("card").and_then(Value::as_str))
        .filter(|id| cards::valid_id(id))
        .map(str::to_string)
        .collect();
    Fed { settled, cards }
}

// ---- the hook -----------------------------------------------------------------------------------------------------

/// Whether a finish feeds the brain at all: the brain is on in Settings and the sub is not a visitor from another
/// machine (that machine's own brain takes its rows).
pub(crate) fn wanted(visiting: bool, brain_enabled: bool) -> bool {
    brain_enabled && !visiting
}

/// The folder the brain runs in: the main checkout of a worktree sub, else the folder the sub ran in. Never the
/// worktree, which is freed once the sub ends.
pub(crate) fn project_cwd(repo: Option<&str>, ran_in: Option<&Path>) -> Option<PathBuf> {
    match repo.map(str::trim).filter(|r| !r.is_empty()) {
        Some(repo) => Some(PathBuf::from(repo)),
        None => ran_in.filter(|p| !p.as_os_str().is_empty()).map(Path::to_path_buf),
    }
}

/// Where a finished sub's rows go and whether its work is in the repo.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Target {
    /// The main repo the brain runs in and keeps its cards in.
    pub cwd: PathBuf,
    /// The main chat the cards are shown in, when the registry still knows it (else the record's `parent_id`).
    pub parent: Option<String>,
    pub landed: bool,
}

/// Read synchronously at the finish, while the sub's brief still names its worktree and a refused merge is still in
/// `pending_merges`: the task that follows runs later, after the worktree may have been freed.
fn resolve(state: &DaemonState, sub_id: &str) -> Option<Target> {
    let inst = state.registry.get(sub_id);
    let info = crate::daemon::subchats::worktree::info_of(sub_id);
    let cwd = project_cwd(info.as_ref().map(|i| i.repo.as_str()), inst.as_ref().map(|i| i.cwd.as_path()))?;
    let parent = inst.and_then(|i| i.subchat_of);
    // A refused merge stays in `pending_merges` until it lands or the main chat leaves it; a sub that never had a
    // worktree has nothing to merge.
    let landed = !crate::daemon::subchats::pending_merges::contains(sub_id);
    Some(Target { cwd, parent, landed })
}

/// The one call `subchats::finished_rest` makes. Returns at once: the target is read here, the rest runs in a task.
pub(crate) fn on_finished(state: &Arc<DaemonState>, sub_id: &str) {
    on_finished_with(state, sub_id, Arc::new(Installed), Arc::new(cards::Installed));
}

pub(crate) fn on_finished_with(state: &Arc<DaemonState>, sub_id: &str, brain: Arc<dyn BrainImport>, verbs: Arc<dyn BrainVerbs>) {
    if !wanted(crate::daemon::subchats::is_visiting(sub_id), state.settings.snapshot().brain_enabled()) {
        return;
    }
    // `finished_rest` runs on the pump or on the merge thread, which entered the runtime for exactly this kind of spawn.
    let Ok(runtime) = tokio::runtime::Handle::try_current() else {
        log::debug!("brain feed: no runtime to run {sub_id}'s rows on; they are offered again at the next round");
        return;
    };
    let Some(target) = resolve(state, sub_id) else { return };
    let (state, sub_id) = (state.clone(), sub_id.to_string());
    runtime.spawn(async move {
        run(&state, &sub_id, target, brain, verbs).await;
    });
}

/// The task: reads the record, feeds the brain off the runtime's threads, then shows the cards it raised in the main
/// chat. A card that cannot be shown now waits in the brain, which posts it again at the next SessionStart.
pub(crate) async fn run(state: &Arc<DaemonState>, sub_id: &str, target: Target, brain: Arc<dyn BrainImport>, verbs: Arc<dyn BrainVerbs>) -> Fed {
    let Some(root) = crate::settings::paths::data_dir().ok() else { return Fed::default() };
    let work = {
        let (sub_id, root, target) = (sub_id.to_string(), root, target.clone());
        tokio::task::spawn_blocking(move || {
            let record = read_record_in(&root, &sub_id)?;
            let fed = feed(&root, &record, target.landed, &target.cwd, brain.as_ref());
            Some((fed, record.parent_id))
        })
    };
    let Some((fed, recorded_parent)) = work.await.ok().flatten() else { return Fed::default() };
    if let Some(parent) = target.parent.or(recorded_parent) {
        for id in &fed.cards {
            // Asked in the repo the import ran in: that is where the brain keeps the card.
            if let Err(why) = cards::post_in(state, &parent, id, verbs.clone(), Some(target.cwd.clone()), cards::Origin::Sub).await {
                log::info!("brain feed: card {id} was not shown now: {why}");
            }
        }
    }
    fed
}

#[cfg(test)]
#[path = "feed_tests.rs"]
mod tests;
