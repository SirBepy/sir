//! Daemon-owned "context window remaining" - the single source of truth for
//! how full a session's context window is. The frontend chip used to compute
//! this itself (`src/views/sessions/session-statusbar-helpers.ts`), which had a
//! null-model-default bug on early turns and no sticky correction. This module
//! ports the window heuristic EXACTLY, then layers a stateless sticky
//! correction on top, and exposes the result over IPC + the daemon hooks
//! server so every surface reads the same number.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use ts_rs::TS;

// `pub`, not a `pub use` shim: `generate_handler!` needs the `__cmd__*` items
// the command macro emits beside each fn, and those do not travel through a re-export.
pub mod commands;

/// How full a session's context window is, computed from its transcript.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct ContextStatus {
    /// Model id from the last usage line that carries one (e.g. "claude-opus-4-8").
    pub model: String,
    /// Effective context window in tokens.
    pub window: u64,
    /// Current occupancy = the LAST usage line's occupancy (latest turn).
    pub occupancy: u64,
    /// window - occupancy, saturating at 0.
    pub remaining: u64,
    /// round(occupancy / window * 100), clamped 0..=100.
    pub pct_used: u8,
    /// 100 - pct_used.
    pub pct_left: u8,
    /// "proven" when the >200K sticky correction fired, "heuristic" for a Claude
    /// model guessed from its name, "configured" when the window is the chat's
    /// provider's own figure, "unknown" when there is none.
    pub confidence: String,
    /// False when nothing states this chat's window (an endpoint preset with no
    /// published figure): `window`, `remaining`, `pct_used` and `pct_left` are then
    /// 0 and mean nothing, and a surface shows the token count without a percent.
    /// Defaults to true so a payload from a peer that predates the field reads
    /// as before.
    #[serde(default = "window_known_default")]
    pub window_known: bool,
}

fn window_known_default() -> bool {
    true
}

/// What the daemon knows about a chat's window beyond its transcript. The
/// transcript's model is no help on an endpoint account: the CLI records the
/// alias it was given (`sonnet`, pinned to the provider's model id), so the name
/// heuristic reads a 262K Kimi chat as a 200K Claude one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum WindowHint {
    /// A Claude account: the model-name heuristic and its sticky correction.
    #[default]
    Heuristic,
    /// The provider's stated window.
    Fixed(u64),
    /// An endpoint whose window is not stated: no percent is better than a wrong one.
    Unknown,
}

impl WindowHint {
    /// The hint for a chat on `account` running `chat_model`.
    pub fn for_account(account: &crate::accounts::Account, chat_model: &str) -> Self {
        if account.is_harness() {
            return Self::Fixed(crate::harness::AGY_CONTEXT_WINDOW);
        }
        if !account.is_endpoint() {
            return Self::Heuristic;
        }
        match account.endpoint.as_ref().and_then(|e| e.context_window(chat_model)) {
            Some(w) => Self::Fixed(w),
            None => Self::Unknown,
        }
    }

    /// The hint for a registered chat: its account (from the registry) and the
    /// model it was started with. A chat with no account, or one the registry
    /// no longer lists, reads as Claude.
    pub fn for_session(registry: &crate::sessions::registry::Registry, session_id: &str) -> Self {
        registry.get(session_id).map_or(Self::Heuristic, |inst| Self::for_instance(&inst))
    }

    /// [`Self::for_session`] from the instance itself, for the app-side command
    /// that holds only its mirrored copy of the registry.
    pub fn for_instance(inst: &crate::types::Instance) -> Self {
        let Some(account_id) = inst.account_id.as_deref() else { return Self::Heuristic };
        crate::accounts::load_registry()
            .iter()
            .find(|a| a.id == account_id)
            .map_or(Self::Heuristic, |a| Self::for_account(a, &inst.model))
    }
}

impl ContextStatus {
    /// This status re-read under `hint`. The single place a non-Claude window
    /// replaces the heuristic, so every surface (chip, hover cards, dashboard,
    /// nudges) agrees; `subchats::ceiling` then measures a sub against its compact limit.
    pub fn with_hint(self, hint: WindowHint) -> Self {
        match hint {
            WindowHint::Heuristic => self,
            WindowHint::Fixed(window) => Self::of_window(self.model, self.occupancy, window, "configured"),
            WindowHint::Unknown => Self {
                window: 0,
                remaining: 0,
                pct_used: 0,
                pct_left: 0,
                confidence: "unknown".to_string(),
                window_known: false,
                ..self
            },
        }
    }

    fn of_window(model: String, occupancy: u64, window: u64, confidence: &str) -> Self {
        let remaining = window.saturating_sub(occupancy);
        let pct_used = if window == 0 {
            0u8
        } else {
            // round(occupancy / window * 100), clamped 0..=100.
            let raw = ((occupancy as f64) / (window as f64) * 100.0).round();
            raw.clamp(0.0, 100.0) as u8
        };
        Self {
            model,
            window,
            occupancy,
            remaining,
            pct_used,
            pct_left: 100u8.saturating_sub(pct_used),
            confidence: confidence.to_string(),
            window_known: true,
        }
    }
}

