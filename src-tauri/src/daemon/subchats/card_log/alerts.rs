//! The Feed entry behind every daemon alert (Feed contract R3, pc-2006).
//!
//! A daemon question card (a stalled sub, a held merge, a vault that stopped syncing, retries
//! that ran out) is an open prompt in a window, and `cards.rs` drops every such prompt on a
//! restart. An alert that only lived as a prompt was therefore invisible whenever no window
//! showed it: the main chat was closed, the card had no chat to show in, or the daemon had
//! restarted since. Each alert also writes one `blocker` line in the main chat's card log, drawn
//! by the app (`by_app`) and tagged with its [`Alert`], so the Feed always has a row for it.
//!
//! The entry lives as long as the problem does. It is retracted when its prompt ends in any way
//! (answered, taken down because the stall resolved, dropped with an ended sub), when the sub
//! lands or ends (`retract_blockers`, `reconcile_alerts`), and by the source itself when its
//! condition is over (the vault syncs again, the merge is no longer held). A restart leaves it in
//! place and the sweeps raise the card again beside it, so one problem never has two entries.

use super::*;
use serde_json::Value;

/// One kind of daemon alert. The slug is what the entry stores in `CardEntry::alert`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Alert {
    /// A sub ended its turn without finishing, even after the nudge.
    Stalled,
    /// A sub with a turn open wrote nothing for 30 minutes.
    Stuck,
    /// A sub's process ended in the middle of a turn.
    Died,
    /// A sub has no process, never finished and has a turn open.
    Childless,
    /// A finished sub's merge waits on uncommitted files in the main checkout.
    HeldMerge,
    /// A sub's merge was refused (it left the sub role, or no main chat could show it).
    RefusedMerge,
    /// The brain's vault stopped committing or pushing.
    Vault,
    /// A chat could not reach the API after every retry.
    RetriesRanOut,
    /// Recordings wait because the speech-to-text engine cannot start (pc-2003 step 7).
    VoiceEngine,
    /// Recordings failed transcription for good and wait for Joe's retry (pc-2003 step 7).
    VoiceTranscribe,
    /// A plain chat said it waits on something and nothing has woken it for hours (pc-2108 b).
    StaleWaiting,
}

impl Alert {
    pub const ALL: [Alert; 11] = [
        Alert::Stalled,
        Alert::Stuck,
        Alert::Died,
        Alert::Childless,
        Alert::HeldMerge,
        Alert::RefusedMerge,
        Alert::Vault,
        Alert::RetriesRanOut,
        Alert::VoiceEngine,
        Alert::VoiceTranscribe,
        Alert::StaleWaiting,
    ];

    pub fn slug(self) -> &'static str {
        match self {
            Alert::Stalled => "stalled",
            Alert::Stuck => "stuck",
            Alert::Died => "died",
            Alert::Childless => "childless",
            Alert::HeldMerge => "held_merge",
            Alert::RefusedMerge => "refused_merge",
            Alert::Vault => "vault",
            Alert::RetriesRanOut => "retries_ran_out",
            Alert::VoiceEngine => "voice_engine",
            Alert::VoiceTranscribe => "voice_transcribe",
            Alert::StaleWaiting => "stale_waiting",
        }
    }

    pub fn from_slug(slug: &str) -> Option<Alert> {
        Alert::ALL.into_iter().find(|a| a.slug() == slug)
    }

    /// The Feed contract kind (`feed-contract.ts`) the entry is classified as: a sub or chat
    /// that needs Joe is a problem, the app's own plumbing an app problem. Both are locked to Feed.
    pub fn feed_kind(self) -> &'static str {
        match self {
            Alert::Vault | Alert::VoiceEngine | Alert::VoiceTranscribe => "app_problem",
            _ => "problem",
        }
    }
}

/// What an alert entry says: the verdict line, the plain words and any extra points.
#[derive(Clone, Debug, Default)]
pub struct AlertText {
    pub verdict: String,
    pub text: String,
    pub points: Vec<String>,
}

