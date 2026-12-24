//! Reads the reset text of a quota error into a reset epoch, so the shim can emit
//! the `rate_limit_event` the daemon blocks a Google account on.
//!
//! agy's quota error shape was never seen from a real error (docs/architecture/harness-adapter.md,
//! "Round G7": fixture only). So this reads only two shapes it can be sure of, and
//! returns `None` for everything else, which leaves the plain error line as it is:
//! an RFC 3339 time (what `agy usage --json` writes for a reset), or a duration
//! after "in" (`in 3h 20m`, `in 4 days, 7 hours`, the way agy's own usage text
//! says it). A reset it cannot read blocks nothing, which can only leave a spawn
//! where it would have been.

/// Whether a usage-limit error on a turn run with `model` may block the Google account.
/// `routing::limits::harness_limit` counts only the Gemini group's windows, so a Claude or GPT
/// model on agy (another quota pool) must not freeze the Gemini chats. Only a name that reads as
/// one of those pools is exempt: no model, the daemon's `default` sentinel and an id that names
/// nothing (agy's own ids are not verified to carry "gemini") run the account's default Gemini
/// model, so they block as before.
pub fn model_blocks_account(model: Option<&str>) -> bool {
    let m = model.map(|m| m.trim().to_ascii_lowercase()).unwrap_or_default();
    !["claude", "gpt", "openai"].iter().any(|other| m.contains(other))
}

/// The reset as Unix seconds, when `text` is one of the two shapes above and the
/// moment is still ahead of `now`.
pub fn reset_epoch(text: &str, now: i64) -> Option<i64> {
    let text = text.trim().trim_end_matches(['.', ')']).trim_start_matches('(').trim();
    let at = chrono::DateTime::parse_from_rfc3339(text.split_whitespace().next()?)
        .ok()
        .map(|t| t.timestamp())
        .or_else(|| duration_secs(text.strip_prefix("in ")?).map(|d| now + d))?;
    (at > now).then_some(at)
}

/// `rateLimitType` for the event: a reset more than five hours away cannot be the
/// 5h window, so it is the weekly one. The daemon only keeps this as the label of the block.
pub fn window_type(reset_at: i64, now: i64) -> &'static str {
    if reset_at - now > 5 * 3600 { "seven_day" } else { "five_hour" }
}

/// `3h 20m`, `1h20m`, `4 days, 7 hours`: every number needs a unit, none repeats,
/// and nothing else may stand in the text.
fn duration_secs(text: &str) -> Option<i64> {
    let mut total = 0i64;
    let mut seen = Vec::new();
    let mut rest = text.trim();
    while !rest.is_empty() {
        let digits = rest.find(|c: char| !c.is_ascii_digit())?;
        if digits == 0 {
            return None;
        }
        let n: i64 = rest[..digits].parse().ok()?;
        rest = rest[digits..].trim_start();
        let unit_len = rest.find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(rest.len());
        let (unit, secs) = match &rest[..unit_len].to_ascii_lowercase()[..] {
            "d" | "day" | "days" => ("d", 86_400),
            "h" | "hr" | "hrs" | "hour" | "hours" => ("h", 3_600),
            "m" | "min" | "mins" | "minute" | "minutes" => ("m", 60),
            "s" | "sec" | "secs" | "second" | "seconds" => ("s", 1),
            _ => return None,
        };
        if seen.contains(&unit) {
            return None;
        }
        seen.push(unit);
        total = total.checked_add(n.checked_mul(secs)?)?;
        rest = rest[unit_len..].trim_start_matches([' ', ',']).trim_start();
        // "and" between the last two parts ("4 days and 7 hours").
        rest = rest.strip_prefix("and ").unwrap_or(rest);
    }
    (total > 0).then_some(total)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000;

    #[test]
    fn an_rfc3339_time_ahead_of_now_is_the_reset() {
        let t = chrono::DateTime::from_timestamp(NOW + 3600, 0).unwrap().to_rfc3339();
        assert_eq!(reset_epoch(&t, NOW), Some(NOW + 3600));
        assert_eq!(reset_epoch("2026-12-25T23:12:13Z", NOW - 100_000_000), chrono::DateTime::parse_from_rfc3339("2026-12-25T23:12:13Z").ok().map(|t| t.timestamp()));
    }

    #[test]
    fn a_duration_after_in_counts_from_now() {
        assert_eq!(reset_epoch("in 3h 20m", NOW), Some(NOW + 3 * 3600 + 20 * 60));
        assert_eq!(reset_epoch("in 1h20m", NOW), Some(NOW + 3600 + 20 * 60));
        assert_eq!(reset_epoch("in 4 days, 7 hours", NOW), Some(NOW + 4 * 86_400 + 7 * 3600));
        assert_eq!(reset_epoch("in 4 days and 7 hours", NOW), Some(NOW + 4 * 86_400 + 7 * 3600));
        assert_eq!(reset_epoch("in 45 minutes.", NOW), Some(NOW + 45 * 60));
    }

    #[test]
    fn anything_else_is_no_reset_and_so_no_block() {
        for text in ["", "soon", "at 14:00", "tomorrow", "in a while", "in 3", "in h", "in 3x", "in 3h 3h", "in 0m", "in 3h and", "14:00"] {
            assert_eq!(reset_epoch(text, NOW), None, "{text:?}");
        }
        let past = chrono::DateTime::from_timestamp(NOW - 1, 0).unwrap().to_rfc3339();
        assert_eq!(reset_epoch(&past, NOW), None, "a reset already behind now blocks nothing");
        assert_eq!(reset_epoch("in 99999999999999999999h", NOW), None, "overflow is no reset");
    }

    #[test]
    fn the_window_is_weekly_only_when_the_reset_is_beyond_five_hours() {
        assert_eq!(window_type(NOW + 3600, NOW), "five_hour");
        assert_eq!(window_type(NOW + 5 * 3600, NOW), "five_hour");
        assert_eq!(window_type(NOW + 5 * 3600 + 1, NOW), "seven_day");
    }
}
