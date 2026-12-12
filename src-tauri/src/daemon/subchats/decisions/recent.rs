use super::*;

// ---- recent card answers (the duplicate-question check) --------------------

/// The log a card asked by `asker` is written to, and the sub id its entries carry
/// (`None` for a main chat's own). `None` when the asker writes no log at all.
pub(crate) fn card_log_owner(state: &DaemonState, asker: &str) -> Option<(String, Option<String>)> {
    log_owner(state, asker).map(|(owner, _, sub)| (owner, sub))
}

/// Joe's live card answers in `owner`'s log from the `days` days up to `today`, oldest
/// first, so a caller that lets the later of two equal matches win gets the newest. The
/// whole file is read, not the capped slice a sub is shown: an answer from last week is
/// exactly what the check looks for. An entry without a readable date or its question is
/// left out, because it could not be matched or told apart from an old one.
pub(crate) fn recent_card_answers(owner: &str, today: chrono::NaiveDate, days: i64) -> Vec<Entry> {
    let Some(root) = data_root() else { return Vec::new() };
    recent_card_answers_in(&root, owner, today, days)
}

pub(crate) fn recent_card_answers_in(root: &Path, owner: &str, today: chrono::NaiveDate, days: i64) -> Vec<Entry> {
    let oldest = today - chrono::Duration::days(days);
    load_in(root, owner)
        .into_iter()
        .filter(|e| e.kind == Kind::Card && e.is_live() && e.question.is_some())
        .filter(|e| {
            chrono::NaiveDate::parse_from_str(&e.date, "%Y-%m-%d").is_ok_and(|d| d >= oldest && d <= today)
        })
        .collect()
}