/// The data dir the alert entries go to. A test that never chose one (`TempDataDir`) writes
/// nothing, so a run of the suite never leaves a card log in the real app data.
pub(super) fn alert_root() -> Option<PathBuf> {
    #[cfg(test)]
    if std::env::var_os("CC_DATA_DIR").is_none() {
        return None;
    }
    crate::settings::paths::data_dir().ok()
}

pub(super) fn is_open(e: &CardEntry, alert: Alert, sub_id: Option<&str>) -> bool {
    e.kind == KIND_BLOCKER && !e.retracted && e.alert.as_deref() == Some(alert.slug()) && e.sub_id.as_deref() == sub_id
}

/// The alerts a daemon card of `kind` stands for: the card ending (answered, taken down,
/// dropped) settles them. A kind that is not listed is no alert.
pub fn alerts_for_card_kind(kind: &str) -> &'static [Alert] {
    match kind {
        "subchat_unfinished" => &[Alert::Stalled, Alert::Died, Alert::Childless],
        "subchat_stuck" => &[Alert::Stuck],
        "subchat_merge_blocked" => &[Alert::HeldMerge],
        "net_retry_exhausted" => &[Alert::RetriesRanOut],
        "brain_vault_sync" => &[Alert::Vault],
        "voice_transcribe_failed" => &[Alert::VoiceTranscribe],
        _ => &[],
    }
}

/// Writes the entry for `alert` in `parent`'s log unless one is already open for the same
/// `sub_id` (a restart re-raises the card, a sweep asks again). `None` when it was already open
/// or could not be stored.
pub(crate) fn raise_alert_in(
    root: &Path,
    state: &Arc<DaemonState>,
    parent: &str,
    sub_id: Option<&str>,
    alert: Alert,
    draft: AlertText,
) -> Option<CardEntry> {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    if read_in(root, parent).iter().any(|e| is_open(e, alert, sub_id)) {
        return None;
    }
    let sub_name = match sub_id {
        Some(id) => state.registry.get(id).map(|i| sub_name(&i)),
        None => Some("Vault".to_string()).filter(|_| alert == Alert::Vault),
    };
    let mut entry = CardEntry {
        id: format!("alert-{}-{}", alert.slug(), uuid::Uuid::new_v4()),
        ts: now_ms(),
        parent_id: parent.to_string(),
        kind: KIND_BLOCKER.into(),
        sub_id: sub_id.map(str::to_string),
        sub_name,
        verdict: draft.verdict,
        tone: Some("bad".into()),
        text: draft.text,
        points: draft.points,
        by_app: true,
        alert: Some(alert.slug().to_string()),
        ..CardEntry::default()
    };
    store_locked(state, root, &mut entry).then_some(entry)
}

/// [`raise_alert_in`] on the real data dir. A visiting sub's alert is its home's to draw (its main
/// chat lives there), so nothing is written here for it.
pub fn raise_alert(state: &Arc<DaemonState>, parent: &str, sub_id: Option<&str>, alert: Alert, draft: AlertText) -> Option<CardEntry> {
    if sub_id.is_some_and(crate::daemon::subchats::is_visiting) {
        return None;
    }
    raise_alert_in(&alert_root()?, state, parent, sub_id, alert, draft)
}

/// Marks every open entry of `alerts` about `sub_id` in `parent`'s log retracted and announces
/// each. Returns how many it took down.
pub(crate) fn settle_alerts_in(root: &Path, state: &Arc<DaemonState>, parent: &str, sub_id: Option<&str>, alerts: &[Alert]) -> usize {
    let _guard = LOG_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let mut n = 0;
    for mut entry in read_in(root, parent) {
        if !alerts.iter().any(|a| is_open(&entry, *a, sub_id)) {
            continue;
        }
        entry.retracted = true;
        if let Err(e) = replace_line(root, parent, &entry) {
            log::warn!("subchats: could not retract alert card {} for {parent}: {e}", entry.id);
            continue;
        }
        state.notifier.publish(NOTIFY, json!({ "session_id": parent, "card": entry, "replace": true }));
        n += 1;
    }
    n
}

