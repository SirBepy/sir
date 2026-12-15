//! Round detection: whether a finished sub reads as one numbered round of a job
//! that nothing continues.

use crate::daemon::state::DaemonState;

/// Whether `text` names a numbered round or step: "round 2", "Step 3", "part 1 of 4",
/// "1 of 3". Tokens split on anything but letters and digits, so "Slack round 1:" and
/// "round-2" both read; "around 2" and "Fix the bug" do not.
pub(super) fn looks_like_round(text: &str) -> bool {
    let lower = text.to_lowercase();
    let toks: Vec<&str> = lower.split(|c: char| !c.is_alphanumeric()).filter(|t| !t.is_empty()).collect();
    let num = |t: &str| t.chars().all(|c| c.is_ascii_digit());
    toks.windows(2).any(|w| matches!(w[0], "round" | "step" | "part" | "phase") && num(w[1]))
        || toks.windows(3).any(|w| num(w[0]) && w[1] == "of" && num(w[2]))
}

/// True when `sub_id` (finished) reads as one round of a job, no other unfinished sub of
/// its main chat shares its `feature`, and the main chat holds no open run. A queued sub
/// has a registry row, so `live_subs` counts it. Only the brief's own words are read here;
/// none of them reaches the rider (the sentence is fixed).
pub(in crate::daemon::subchats) fn round_is_unfollowed(state: &DaemonState, parent: &str, sub_id: &str, name: &str) -> bool {
    let brief = crate::sessions::chat_config::get(sub_id).and_then(|c| c.subchat);
    let task_line = brief.as_ref().map(|b| b.task.lines().next().unwrap_or("").to_string()).unwrap_or_default();
    let feature = brief.as_ref().and_then(|b| b.feature.clone());
    if ![name, task_line.as_str(), feature.as_deref().unwrap_or("")].iter().any(|t| looks_like_round(t)) {
        return false;
    }
    if super::super::run::has_open_run(parent) {
        return false;
    }
    let Some(feature) = feature else { return true };
    !super::super::family::live_subs(state, parent).into_iter().filter(|m| m.sub_id != sub_id && !m.finished).any(|m| {
        crate::sessions::chat_config::get(&m.sub_id)
            .and_then(|c| c.subchat)
            .and_then(|b| b.feature)
            .is_some_and(|f| f.eq_ignore_ascii_case(&feature))
    })
}