/// Window heuristic, kept in sync with the frontend's `modelContextWindow`
/// (session-statusbar-helpers.ts):
///   claude-3*opus -> 200K; any other opus or fable -> 1M; sonnet-5/sonnet-4-6
///   -> 1M; everything else -> 200K.
/// Opus/fable use a blocklist (new versions default to 1M without a code
/// change); sonnet uses a narrow allowlist instead, since older sonnet
/// (4.0/4.5/3.x) isn't confirmed 1M by default and the sticky correction
/// below only ever raises the window, never lowers it.
fn model_window(model: &str) -> u64 {
    // /claude-3[^0-9]*opus/i : "claude-3" then non-digits then "opus".
    let lower = model.to_ascii_lowercase();
    if is_claude_3_opus(&lower) {
        return 200_000;
    }
    if lower.contains("opus") || lower.contains("fable") {
        return 1_000_000;
    }
    if lower.contains("sonnet-5") || lower.contains("sonnet-4-6") {
        return 1_000_000;
    }
    200_000
}

/// Rust port of the regex `/claude-3[^0-9]*opus/i` (already lowercased input).
/// Matches "claude-3", then a run of non-digit chars, then "opus".
fn is_claude_3_opus(lower: &str) -> bool {
    let Some(after) = lower.find("claude-3").map(|i| i + "claude-3".len()) else {
        return false;
    };
    let rest = &lower[after..];
    // Scan the non-digit run that follows, then require "opus" at its end-ish.
    // The regex allows "opus" anywhere inside that non-digit run, so search for
    // "opus" within the leading non-digit prefix of `rest`.
    let non_digit_prefix_end = rest
        .char_indices()
        .find(|(_, c)| c.is_ascii_digit())
        .map(|(i, _)| i)
        .unwrap_or(rest.len());
    rest[..non_digit_prefix_end].contains("opus")
}

/// Pure scoring with no file IO: given the per-line occupancies (in transcript
/// order) and the resolved model string, produce a ContextStatus. This is the
/// testable heart of the module; `compute_context_status` is just the IO shell
/// that feeds it.
///
/// - current occupancy = the LAST element (latest turn, NOT cumulative).
/// - max occupancy = the MAX across all elements (drives the sticky correction).
/// - window = model heuristic, then `max(window, 1_000_000)` if any single turn
///   ever exceeded 200K (proof the real window is at least 1M).
/// - confidence = "proven" when max occupancy > 200K, else "heuristic".
///
/// Returns None when there are no usage lines at all.
pub fn score_context(occupancies: &[u64], model: &str) -> Option<ContextStatus> {
    let occupancy = *occupancies.last()?;
    let max_occupancy = occupancies.iter().copied().max().unwrap_or(occupancy);
    Some(score_parts(occupancy, max_occupancy, model))
}

/// [`score_context`] from the two numbers it actually needs, so a reader that
/// keeps a running `(last, max)` instead of every occupancy scores identically.
pub(crate) fn score_parts(occupancy: u64, max_occupancy: u64, model: &str) -> ContextStatus {
    let mut window = model_window(model);
    let sticky_fired = max_occupancy > 200_000;
    if sticky_fired {
        // Any single turn over 200K proves the window is at least 1M, regardless
        // of what the model-name heuristic guessed.
        window = window.max(1_000_000);
    }

    let confidence = if sticky_fired { "proven" } else { "heuristic" };
    ContextStatus::of_window(model.to_string(), occupancy, window, confidence)
}

/// One usage line's contribution, extracted from a parsed JSONL value.
/// Returns `(occupancy, model)` where occupancy = input + cache_read +
/// cache_creation, and model is the message.model field if present. Returns
/// None for lines that carry no `message.usage.input_tokens` block.
pub(crate) fn usage_from_line(v: &serde_json::Value) -> Option<(u64, Option<String>)> {
    // Same lookup order as walker.rs: prefer message.usage, fall back to usage.
    let usage = v
        .get("message")
        .and_then(|m| m.get("usage"))
        .or_else(|| v.get("usage"))?;
    // Only count lines that actually carry input_tokens (a real usage block).
    let input = usage.get("input_tokens").and_then(|n| n.as_u64())?;
    let cache_read = usage
        .get("cache_read_input_tokens")
        .and_then(|n| n.as_u64())
        .unwrap_or(0);
    let cache_creation = usage
        .get("cache_creation_input_tokens")
        .and_then(|n| n.as_u64())
        .unwrap_or(0);
    let occupancy = input
        .saturating_add(cache_read)
        .saturating_add(cache_creation);

    // Model lives at message.model (assistant lines) with a top-level fallback.
    let model = v
        .get("message")
        .and_then(|m| m.get("model"))
        .or_else(|| v.get("model"))
        .and_then(|m| m.as_str())
        .map(|s| s.to_string());

    Some((occupancy, model))
}

/// `(pre_tokens, post_tokens)` of a compaction boundary line, in either shape
/// the CLI writes it: `compact_metadata.post_tokens` on stdout (stream-json) and
/// `compactMetadata.postTokens` in the transcript. `None` for any other line.
/// `post_tokens` counts only the conversation that survived (the summary plus
/// the few messages kept verbatim), not the system prompt and tools, so it is a
/// floor for what the next request reads, not that request's size.
pub(crate) fn compact_boundary_tokens(v: &serde_json::Value) -> Option<(u64, u64)> {
    if v.get("subtype").and_then(|s| s.as_str()) != Some("compact_boundary") {
        return None;
    }
    let meta = v.get("compact_metadata").or_else(|| v.get("compactMetadata"))?;
    let num = |snake: &str, camel: &str| meta.get(snake).or_else(|| meta.get(camel)).and_then(|n| n.as_u64());
    Some((num("pre_tokens", "preTokens").unwrap_or(0), num("post_tokens", "postTokens")?))
}

/// What one line of a live child's stdout says about its context.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum StreamContext {
    /// An assistant line of the main conversation: input + cache read + cache
    /// creation of the request that produced it.
    Usage(u64),
    /// The CLI compacted the conversation in place.
    Compacted { pre: u64, post: u64 },
}