pub fn settle_alerts(state: &Arc<DaemonState>, parent: &str, sub_id: Option<&str>, alerts: &[Alert]) -> usize {
    match alert_root() {
        Some(root) => settle_alerts_in(&root, state, parent, sub_id, alerts),
        None => 0,
    }
}

/// Takes down the open `alerts` rows that name no sub, in every main chat's log. For the vault: its row is held
/// in memory by the sync only for the life of the process, so a row left by an earlier run is found by scanning.
pub(crate) fn settle_alerts_everywhere_in(root: &Path, state: &Arc<DaemonState>, alerts: &[Alert]) -> usize {
    let Ok(dir) = std::fs::read_dir(root.join("subchats")) else { return 0 };
    let mut n = 0;
    for file in dir.flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        if let Some(parent) = name.strip_suffix(".cards.jsonl") {
            n += settle_alerts_in(root, state, parent, None, alerts);
        }
    }
    n
}

/// Takes down the open `alert` rows about `sub_id` in every main chat's log. For a row whose main chat is not
/// known any more: a refused merge drawn in the project's main chat, or flushed there later from the hold.
pub(crate) fn settle_sub_alert_everywhere_in(root: &Path, state: &Arc<DaemonState>, sub_id: &str, alert: Alert) -> usize {
    let Ok(dir) = std::fs::read_dir(root.join("subchats")) else { return 0 };
    let mut n = 0;
    for file in dir.flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        if let Some(parent) = name.strip_suffix(".cards.jsonl") {
            n += settle_alerts_in(root, state, parent, Some(sub_id), &[alert]);
        }
    }
    n
}

pub fn settle_alerts_everywhere(state: &Arc<DaemonState>, alerts: &[Alert]) -> usize {
    match alert_root() {
        Some(root) => settle_alerts_everywhere_in(&root, state, alerts),
        None => 0,
    }
}

/// The main chat whose log holds `sub_id`'s alerts: its row's, else the record of a sub that ran
/// elsewhere.
fn parent_of(state: &DaemonState, sub_id: &str) -> Option<String> {
    state
        .registry
        .get(sub_id)
        .and_then(|i| i.subchat_of.clone())
        .or_else(|| crate::daemon::subchats::remote::records::get(sub_id).map(|r| r.main_id))
}

/// Takes down every open alert about `sub_id`: it finished, ended or left the sub role.
pub fn settle_sub_alerts(state: &Arc<DaemonState>, sub_id: &str) -> usize {
    match parent_of(state, sub_id) {
        Some(parent) => settle_alerts(state, &parent, Some(sub_id), &Alert::ALL),
        None => 0,
    }
}

/// Takes down the alerts about `sub_id` that a finish ends: the sub is no longer stalled, stuck, dead
/// or out of retries. A held or refused merge outlives the finish.
pub fn settle_sub_stalls(state: &Arc<DaemonState>, sub_id: &str) -> usize {
    match parent_of(state, sub_id) {
        Some(parent) => settle_alerts(
            state,
            &parent,
            Some(sub_id),
            &[Alert::Stalled, Alert::Stuck, Alert::Died, Alert::Childless, Alert::RetriesRanOut],
        ),
        None => 0,
    }
}

/// Takes down the alerts a daemon card stood for, given the card's prompt payload. The card
/// shows in `display_session_id`'s window and the entry was written in that chat's log.
pub fn settle_for_prompt(state: &Arc<DaemonState>, payload: &Value) -> usize {
    let alerts = alerts_for_card_kind(payload["card_kind"].as_str().unwrap_or(""));
    let Some(parent) = payload["display_session_id"].as_str().filter(|_| !alerts.is_empty()) else { return 0 };
    settle_alerts(state, parent, payload["sub_id"].as_str(), alerts)
}

/// Whether the problem an open entry names is over: its sub finished, ended or is gone, its held
/// merge is no longer held, or its chat is no longer out of retries. The sub's own row is
/// trusted only once the registry has been restored.
fn is_over(state: &DaemonState, alert: Alert, sub_id: &str) -> bool {
    // A held merge belongs to a sub that has finished, so a finish does not end it; only the merge landing does.
    let finish_ends_it = !matches!(alert, Alert::HeldMerge | Alert::RefusedMerge);
    let over = match state.registry.get(sub_id) {
        None => super::super::held::chat_gone(state, sub_id),
        Some(i) => i.ended_at.is_some() || i.end_reason.is_some() || (finish_ends_it && i.subchat_finished),
    };
    over
        || match alert {
            Alert::HeldMerge => !super::super::pending_merges::get(sub_id).is_some_and(|p| p.cause == super::super::pending_merges::Cause::DirtyFiles),
            Alert::RetriesRanOut => !crate::daemon::net_retry::holds_off_stall_checks(sub_id),
            // The chat is the subject: it moved (a turn runs) or settled on another status.
            Alert::StaleWaiting => state.registry.get(sub_id).is_some_and(|i| i.busy || i.awaiting.as_deref() != Some("waiting")),
            _ => false,
        }
}

/// Retracts every open alert entry whose problem is over, in every main chat's log. Covers what
/// no card end reached: a sub that ended while the daemon was down, a merge somebody landed by hand.
pub(crate) fn reconcile_alerts_in(root: &Path, state: &Arc<DaemonState>) -> usize {
    let Ok(dir) = std::fs::read_dir(root.join("subchats")) else { return 0 };
    let mut n = 0;
    for file in dir.flatten() {
        let name = file.file_name().to_string_lossy().into_owned();
        let Some(parent) = name.strip_suffix(".cards.jsonl") else { continue };
        // A retries row of a plain chat has no sub: the chat itself is the subject. The vault row has neither and is
        // taken down by the sync that ends its outage (`settle_alerts_everywhere`).
        let over: Vec<(Alert, Option<String>)> = read_in(root, parent)
            .into_iter()
            .filter(|e| e.kind == KIND_BLOCKER && !e.retracted)
            .filter_map(|e| {
                let alert = Alert::from_slug(e.alert.as_deref()?)?;
                let subject = match (&e.sub_id, alert) {
                    (Some(sub), _) => sub.clone(),
                    (None, Alert::RetriesRanOut | Alert::StaleWaiting) => parent.to_string(),
                    (None, _) => return None,
                };
                is_over(state, alert, &subject).then_some((alert, e.sub_id))
            })
            .collect();
        for (alert, sub) in over {
            n += settle_alerts_in(root, state, parent, sub.as_deref(), &[alert]);
        }
    }
    n
}

/// [`reconcile_alerts_in`] on the real data dir, at most once in five minutes: it reads every
/// card log.
pub fn reconcile_alerts(state: &Arc<DaemonState>) -> usize {
    static LAST: Mutex<Option<std::time::Instant>> = Mutex::new(None);
    let Some(root) = alert_root() else { return 0 };
    {
        let mut last = LAST.lock().unwrap_or_else(|p| p.into_inner());
        if last.is_some_and(|t| t.elapsed() < std::time::Duration::from_secs(300)) {
            return 0;
        }
        *last = Some(std::time::Instant::now());
    }
    reconcile_alerts_in(&root, state)
}

/// A refused merge no main chat could show yet, kept until one can: `<data>/subchats/held-alerts.json`.
/// Every field has a default so a file an older or newer build wrote still loads.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct HeldAlert {
    #[serde(default)]
    pub sub_id: String,
    #[serde(default)]
    pub project_id: String,
    #[serde(default)]
    pub alert: String,
    #[serde(default)]
    pub verdict: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub points: Vec<String>,
}

const HELD_FILE: &str = "held-alerts.json";

pub(crate) fn held_path(root: &Path) -> PathBuf {
    root.join("subchats").join(HELD_FILE)
}

/// `Err` when the file exists but cannot be read now: a writer stops then, since replacing it would
/// drop every alert in it.
pub(crate) fn read_held(root: &Path) -> std::io::Result<Vec<HeldAlert>> {
    super::super::jsonfile::read_list_guarded(&held_path(root))
}

pub(super) fn write_held(root: &Path, held: &[HeldAlert]) {
    let path = held_path(root);
    if held.is_empty() {
        let _ = std::fs::remove_file(path);
    } else if let Err(e) = super::super::jsonfile::write_json(&path, held) {
        log::warn!("subchats: could not keep the held alerts: {e}");
    }
}