/// Reads [`StreamContext`] off one raw stdout line. A subagent's assistant line
/// (`parent_tool_use_id` set) is skipped: its usage is the subagent's own
/// context, not this chat's. A zero row is skipped too (the CLI writes zeros on
/// a synthetic error line). Lines that cannot match are rejected by a substring
/// test before any JSON is parsed, since this runs on every line of every turn.
pub(crate) fn stream_line_context(line: &[u8]) -> Option<StreamContext> {
    let text = std::str::from_utf8(line).ok()?;
    let boundary = text.contains("compact_boundary");
    if !boundary && !(text.contains("\"assistant\"") && text.contains("input_tokens")) {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(text.trim()).ok()?;
    if boundary {
        if let Some((pre, post)) = compact_boundary_tokens(&v) {
            return Some(StreamContext::Compacted { pre, post });
        }
    }
    if v.get("type").and_then(|t| t.as_str()) != Some("assistant") {
        return None;
    }
    if v.get("parent_tool_use_id").is_some_and(|p| !p.is_null()) {
        return None;
    }
    let (occ, _) = usage_from_line(&v)?;
    (occ > 0).then_some(StreamContext::Usage(occ))
}

/// Read a transcript JSONL and compute its ContextStatus. Robust to non-JSON
/// and non-usage lines; returns None when the file is missing/unreadable or has
/// no usage lines at all. Never panics.
pub fn compute_context_status(transcript_path: &Path) -> Option<ContextStatus> {
    compute_context_status_visiting(transcript_path, |_| {})
}

/// [`compute_context_status`] that also hands every raw line to `visit`, so a
/// caller needing its own scan of the same transcript gets it from this one
/// streaming pass instead of opening the file again.
pub(crate) fn compute_context_status_visiting(
    transcript_path: &Path,
    visit: impl FnMut(&str),
) -> Option<ContextStatus> {
    // The same fold the per-turn cursor runs over appended lines, over every line of the file
    // read through `ChatLog`, so the two cannot disagree: a compaction boundary rewrote the
    // context and its own count stands until the next assistant line, and the model is the one
    // from the LAST usage line that names one (avoids the frontend's null-default-on-early-turns
    // bug, where the first assistant line may omit the model).
    tail::ContextCursor::read_whole(transcript_path, visit)?.status()
}

/// A per-turn reader that only looks at the bytes appended to a transcript since
/// its last call. The window heuristic above infers a 1M window from the MAXIMUM
/// occupancy over the whole file, so the cursor keeps that running maximum (and
/// the model) next to the byte offset; resuming from the offset alone would
/// forget a peak that lies behind it and flip the window back to 200K. It is
/// persisted for the same reason: a daemon restart must not lose the peak.
pub(crate) mod tail;

#[cfg(test)]
mod parity_tests;

/// Boot-time prune of `cursor_dir()`: forgets the cursors of chats whose
/// transcript is gone. A missing transcript tree is `Unknown`, never `Gone`, so
/// an unmounted or unreadable `~/.claude/projects` deletes nothing.
pub(crate) fn prune_gone_cursors(registry: &crate::sessions::registry::Registry) -> usize {
    let Some(dir) = tail::cursor_dir() else { return 0 };
    let tree_readable =
        crate::tokens::walker::claude_projects_dir().is_some_and(|p| std::fs::read_dir(p).is_ok());
    prune_gone_cursors_in(&dir, |id| {
        if !tree_readable {
            tail::Lookup::Unknown
        } else if resolve_transcript(registry, id).is_some() {
            tail::Lookup::Found
        } else {
            tail::Lookup::Gone
        }
    })
}

fn prune_gone_cursors_in(dir: &Path, lookup: impl Fn(&str) -> tail::Lookup) -> usize {
    tail::prune_gone(dir, &["skills", "context"], lookup)
}

/// Resolve the transcript path for a session and compute its ContextStatus.
///
/// Resolution order:
///   1. If the session is in the daemon registry, use its cwd with
///      `transcript_for_session(cwd, session_id)`.
///   2. Otherwise scan `~/.claude/projects/*/<session_id>.jsonl` directly (the
///      session id is a unique UUID, so the filename match is sufficient).
///
/// Returns None if nothing resolves. Never panics.
pub fn context_status_for_session(
    registry: &crate::sessions::registry::Registry,
    session_id: &str,
) -> Option<ContextStatus> {
    let path = resolve_transcript(registry, session_id)?;
    compute_context_status(&path).map(|s| s.with_hint(WindowHint::for_session(registry, session_id)))
}

/// Find the transcript file for `session_id`: registry cwd first, then a
/// filename scan of `~/.claude/projects/*/<session_id>.jsonl`.
pub(crate) fn resolve_transcript(
    registry: &crate::sessions::registry::Registry,
    session_id: &str,
) -> Option<PathBuf> {
    use crate::tokens::walker;

    // 0. A native driver's chat has a journal, not a CLI transcript.
    if let Some(journal) = crate::chat_core::journal::existing_journal(session_id) {
        return Some(journal);
    }

    // 1. Registry: an Instance for this session knows its cwd.
    if let Some(inst) = registry.get(session_id) {
        // Prefer an explicit transcript_path if the registry has one.
        if let Some(tp) = inst.transcript_path.as_ref() {
            if tp.exists() {
                return Some(tp.clone());
            }
        }
        if let Some(path) = walker::transcript_for_session(&inst.cwd, session_id) {
            return Some(path);
        }
    }

    // 2. Fallback: scan all project dirs for <session_id>.jsonl.
    commands::scan_projects_for_session(session_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// pc-2030: a finishing sub's review needs its transcript. A core (Google or Codex) chat's is
    /// its journal in the data folder, found first whatever its account folder holds; a row's own
    /// `transcript_path` outside `~/.claude/projects` is used before any scan of that folder.
    #[test]
    fn a_core_chats_journal_is_found_first_and_a_rows_own_transcript_path_next() {
        let data = crate::daemon::subchats::TempDataDir::new();
        let registry = crate::sessions::registry::Registry::new();
        let account = tempfile::tempdir().unwrap();
        let id = "ctx-resolve-core-sub";
        registry.upsert_interactive(id, account.path(), "proj", "2026-12-25T00:00:00Z");
        // An account folder whose `projects` is a real folder, not the junction the app makes.
        let row_transcript = account.path().join("projects").join("enc").join(format!("{id}.jsonl"));
        std::fs::create_dir_all(row_transcript.parent().unwrap()).unwrap();
        std::fs::write(&row_transcript, "").unwrap();
        assert!(registry.set_transcript_path(id, &row_transcript));
        assert_eq!(resolve_transcript(&registry, id), Some(row_transcript), "the row's own path");
        let journal = crate::chat_core::journal_fmt::journal_path(data.path(), id).unwrap();
        std::fs::create_dir_all(journal.parent().unwrap()).unwrap();
        std::fs::write(&journal, "").unwrap();
        let found = resolve_transcript(&registry, id).expect("resolved");
        assert_eq!(found.parent().and_then(Path::file_name), Some(std::ffi::OsStr::new("journal")), "the journal wins: {found:?}");
    }

    fn seed_cursor_files(dir: &Path, names: &[&str]) {
        for n in names {
            std::fs::write(dir.join(n), b"{}").unwrap();
        }
    }

    fn left_in(dir: &Path) -> Vec<String> {
        let mut v: Vec<String> =
            std::fs::read_dir(dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        v.sort();
        v
    }

    #[test]
    fn a_cursor_whose_transcript_is_gone_is_pruned_and_a_live_one_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        seed_cursor_files(
            dir.path(),
            &["dead-1.skills.json", "dead-1.context.json", "live-2.skills.json", "live-2.context.json"],
        );
        let n = prune_gone_cursors_in(dir.path(), |id| {
            if id == "live-2" { tail::Lookup::Found } else { tail::Lookup::Gone }
        });
        assert_eq!(n, 2);
        assert_eq!(left_in(dir.path()), vec!["live-2.context.json", "live-2.skills.json"]);
    }

    #[test]
    fn an_uncertain_lookup_deletes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        seed_cursor_files(dir.path(), &["a-1.skills.json", "a-1.context.json"]);
        assert_eq!(prune_gone_cursors_in(dir.path(), |_| tail::Lookup::Unknown), 0);
        assert_eq!(left_in(dir.path()), vec!["a-1.context.json", "a-1.skills.json"]);
    }

    #[test]
    fn the_prune_touches_only_files_the_cursor_store_wrote() {
        let dir = tempfile::tempdir().unwrap();
        // A sanitised key (`_` may stand for any other character), another
        // kind, an unrelated file, a half-written save and a folder all stay.
        seed_cursor_files(
            dir.path(),
            &["x_y.skills.json", "dead-1.other.json", "notes.txt", "dead-1.skills.json.tmp", "dead-1.json", "gone-1.skills.json"],
        );
        std::fs::create_dir(dir.path().join("dead-2.skills.json")).unwrap();
        let n = prune_gone_cursors_in(dir.path(), |_| tail::Lookup::Gone);
        assert_eq!(n, 1);
        assert_eq!(
            left_in(dir.path()),
            vec!["dead-1.json", "dead-1.other.json", "dead-1.skills.json.tmp", "dead-2.skills.json", "notes.txt", "x_y.skills.json"]
        );
    }

    #[test]
    fn a_missing_cursor_folder_is_a_no_op() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(prune_gone_cursors_in(&dir.path().join("nope"), |_| tail::Lookup::Gone), 0);
    }

    fn endpoint_acct(preset: crate::accounts::EndpointPreset) -> crate::accounts::Account {
        crate::accounts::Account { harness: None,
            id: "ep".into(),
            label: "Endpoint".into(),
            colour: "#fff".into(),
            icon: "plug".into(),
            config_dir: PathBuf::from("C:/home/.claude-ep"),
            chrome_profile_dir: PathBuf::from("C:/appdata/chrome-profiles/ep"),
            email: String::new(),
            org_uuid: String::new(),
            subscription_tier: String::new(),
            created_at: "2026-11-24T00:00:00Z".into(),
            fleet_eligible: false,
            kind: crate::accounts::AccountKind::Endpoint,
            endpoint: Some(crate::accounts::EndpointConfig { preset, ..Default::default() }),
        }
    }

    /// A real Kimi Code chat (transcript read 2026-11-24): the CLI records the
    /// alias it was given, `sonnet`, as the model, and the last turn held 199,493
    /// tokens. The name heuristic reads that as a full 200K Claude window.
    #[test]
    fn a_kimi_chat_whose_transcript_says_sonnet_is_not_a_full_200k_window() {
        let heuristic = score_context(&[198_204, 199_493], "sonnet").unwrap();
        assert_eq!((heuristic.window, heuristic.pct_used), (200_000, 100), "the bug: what the name heuristic says");
        let hint = WindowHint::for_account(&endpoint_acct(crate::accounts::EndpointPreset::KimiCode), "k3.1-pro");
        let s = heuristic.with_hint(hint);
        assert_eq!((s.window, s.pct_used, s.pct_left), (262_144, 76, 24));
        assert!(s.window_known);
        assert_eq!(s.confidence, "configured");
    }

    #[test]
    fn a_kimi_1m_model_has_no_verified_window_so_shows_no_percent() {
        let hint = WindowHint::for_account(&endpoint_acct(crate::accounts::EndpointPreset::KimiCode), "k3.1-pro[1m]");
        assert_eq!(hint, WindowHint::Unknown);
        let s = score_context(&[199_493], "sonnet").unwrap().with_hint(hint);
        assert!(!s.window_known);
    }

    #[test]
    fn an_endpoint_with_no_stated_window_shows_no_percent() {
        for preset in [
            crate::accounts::EndpointPreset::Deepseek,
            crate::accounts::EndpointPreset::Openrouter,
            crate::accounts::EndpointPreset::Custom,
        ] {
            let hint = WindowHint::for_account(&endpoint_acct(preset), "deepseek-v4-pro");
            assert_eq!(hint, WindowHint::Unknown);
            let s = score_context(&[199_493], "sonnet").unwrap().with_hint(hint);
            assert!(!s.window_known);
            assert_eq!((s.window, s.pct_used, s.occupancy), (0, 0, 199_493), "the token count survives, the percent does not");
        }
    }

    #[test]
    fn a_claude_account_keeps_the_name_heuristic() {
        let mut a = endpoint_acct(crate::accounts::EndpointPreset::KimiCode);
        a.kind = crate::accounts::AccountKind::Subscription;
        a.endpoint = None;
        assert_eq!(WindowHint::for_account(&a, "opus"), WindowHint::Heuristic);
        let s = score_context(&[250_000], "claude-opus-4-8").unwrap();
        assert_eq!(s.clone().with_hint(WindowHint::Heuristic), s);
        assert!(s.window_known);
    }

    /// Found live (round S1g): a Gemini chat's transcript holds agy's used tokens
    /// (109,538 after a few small turns, mostly agy's own prompt and Joe's rules),
    /// and the Claude name heuristic read that as 55% of 200K.
    #[test]
    fn a_google_chat_reads_agys_own_million_token_window() {
        let mut a = endpoint_acct(crate::accounts::EndpointPreset::KimiCode);
        a.kind = crate::accounts::AccountKind::Harness;
        a.endpoint = None;
        let hint = WindowHint::for_account(&a, "gemini-4-hydrogen");
        assert_eq!(hint, WindowHint::Fixed(1_048_576));
        let heuristic = score_context(&[109_538], "gemini-4-hydrogen").unwrap();
        assert_eq!((heuristic.window, heuristic.pct_used), (200_000, 55), "the bug: what the name heuristic says");
        let s = heuristic.with_hint(hint);
        assert_eq!((s.window, s.pct_used, s.pct_left, s.occupancy), (1_048_576, 10, 90, 109_538));
        assert!(s.window_known);
    }

    #[test]
    fn a_status_from_a_peer_without_the_field_reads_as_known() {
        let json = r#"{"model":"m","window":200000,"occupancy":1,"remaining":199999,"pct_used":0,"pct_left":100,"confidence":"heuristic"}"#;
        assert!(serde_json::from_str::<ContextStatus>(json).unwrap().window_known);
    }

    #[test]
    fn window_heuristic_claude_3_opus_is_200k() {
        let s = score_context(&[1_000], "claude-3-opus-20240229").unwrap();
        assert_eq!(s.window, 200_000);
        assert_eq!(s.confidence, "heuristic");
    }

    #[test]
    fn window_heuristic_opus_4_is_1m() {
        let s = score_context(&[1_000], "claude-opus-4-8").unwrap();
        assert_eq!(s.window, 1_000_000);
        assert_eq!(s.confidence, "heuristic");
    }

    #[test]
    fn window_heuristic_unknown_non_opus_is_200k() {
        let s = score_context(&[1_000], "claude-sonnet-4-5").unwrap();
        assert_eq!(s.window, 200_000);
        let s2 = score_context(&[1_000], "some-mystery-model").unwrap();
        assert_eq!(s2.window, 200_000);
    }

    #[test]
    fn window_heuristic_fable_5_is_1m() {
        let s = score_context(&[1_000], "claude-fable-5").unwrap();
        assert_eq!(s.window, 1_000_000);
        assert_eq!(s.confidence, "heuristic");
    }

    #[test]
    fn window_heuristic_sonnet_5_and_sonnet_4_6_are_1m() {
        let s = score_context(&[1_000], "claude-sonnet-5").unwrap();
        assert_eq!(s.window, 1_000_000);
        let s2 = score_context(&[1_000], "claude-sonnet-4-6").unwrap();
        assert_eq!(s2.window, 1_000_000);
    }

    #[test]
    fn window_heuristic_older_sonnet_stays_200k() {
        // Sonnet 4.0/4.5's default (non-beta) window isn't confirmed 1M, so
        // only sonnet-5 and sonnet-4-6 are allowlisted.
        let s = score_context(&[1_000], "claude-sonnet-4-0").unwrap();
        assert_eq!(s.window, 200_000);
        let s2 = score_context(&[1_000], "claude-sonnet-4-5").unwrap();
        assert_eq!(s2.window, 200_000);
    }

    #[test]
    fn sticky_correction_forces_1m_even_for_unknown_model() {
        // Unknown model would heuristic to 200K, but a turn over 200K proves
        // the real window is at least 1M, and confidence becomes "proven".
        let s = score_context(&[50_000, 250_000, 120_000], "totally-unknown").unwrap();
        assert_eq!(s.window, 1_000_000);
        assert_eq!(s.confidence, "proven");
    }

    #[test]
    fn sticky_correction_does_not_lower_an_already_1m_window() {
        let s = score_context(&[250_000], "claude-opus-4-8").unwrap();
        assert_eq!(s.window, 1_000_000);
        assert_eq!(s.confidence, "proven");
    }

    #[test]
    fn occupancy_is_latest_line_not_cumulative() {
        // Three usage lines: current = last (300K), max = 300K for sticky.
        let s = score_context(&[100_000, 200_000, 300_000], "unknown").unwrap();
        assert_eq!(s.occupancy, 300_000, "current occupancy is the LAST line");
        // max occupancy (300K > 200K) forces the 1M window via sticky.
        assert_eq!(s.window, 1_000_000);
        assert_eq!(s.confidence, "proven");
    }

    #[test]
    fn max_drives_sticky_even_when_last_line_is_small() {
        // Last line is small (under 200K) but an earlier turn peaked over 200K.
        let s = score_context(&[250_000, 30_000], "unknown").unwrap();
        assert_eq!(s.occupancy, 30_000, "current = last line");
        assert_eq!(s.window, 1_000_000, "max turn over 200K still forces 1M");
        assert_eq!(s.confidence, "proven");
    }

    #[test]
    fn remaining_and_pct_math() {
        // occupancy 250K, window 1M -> pct_used 25, remaining 750K.
        let s = score_context(&[250_000], "claude-opus-4-8").unwrap();
        assert_eq!(s.window, 1_000_000);
        assert_eq!(s.occupancy, 250_000);
        assert_eq!(s.remaining, 750_000);
        assert_eq!(s.pct_used, 25);
        assert_eq!(s.pct_left, 75);
    }

    #[test]
    fn pct_used_clamps_and_remaining_saturates_when_over_window() {
        // Occupancy beyond the window: pct_used clamps to 100, remaining to 0.
        // Use a 1M window (claude-opus-4-8) with occupancy past it, since any
        // occupancy over 200K forces window to 1M via the sticky rule, so a
        // 200K window can never legitimately be exceeded.
        let s = score_context(&[1_200_000], "claude-opus-4-8").unwrap();
        assert_eq!(s.window, 1_000_000);
        assert_eq!(s.pct_used, 100);
        assert_eq!(s.pct_left, 0);
        assert_eq!(s.remaining, 0);
    }

    #[test]
    fn empty_occupancies_returns_none() {
        assert!(score_context(&[], "claude-opus-4-8").is_none());
    }

    #[test]
    fn compute_context_status_reads_jsonl_fixture() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("sess.jsonl");
        let mut f = std::fs::File::create(&path).unwrap();
        // user line (no usage) + 2 assistant usage lines + a junk line.
        writeln!(f, r#"{{"type":"user","message":{{"content":"hi"}}}}"#).unwrap();
        writeln!(
            f,
            r#"{{"type":"assistant","message":{{"model":"claude-opus-4-8","usage":{{"input_tokens":10000,"cache_read_input_tokens":40000,"cache_creation_input_tokens":50000}}}}}}"#
        )
        .unwrap();
        writeln!(f, "not json").unwrap();
        // Last usage line: occupancy = 200000 + 40000 + 10000 = 250000.
        writeln!(
            f,
            r#"{{"type":"assistant","message":{{"model":"claude-opus-4-8","usage":{{"input_tokens":200000,"cache_read_input_tokens":40000,"cache_creation_input_tokens":10000}}}}}}"#
        )
        .unwrap();
        drop(f);

        let s = compute_context_status(&path).unwrap();
        assert_eq!(s.model, "claude-opus-4-8");
        assert_eq!(s.occupancy, 250_000, "current = last usage line");
        assert_eq!(s.window, 1_000_000);
        assert_eq!(s.remaining, 750_000);
        assert_eq!(s.pct_used, 25);
        assert_eq!(s.confidence, "proven");
    }

    #[test]
    fn compute_context_status_missing_file_returns_none() {
        assert!(compute_context_status(Path::new("definitely-not-real.jsonl")).is_none());
    }

    #[test]
    fn compute_context_status_no_usage_lines_returns_none() {
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nousage.jsonl");
        let mut f = std::fs::File::create(&path).unwrap();
        writeln!(f, r#"{{"type":"user","message":{{"content":"hi"}}}}"#).unwrap();
        writeln!(f, r#"{{"type":"summary","summary":"x"}}"#).unwrap();
        drop(f);
        assert!(compute_context_status(&path).is_none());
    }

    #[test]
    fn model_resolved_from_last_usage_line_with_a_model() {
        // First usage line has no model (the early-turn bug case); the second
        // does. We must pick up the later model, not default to empty/null.
        use std::io::Write;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("model.jsonl");
        let mut f = std::fs::File::create(&path).unwrap();
        writeln!(
            f,
            r#"{{"type":"assistant","message":{{"usage":{{"input_tokens":5000}}}}}}"#
        )
        .unwrap();
        writeln!(
            f,
            r#"{{"type":"assistant","message":{{"model":"claude-opus-4-8","usage":{{"input_tokens":6000}}}}}}"#
        )
        .unwrap();
        drop(f);
        let s = compute_context_status(&path).unwrap();
        assert_eq!(s.model, "claude-opus-4-8");
        assert_eq!(s.window, 1_000_000);
    }

    /// A chat mirrored from a paired machine gets its status as the host
    /// daemon's `context_status` JSON answer, so that answer must read back
    /// into the same struct, null included.
    #[test]
    fn a_daemon_context_status_answer_reads_back_unchanged() {
        let s = ContextStatus {
            model: "claude-opus-4-8".into(),
            window: 1_000_000,
            occupancy: 250_000,
            remaining: 750_000,
            pct_used: 25,
            pct_left: 75,
            confidence: "heuristic".into(),
            window_known: true,
        };
        let wire = serde_json::to_value(Some(&s)).unwrap();
        assert_eq!(serde_json::from_value::<Option<ContextStatus>>(wire).unwrap(), Some(s));
        assert_eq!(serde_json::from_value::<Option<ContextStatus>>(serde_json::Value::Null).unwrap(), None);
    }

    // ---- incremental cursor ----

    use super::tail::{ContextCursor, CursorStore};

    fn usage_line(model: Option<&str>, input: u64) -> String {
        let m = model.map(|m| format!(r#""model":"{m}","#)).unwrap_or_default();
        format!(r#"{{"type":"assistant","message":{{{m}"usage":{{"input_tokens":{input},"cache_read_input_tokens":0}}}}}}"#)
    }

    fn append(path: &Path, line: &str) {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().create(true).append(true).open(path).unwrap();
        writeln!(f, "{line}").unwrap();
    }

    #[test]
    fn the_cursor_matches_a_full_read_after_every_append() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let lines = [
            r#"{"type":"user","message":{"content":"hi"}}"#.to_string(),
            usage_line(None, 5_000),
            "garbage".to_string(),
            usage_line(Some("claude-sonnet-4-5"), 250_000),
            r#"{"type":"user","message":{"content":"more"}}"#.to_string(),
            usage_line(Some("claude-sonnet-4-5"), 30_000),
            usage_line(None, 31_000),
        ];
        let mut cursor = ContextCursor::default();
        assert!(!cursor.advance(&path, |_| false), "no file yet");
        assert_eq!(cursor.status(), compute_context_status(&path));
        for l in &lines {
            append(&path, l);
            assert!(cursor.advance(&path, |_| false));
            assert_eq!(cursor.status(), compute_context_status(&path), "after {l}");
        }
        let s = cursor.status().unwrap();
        assert_eq!((s.occupancy, s.window, s.confidence.as_str()), (31_000, 1_000_000, "proven"));
    }

    #[test]
    fn a_peak_behind_the_offset_still_proves_the_1m_window_after_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let saved = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let store = CursorStore::<ContextCursor>::new("context-test");
        let status = || {
            store.with(Some(saved.path()), "sess", |c| {
                c.advance(&path, |_| false);
                c.status()
            })
        };
        append(&path, &usage_line(Some("totally-unknown"), 250_000));
        assert_eq!(status().unwrap().window, 1_000_000);
        store.forget_memory(); // the daemon restarts; only the saved file remains
        append(&path, &usage_line(Some("totally-unknown"), 30_000));
        let after = status().unwrap();
        assert_eq!(after.window, 1_000_000, "a cursor that kept only the offset would fall back to 200K");
        assert_eq!(Some(after), compute_context_status(&path));
    }

    #[test]
    fn a_restart_with_nothing_saved_reads_the_whole_file_and_still_gets_the_window_right() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        append(&path, &usage_line(Some("totally-unknown"), 250_000));
        append(&path, &usage_line(Some("totally-unknown"), 30_000));
        let store = CursorStore::<ContextCursor>::new("context-test-unsaved");
        let status = store.with(None, "sess", |c| {
            c.advance(&path, |_| false);
            c.status()
        });
        assert_eq!(status, compute_context_status(&path));
        assert_eq!(status.unwrap().window, 1_000_000);
    }

    #[test]
    fn a_shrunk_or_replaced_file_is_read_from_the_start_and_bumps_the_epoch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let mut c = ContextCursor::default();
        append(&path, &usage_line(Some("claude-opus-4-8"), 250_000));
        append(&path, &usage_line(Some("claude-opus-4-8"), 260_000));
        c.advance(&path, |_| false);
        assert_eq!(c.epoch(), 0);

        std::fs::write(&path, usage_line(Some("claude-3-opus-1"), 1_000) + "\n").unwrap();
        c.advance(&path, |_| false);
        assert_eq!(c.status(), compute_context_status(&path), "the old peak is gone with the old file");
        assert_eq!(c.status().unwrap().window, 200_000);
        assert_eq!(c.epoch(), 1);

        // Longer than the old offset, so only the head fingerprint can tell.
        let long: Vec<String> = (0..30).map(|i| usage_line(Some("claude-sonnet-4-5"), 100 + i)).collect();
        std::fs::write(&path, long.join("\n") + "\n").unwrap();
        c.advance(&path, |_| false);
        assert_eq!(c.status(), compute_context_status(&path));
        assert_eq!(c.epoch(), 2);
    }

    #[test]
    fn occupancy_collapsing_between_usage_rows_bumps_the_epoch_without_any_marker() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let mut c = ContextCursor::default();
        for tokens in [30_000, 90_000, 400_000] {
            append(&path, &usage_line(Some("claude-opus-4-8"), tokens));
        }
        c.advance(&path, |_| false);
        assert_eq!(c.epoch(), 0, "growth is not a rewrite");
        append(&path, &usage_line(Some("claude-opus-4-8"), 41_000));
        c.advance(&path, |_| false);
        assert_eq!(c.epoch(), 1, "400K down to 41K is a compaction");
        append(&path, &usage_line(Some("claude-opus-4-8"), 25_000));
        c.advance(&path, |_| false);
        assert_eq!(c.epoch(), 1, "a small fall from 41K is within normal variation");
        append(&path, &usage_line(Some("claude-opus-4-8"), 500_000));
        append(&path, &usage_line(Some("claude-opus-4-8"), 0));
        c.advance(&path, |_| false);
        assert_eq!(c.epoch(), 1, "a zero-usage row is not a collapse");
        append(&path, &usage_line(Some("claude-opus-4-8"), 41_000));
        c.advance(&path, |_| false);
        assert_eq!(c.epoch(), 2, "a collapse after a zero row is still seen against the last real row");
        assert_eq!(c.status(), compute_context_status(&path));
    }

    /// The boundary line as the CLI writes it into the transcript (spike S1,
    /// docs/research/compact-spike.md section 3, line 142).
    fn transcript_boundary(pre: u64, post: u64) -> String {
        format!(
            r#"{{"type":"system","subtype":"compact_boundary","parentUuid":null,"isMeta":false,"content":"Conversation compacted","compactMetadata":{{"trigger":"manual","preTokens":{pre},"postTokens":{post},"durationMs":21335}}}}"#
        )
    }

    /// Spike S1 measured `context_status` still saying 85,832 straight after a
    /// compaction to 9,860, until the next assistant line. A check that runs
    /// right after a compaction (the compaction manager, the context cap) must
    /// see the boundary's count instead.
    #[test]
    fn a_compaction_boundary_is_the_occupancy_until_the_next_assistant_line() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        append(&path, &usage_line(Some("claude-sonnet-4-5"), 85_832));
        append(&path, &transcript_boundary(85_837, 9_860));
        let full = compute_context_status(&path).unwrap();
        assert_eq!(full.occupancy, 9_860, "the stale pre-compaction row must not stand");
        let mut c = ContextCursor::default();
        c.advance(&path, |_| false);
        assert_eq!(c.status(), Some(full), "the per-turn cursor agrees with the full read");

        append(&path, &usage_line(Some("claude-sonnet-4-5"), 45_093));
        c.advance(&path, |_| false);
        assert_eq!(c.status().unwrap().occupancy, 45_093, "the next real row takes over");
        assert_eq!(c.status(), compute_context_status(&path));
        assert_eq!(c.epoch(), 1, "the boundary counts once, and the next row is not a second collapse");
    }

    /// The prompt right after a manual `/compact` is the one whose riders must be
    /// sent again, and the CLI has written no usage row since the compaction by
    /// then: the boundary line alone has to move the epoch, not the first row
    /// after it (which would be one prompt late).
    #[test]
    fn a_manual_compaction_moves_the_epoch_on_its_boundary_line_before_any_row_follows() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        append(&path, &usage_line(Some("claude-sonnet-4-5"), 85_832));
        let mut c = ContextCursor::default();
        c.advance(&path, |_| false);
        let before = c.epoch();

        append(&path, &transcript_boundary(85_837, 9_860));
        c.advance(&path, |_| false);

        assert_ne!(c.epoch(), before, "the epoch must already differ at the next prompt's hook");
    }

    /// A chat that talks about compaction writes the word into its own lines;
    /// such a line is still an ordinary usage row.
    #[test]
    fn a_usage_line_that_mentions_compact_boundary_still_counts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        append(&path, &usage_line(Some("claude-sonnet-4-5"), 50_000));
        let talking = r#"{"type":"assistant","message":{"model":"claude-sonnet-4-5","content":[{"type":"text","text":"the compact_boundary line"}],"usage":{"input_tokens":61000}}}"#;
        append(&path, talking);
        assert_eq!(compute_context_status(&path).unwrap().occupancy, 61_000);
        let mut c = ContextCursor::default();
        c.advance(&path, |_| false);
        assert_eq!(c.status().unwrap().occupancy, 61_000);
    }

    #[test]
    fn stream_lines_give_the_main_chats_usage_and_the_boundary_and_nothing_else() {
        let main = br#"{"type":"assistant","message":{"model":"m","usage":{"input_tokens":10,"cache_read_input_tokens":40000,"cache_creation_input_tokens":5000}},"parent_tool_use_id":null}"#;
        assert_eq!(stream_line_context(main), Some(StreamContext::Usage(45_010)));
        let subagent = br#"{"type":"assistant","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":90000}},"parent_tool_use_id":"toolu_1"}"#;
        assert_eq!(stream_line_context(subagent), None, "a subagent's context is not this chat's");
        let zero = br#"{"type":"assistant","message":{"usage":{"input_tokens":0}},"parent_tool_use_id":null}"#;
        assert_eq!(stream_line_context(zero), None);
        let result = br#"{"type":"result","subtype":"success","usage":{"input_tokens":0,"output_tokens":0}}"#;
        assert_eq!(stream_line_context(result), None, "a result line's usage is the turn's sum, not the context");
        let boundary = br#"{"type":"system","subtype":"compact_boundary","compact_metadata":{"trigger":"manual","pre_tokens":85837,"post_tokens":9860}}"#;
        assert_eq!(stream_line_context(boundary), Some(StreamContext::Compacted { pre: 85_837, post: 9_860 }));
        assert_eq!(stream_line_context(br#"{"type":"system","subtype":"status","status":"compacting"}"#), None);
    }

    #[test]
    fn the_flag_stays_set_once_a_line_matched_even_when_later_reads_see_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.jsonl");
        let mut c = ContextCursor::default();
        append(&path, "needle");
        c.advance(&path, |l| l.contains("needle"));
        append(&path, "hay");
        c.advance(&path, |l| l.contains("needle"));
        assert!(c.flagged());
    }
}