/// The main chat of `project_id` an alert may be drawn in: the one its settings name, else its
/// newest live main chat.
pub(crate) fn project_main_chat(state: &DaemonState, project_id: &str) -> Option<String> {
    if project_id.is_empty() {
        return None;
    }
    let pointed = state.settings.snapshot().projects.into_iter().find(|p| p.id == project_id).and_then(|p| p.main_chat_id);
    if let Some(id) = pointed.filter(|id| super::super::held::chat_live(state, id)) {
        return Some(id);
    }
    let mode_on = super::super::main_pointer::mode_on();
    state
        .registry
        .list()
        .into_iter()
        .filter(|i| i.project_id == project_id && super::super::main_pointer::is_live_main(i, &mode_on))
        .max_by(|a, b| a.started_at.cmp(&b.started_at))
        .map(|i| i.session_id)
}

/// Draws a refused merge of a sub that left the sub role (`worktree::on_moved`). With no parent
/// the project's own main chat shows it; with none open either, it is kept in
/// `held-alerts.json` and [`flush_held_alerts`] draws it once one launches. Returns where it went.
pub(crate) fn raise_or_hold_in(root: &Path, state: &Arc<DaemonState>, parent: Option<&str>, sub_id: &str, alert: Alert, draft: AlertText) -> Option<String> {
    let project = state.registry.get(sub_id).map(|i| i.project_id).unwrap_or_default();
    // A parent that is gone (an orphan promoted when its main chat closed) has no window: its log is never opened.
    let target = parent.filter(|p| super::super::held::chat_live(state, p)).map(str::to_string).or_else(|| project_main_chat(state, &project));
    match target {
        Some(target) => {
            raise_alert_in(root, state, &target, Some(sub_id), alert, draft);
            Some(target)
        }
        None => {
            let _guard = LOG_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            let Ok(mut held) = read_held(root) else { return None };
            if !held.iter().any(|h| h.sub_id == sub_id && h.alert == alert.slug()) {
                held.push(HeldAlert {
                    sub_id: sub_id.to_string(),
                    project_id: project,
                    alert: alert.slug().to_string(),
                    verdict: draft.verdict,
                    text: draft.text,
                    points: draft.points,
                });
                write_held(root, &held);
            }
            None
        }
    }
}

pub(crate) fn raise_or_hold(state: &Arc<DaemonState>, parent: Option<&str>, sub_id: &str, alert: Alert, draft: AlertText) -> Option<String> {
    raise_or_hold_in(&alert_root()?, state, parent, sub_id, alert, draft)
}

/// Draws every held alert whose project has a main chat now. Returns how many it drew.
pub(crate) fn flush_held_alerts_in(root: &Path, state: &Arc<DaemonState>) -> usize {
    let Ok(held) = read_held(root) else { return 0 };
    let mut drawn: Vec<(String, String)> = Vec::new();
    for h in held {
        let (Some(alert), Some(target)) = (Alert::from_slug(&h.alert), project_main_chat(state, &h.project_id)) else { continue };
        raise_alert_in(root, state, &target, Some(&h.sub_id), alert, AlertText { verdict: h.verdict, text: h.text, points: h.points });
        // `None` from the raise is "already open" or "could not be stored": only an open row lets the hold go.
        if read_in(root, &target).iter().any(|e| is_open(e, alert, Some(&h.sub_id))) {
            drawn.push((h.sub_id, h.alert));
        }
    }
    if drawn.is_empty() {
        return 0;
    }
    // Read again under the lock: a hold added while this ran stays, only what was drawn goes.
    let _guard = LOG_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    if let Ok(mut now) = read_held(root) {
        now.retain(|h| !drawn.contains(&(h.sub_id.clone(), h.alert.clone())));
        write_held(root, &now);
    }
    drawn.len()
}

pub fn flush_held_alerts(state: &Arc<DaemonState>) -> usize {
    match alert_root() {
        Some(root) => flush_held_alerts_in(&root, state),
        None => 0,
    }
}
