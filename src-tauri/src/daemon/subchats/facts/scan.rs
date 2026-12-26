//! The transcript side of the facts: one pass over a sub's transcript
//! ([`scan_transcript`]), the judging of its test runs and the reviewer check.
//!
//! The pass reads a transcript through `ChatLog` and folds its CCP events: a `ToolCall` is a use, a
//! `ToolCallUpdate` its result, a `_conductor/review_run` a reviewer call. Only the subagent
//! hand-backs are read from `LogLine::raw`, since CCP has no event for them.

use super::judge::{judge_test, outcome_line};
use super::{git, ReviewerFact, TestFact};
use crate::chat_core::event::{CcpEvent, ToolCallUpdate, ToolStatus};
use crate::chat_core::ext::ReviewRun;
use crate::chat_core::log::{ChatLog, LogLine, Partial};
use crate::types::chat::ContentBlock;
use crate::util::text::flat_clip;
use serde_json::Value;
use std::path::Path;

const MAX_REVIEW_TEXT: usize = 240;

/// Whether a shell command runs a test suite. Matches the START of each
/// `&&`/`;`/`|`/newline separated segment, so `git commit -m "fix vitest"` is
/// not a test run but `cd app && cargo test --lib` is.
pub fn looks_like_test(command: &str) -> bool {
    const RUNNERS: [&str; 24] = [
        "cargo test", "cargo nextest", "pnpm test", "pnpm run test", "pnpm vitest", "pnpm exec vitest",
        "pnpm exec playwright", "pnpm playwright", "npm test", "npm run test", "yarn test", "npx vitest",
        "npx playwright", "vitest", "jest", "pytest", "python -m pytest", "go test", "dotnet test",
        "flutter test", "dart test", "mocha", "wdio", "playwright test",
    ];
    segments(command).any(|seg| {
        let seg = command_words(seg).join(" ").to_ascii_lowercase();
        RUNNERS.iter().any(|r| seg.starts_with(r))
    })
}

/// The `&&`/`;`/`|`/newline separated parts of a shell command line, trimmed, none empty.
fn segments(command: &str) -> impl Iterator<Item = &str> {
    command.split(['\n', ';', '|', '&']).map(str::trim).filter(|seg| !seg.is_empty())
}

/// A segment's words after any leading `VAR=value` words and PowerShell
/// `$env:X=...` set-ups, which are not the command.
fn command_words(seg: &str) -> Vec<&str> {
    seg.split_whitespace().skip_while(|w| w.contains('=') && !w.starts_with('-')).collect()
}

/// Whether a shell command runs `git push` (not a dry run). Matches the START of
/// each `&&`/`;`/`|`/newline separated segment, like [`looks_like_test`].
pub(super) fn looks_like_push(command: &str) -> bool {
    segments(command).any(|seg| {
        let words = command_words(seg);
        // `git -C <dir> push` names the directory before the subcommand.
        let sub = match words.as_slice() {
            ["git", "-C", _, sub, ..] | ["git", sub, ..] => *sub,
            _ => return false,
        };
        sub == "push" && !words.iter().any(|w| *w == "--dry-run" || *w == "-n")
    })
}

/// One pass over a transcript: where the last edit sits, every test-looking
/// shell call with its outcome, and every tool result by id.
pub(super) struct Scan {
    last_edit: Option<usize>,
    /// Every edit that landed, in transcript order: the input of the "is this
    /// edit worth a new review" rule ([`Scan::material_edit_since`]).
    landed: Vec<LandedEdit>,
    /// (line index, command, tool_use id)
    tests: Vec<(usize, String, String)>,
    /// tool_use id -> (line index, is_error, text)
    results: std::collections::HashMap<String, (usize, bool, String)>,
    /// tool_use id -> line index
    uses: std::collections::HashMap<String, usize>,
    /// tool_use id -> the tool's name, so a reviewer id can be checked to name a
    /// subagent call and not, say, a Read.
    use_names: std::collections::HashMap<String, String>,
    /// The sub ran at least one shell command.
    pub(super) shell_used: bool,
    /// tool_use ids of shell calls that run `git push`; whether one succeeded is
    /// read from `results`.
    pushes: Vec<String>,
    /// Every `Agent`/`Task` call and every `_conductor/review_run` as (position, id), in order.
    agent_uses: Vec<(usize, String)>,
    /// Run id -> (state, summary) of its latest `_conductor/review_run` event.
    runs: std::collections::HashMap<String, (String, Option<String>)>,
    /// Subagent id -> (line index, report): the hand-back a subagent's report
    /// arrives in when its tool_result is only a launch or delivery stub.
    handbacks: std::collections::HashMap<String, (usize, String)>,
    /// Calls that put something in front of Joe, in transcript order: the input
    /// of [`unasked_page`].
    told: Vec<Told>,
}

/// A call that showed Joe a page, asked him a card or answered him.
struct Told {
    /// (line index, block index), so two calls of one message keep their order.
    at: (usize, usize),
    id: String,
    time: Option<chrono::DateTime<chrono::Utc>>,
    what: ToldWhat,
}

enum ToldWhat {
    /// `show_preview`, or a sub's region or layout of the shared mockup.
    Page(String),
    Card,
    /// A `send_message` of kind answer or rating.
    Answer,
}

impl ToldWhat {
    fn of(tool: &str, input: &Value) -> Option<Self> {
        let page = || Some(ToldWhat::Page(flat_clip(input["slug"].as_str().unwrap_or("untitled"), 80)));
        match tool.strip_prefix("mcp__cc_conductor__")? {
            "show_preview" => page(),
            "shared_mockup" if matches!(input["action"].as_str(), Some("part" | "layout")) => page(),
            "ask_user_question" => Some(ToldWhat::Card),
            "send_message" if matches!(input["kind"].as_str(), Some("answer" | "rating")) => Some(ToldWhat::Answer),
            _ => None,
        }
    }
}

/// The newest page a sub showed that no question card of its own came after.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UnaskedPage {
    pub slug: String,
    /// The sub also sent an answer or rating card in the same stretch.
    pub answered: bool,
}

/// Reads the calls made after `since` (the sub's last committed finish; all of
/// them without one). A refused or failed call showed and asked nothing; a card
/// counts only once its call returned. Whether the card is still open is the
/// caller's check (`lifecycle::has_open_prompt`). `None` also for an unreadable
/// transcript, so a finish can never be trapped by one.
pub fn unasked_page(transcript: &Path, since: Option<chrono::DateTime<chrono::Utc>>) -> Option<UnaskedPage> {
    let scan = scan_transcript(transcript)?;
    let this_round = |t: &&Told| !matches!((since, t.time), (Some(since), Some(time)) if time <= since);
    let worked = |t: &&Told| !scan.results.get(&t.id).is_some_and(|(_, failed, _)| *failed);
    let calls: Vec<&Told> = scan.told.iter().filter(this_round).filter(worked).collect();
    let (shown_at, slug) = calls.iter().rev().find_map(|t| match &t.what {
        ToldWhat::Page(slug) => Some((t.at, slug.clone())),
        _ => None,
    })?;
    let asked = calls.iter().any(|t| matches!(t.what, ToldWhat::Card) && t.at > shown_at && scan.results.contains_key(&t.id));
    (!asked).then(|| UnaskedPage { slug, answered: calls.iter().any(|t| matches!(t.what, ToldWhat::Answer)) })
}

/// A foreground subagent whose report went to the caller as a message: the
/// tool_result is this note and the report itself is a later transcript entry.
const DELIVERED_STUB: &str = "delivered to you as a message from \"";
/// A subagent run in the background: the tool_result is the launch note and the
/// report arrives later, if at all.
const LAUNCHED_STUB: &str = "Async agent launched successfully";

/// The subagent id inside a [`DELIVERED_STUB`] result.
fn delivered_agent(text: &str) -> Option<String> {
    let at = text.find(DELIVERED_STUB)? + DELIVERED_STUB.len();
    let id: String = text[at..].chars().take_while(|c| *c != '"').collect();
    (!id.is_empty()).then_some(id)
}

/// The subagent id inside a [`LAUNCHED_STUB`] result.
fn launched_agent(text: &str) -> Option<String> {
    if !text.trim_start().starts_with(LAUNCHED_STUB) {
        return None;
    }
    let at = text.find("agentId:")? + "agentId:".len();
    let id: String = text[at..].trim_start().chars().take_while(|c| !c.is_whitespace()).collect();
    (!id.is_empty()).then_some(id)
}

/// Every `<agent-message from="ID">` block in `v`'s strings, as (id, report).
/// The harness frames a subagent's hand-back this way wherever it lands (a
/// queue entry, a queued-command attachment, a user line).
fn handback_reports(v: &Value, out: &mut Vec<(String, String)>, depth: u8) {
    const OPEN: &str = "<agent-message from=\"";
    match v {
        Value::String(s) if s.contains(OPEN) => {
            let mut rest = s.as_str();
            while let Some(at) = rest.find(OPEN) {
                rest = &rest[at + OPEN.len()..];
                let Some(end) = rest.find('"') else { break };
                let id = rest[..end].to_string();
                let body_start = rest.find('>').map_or(0, |g| g + 1);
                let body = &rest[body_start..rest.find("</agent-message>").unwrap_or(rest.len()).max(body_start)];
                // The frame's own preamble ends at this line; the report follows it.
                let report = body.split_once("The report follows:").map_or(body, |(_, r)| r);
                let report = report
                    .lines()
                    .map(|l| l.strip_prefix("  ").unwrap_or(l))
                    .collect::<Vec<_>>()
                    .join("\n");
                let report = report.trim();
                if !id.is_empty() && !report.is_empty() {
                    out.push((id, report.to_string()));
                }
            }
        }
        Value::Array(items) if depth < 6 => items.iter().for_each(|i| handback_reports(i, out, depth + 1)),
        Value::Object(map) if depth < 6 => map.values().for_each(|i| handback_reports(i, out, depth + 1)),
        _ => {}
    }
}

/// What became of a reviewer subagent call.
enum AgentOutcome {
    /// It returned. `None` text: the result said the report was delivered as a
    /// message and that message is not in the transcript, so the words are unknown.
    Returned(Option<String>),
    /// No result yet, or a background launch whose report never arrived.
    Pending,
    /// The call was refused (a dispatch hook) or errored, or returned nothing.
    Failed,
}

/// One pass over a sub's transcript through [`ChatLog`]. `None` when it cannot be opened or read.
/// A line that is not UTF-8 is skipped, as every other history reader skips it.
pub(super) fn scan_transcript(path: &Path) -> Option<Scan> {
    let lines = ChatLog::at(path).lines_from(0, Partial::Take).ok()?;
    let mut read = Vec::new();
    for line in lines {
        read.push(line.ok()?);
    }
    Some(scan_lines(read))
}

/// The files a driver journal's edit calls named (a Google or Codex sub's `Write`/`Edit` is a CCP
/// `tool_call` there, never a Claude `tool_use` block), in transcript order and as the calls named
/// them. A call whose result failed or was a hook refusal is left out, one with no result yet is
/// kept, the same rule `git::edited_files` applies to a Claude transcript. `None` when unreadable.
pub(in crate::daemon::subchats) fn journal_edited_paths(journal: &Path) -> Option<Vec<String>> {
    let scan = scan_transcript(journal)?;
    Some(scan.landed.into_iter().map(|e| e.file).filter(|f| !f.is_empty()).collect())
}

/// [`scan_transcript`] over lines already read: a transcript's, or a driver journal's (CCP events
/// no Claude line decodes to, such as `_conductor/review_run`, ride in the same `LogLine`).
pub(super) fn scan_lines(lines: impl IntoIterator<Item = LogLine>) -> Scan {
    let mut scan = Scan {
        last_edit: None,
        landed: Vec::new(),
        tests: Vec::new(),
        results: std::collections::HashMap::new(),
        uses: std::collections::HashMap::new(),
        use_names: std::collections::HashMap::new(),
        shell_used: false,
        pushes: Vec::new(),
        agent_uses: Vec::new(),
        runs: std::collections::HashMap::new(),
        handbacks: std::collections::HashMap::new(),
        told: Vec::new(),
    };
    // (position, tool_use id) of every edit call. Whether it counts depends on
    // its result, which comes later, so the last real edit is settled after the pass.
    let mut edits: Vec<(Option<String>, LandedEdit)> = Vec::new();
    for line in lines {
        // A line's start offset is its position: it orders lines exactly as the line number did.
        let idx = line.offset as usize;
        scan.note_handbacks(idx, &line.raw);
        for (block, event) in line.events.iter().enumerate() {
            match event {
                CcpEvent::ToolCall(call) => {
                    let name = call.meta.conductor.tool_name.as_str();
                    let id = call.tool_call_id.as_str();
                    if let Some(what) = ToldWhat::of(name, &call.raw_input) {
                        // 0 is the decoder's "the line carried no timestamp".
                        let time = (call.timestamp != 0).then(|| chrono::DateTime::from_timestamp_millis(call.timestamp)).flatten();
                        scan.told.push(Told { at: (idx, block), id: id.to_string(), time, what });
                    }
                    scan.uses.insert(id.to_string(), idx);
                    scan.use_names.insert(id.to_string(), name.to_string());
                    if SUBAGENT_TOOLS.contains(&name) {
                        scan.agent_uses.push((idx, id.to_string()));
                    }
                    if git::EDIT_TOOLS.contains(&name) {
                        edits.push((Some(id.to_string()), LandedEdit::of(idx, name, &call.raw_input)));
                    }
                    if matches!(name, "Bash" | "PowerShell") {
                        scan.shell_used = true;
                        if let Some(cmd) = call.raw_input["command"].as_str() {
                            if looks_like_test(cmd) {
                                scan.tests.push((idx, cmd.to_string(), id.to_string()));
                            }
                            if looks_like_push(cmd) {
                                scan.pushes.push(id.to_string());
                            }
                        }
                    }
                }
                CcpEvent::ToolCallUpdate(update) => {
                    let text = update_text(update);
                    // A hook refusal counts as an error even when the flag is absent.
                    let is_error = update.status == ToolStatus::Failed || git::is_hook_refusal(&text);
                    scan.results.insert(update.tool_call_id.clone(), (idx, is_error, text));
                }
                CcpEvent::ReviewRun(run) => scan.note_review_run(idx, run),
                _ => {}
            }
        }
    }
    // A refused or failed edit changed nothing (a read-only sub's guard says no),
    // so only edits that were not turned down move the "last edit" line.
    let landed: Vec<LandedEdit> = edits
        .into_iter()
        .filter(|(id, _)| !id.as_deref().and_then(|id| scan.results.get(id)).is_some_and(|(_, failed, _)| *failed))
        .map(|(_, e)| e)
        .collect();
    scan.last_edit = landed.iter().map(|e| e.at).max();
    scan.landed = landed;
    scan
}

/// A tool result's text: its text blocks joined by a newline. A result that carried an image has
/// only the image in CCP (`tool_result_output` keeps one block), so its text reads as empty.
fn update_text(update: &ToolCallUpdate) -> String {
    update
        .content
        .iter()
        .filter_map(|b| match b {
            ContentBlock::Text { text } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n")
}

impl Scan {
    /// The subagent hand-backs a raw line carries. They live in fields CCP has no event for (a
    /// `queue-operation` entry, a `queued_command` attachment, a user line's `toolUseResult`), so
    /// the one place this scan reads `LogLine::raw`.
    fn note_handbacks(&mut self, idx: usize, raw: &str) {
        let has_handback = raw.contains("agent-message from=");
        if !has_handback && !raw.contains("handbackReport") {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(raw) else { return };
        // A request log line replays earlier entries with a later position, which
        // would move an edit or a call past the work that came after it.
        if matches!(v["type"].as_str(), Some("api-request-blob" | "api-request")) {
            return;
        }
        if has_handback {
            let mut found = Vec::new();
            handback_reports(&v, &mut found, 0);
            for (agent, report) in found {
                self.handbacks.entry(agent).or_insert((idx, report));
            }
        }
        // The same report rides on the tool_result line itself in some builds.
        if let (Some(agent), Some(report)) = (v["toolUseResult"]["agentId"].as_str(), v["toolUseResult"]["handbackReport"]["text"].as_str()) {
            if !report.trim().is_empty() {
                self.handbacks.entry(agent.to_string()).or_insert((idx, report.trim().to_string()));
            }
        }
    }

    /// A `_conductor/review_run` is a reviewer call like an `Agent` tool_use. It is identified by
    /// `reviewer` (the run's id, which the sub may name as its reviewer), else by where it sits,
    /// starts at its first event, and its outcome is the latest state seen for that id.
    fn note_review_run(&mut self, idx: usize, run: &ReviewRun) {
        let mut id = run.reviewer.clone().filter(|r| !r.is_empty()).unwrap_or_else(|| format!("review_run@{idx}"));
        // A run id that equals a tool call's id must not overwrite that call's real result.
        if self.use_names.get(&id).is_some_and(|n| n != REVIEW_RUN_TOOL) {
            id = format!("review_run:{id}");
        }
        if !self.uses.contains_key(&id) {
            self.uses.insert(id.clone(), idx);
            self.use_names.insert(id.clone(), REVIEW_RUN_TOOL.to_string());
            self.agent_uses.push((idx, id.clone()));
        }
        self.runs.insert(id, (run.state.clone(), run.summary.clone()));
    }
}

/// The reviewer chip for `reviewer_tool_use_id` read straight from a transcript.
/// The one check for "did a fresh reviewer run on the final code": `compute`
/// uses it for the chip and `finish_subchat` uses it to refuse a finish. `unknown`
/// when the transcript cannot be read.
pub fn reviewer_fact_from_transcript(transcript: &Path, reviewer_tool_use_id: Option<&str>) -> ReviewerFact {
    match scan_transcript(transcript) {
        Some(scan) => scan.reviewer_fact(reviewer_tool_use_id),
        None => ReviewerFact::unknown(),
    }
}

impl Scan {
    /// A `git push` call that came back without an error.
    pub(super) fn ran_push(&self) -> bool {
        self.pushes.iter().any(|id| self.results.get(id).is_some_and(|(_, failed, _)| !*failed))
    }

    pub(super) fn test_fact(&self) -> TestFact {
        // The last test-looking call that actually returned: one still running
        // when the transcript was read has no result and proves nothing.
        let Some((idx, cmd, id)) = self.tests.iter().rev().find(|(_, _, id)| self.results.contains_key(id)) else {
            return TestFact::unknown();
        };
        let (_, is_error, output) = &self.results[id];
        TestFact {
            state: judge_test(cmd, *is_error, output).into(),
            command: Some(flat_clip(cmd, 80)),
            summary: outcome_line(output),
            stale: self.last_edit.is_some_and(|e| e > *idx),
        }
    }

    /// The report a hand-back entry carries for `agent`, when it came after `used_at`.
    fn handback(&self, agent: &str, used_at: usize) -> Option<String> {
        self.handbacks.get(agent).filter(|(at, _)| *at > used_at).map(|(_, report)| report.clone())
    }

    /// What became of the subagent call `id`, which started at line `used_at`.
    /// The tool_result of a subagent that reported through a message is a stub
    /// ("This agent's report was delivered to you as a message ..."), never the
    /// report; the stub is not shown and the real words come from the hand-back.
    fn agent_outcome(&self, id: &str, used_at: usize) -> AgentOutcome {
        if let Some((state, summary)) = self.runs.get(id) {
            return match state.as_str() {
                // The daemon ran it itself, so there is no stub to see through: the summary is the report.
                "finished" => AgentOutcome::Returned(summary.clone().filter(|s| !s.trim().is_empty())),
                "started" => AgentOutcome::Pending,
                _ => AgentOutcome::Failed,
            };
        }
        match self.results.get(id) {
            None => AgentOutcome::Pending,
            Some((_, true, _)) => AgentOutcome::Failed,
            Some((_, false, text)) if text.trim().is_empty() => AgentOutcome::Failed,
            Some((_, false, text)) => {
                if let Some(agent) = delivered_agent(text) {
                    // The stub says the report was delivered, so the subagent did
                    // return; if the message itself is not in the transcript the
                    // words are unknown, which is still a run.
                    return AgentOutcome::Returned(self.handback(&agent, used_at));
                }
                if let Some(agent) = launched_agent(text) {
                    // A background launch has returned nothing until its hand-back
                    // lands; "ran" with the launch note as its words would be a lie.
                    return match self.handback(&agent, used_at) {
                        Some(report) => AgentOutcome::Returned(Some(report)),
                        None => AgentOutcome::Pending,
                    };
                }
                AgentOutcome::Returned(Some(text.clone()))
            }
        }
    }

    /// The reviewer call to judge when the sub named none: the last subagent call
    /// whose review still holds (no material edit began at or after it, see
    /// [`Scan::material_edit_since`]), preferring one that returned (a later call
    /// that a dispatch hook refused is not a review and must not hide an earlier
    /// good one).
    fn find_reviewer(&self) -> Result<String, ReviewGap> {
        if self.last_edit.is_none() {
            return Err(ReviewGap::NotNamed);
        }
        let standing: Vec<&(usize, String)> =
            self.agent_uses.iter().filter(|(at, _)| !self.material_edit_since(*at)).collect();
        let returned = standing
            .iter()
            .rev()
            .find(|(at, id)| matches!(self.agent_outcome(id, *at), AgentOutcome::Returned(_)));
        if let Some((_, id)) = returned.or(standing.last()) {
            return Ok(id.clone());
        }
        // Subagents ran, but each is followed by an edit worth a new review.
        Err(if self.agent_uses.is_empty() { ReviewGap::NotNamed } else { ReviewGap::BeforeLastEdit })
    }

    /// Whether an edit that landed at or after transcript line `at` is worth a
    /// new review of the code a reviewer started there. Each edit that is not
    /// documentation counts toward a total of [`TRIVIAL_EDIT_LINES`] changed
    /// lines, and each must name a file the sub had already edited before `at`
    /// (so a reviewer saw it). Material, hence a new review: a new file, a
    /// notebook, a Write, an Edit with `replace_all`, an edit whose size the
    /// transcript does not show, an edit in the reviewer's own assistant message
    /// (the two cannot have seen each other), or edits past the total. A
    /// documentation file (`.md`, `.mdx`, `.rst`) is never material, whatever its
    /// size; a code file under a `docs/` folder is code.
    fn material_edit_since(&self, at: usize) -> bool {
        let mut lines = 0usize;
        for e in self.landed.iter().filter(|e| e.at >= at) {
            if e.is_doc() {
                continue;
            }
            // Level with the reviewer: the two cannot have seen each other.
            if e.at == at {
                return true;
            }
            let reviewed = self.landed.iter().any(|b| b.at < at && b.path == e.path);
            match e.lines {
                Some(n) if reviewed => lines += n,
                _ => return true,
            }
            if lines > TRIVIAL_EDIT_LINES {
                return true;
            }
        }
        false
    }

    /// The one check for "did a fresh subagent review the code the sub ends
    /// with": `Ok(report words)` when it did, else why not. `explicit` is a
    /// reviewer id the sub passed; without one the daemon finds the call itself.
    fn check_reviewer(&self, explicit: Option<&str>) -> Result<Option<String>, ReviewGap> {
        let id = match explicit {
            Some(id) => id.to_string(),
            None => self.find_reviewer()?,
        };
        let Some(&used_at) = self.uses.get(&id) else { return Err(ReviewGap::NotInTranscript) };
        let name = self.use_names.get(&id).map(String::as_str).unwrap_or("");
        if !SUBAGENT_TOOLS.contains(&name) && name != REVIEW_RUN_TOOL {
            return Err(ReviewGap::NotASubagent(name.to_string()));
        }
        // A reviewer that read the code before a material edit says nothing about
        // the code that shipped; a small edit after it leaves its review standing.
        if self.material_edit_since(used_at) {
            return Err(ReviewGap::BeforeLastEdit);
        }
        match self.agent_outcome(&id, used_at) {
            AgentOutcome::Returned(text) => Ok(text),
            AgentOutcome::Pending | AgentOutcome::Failed => Err(ReviewGap::NoResult),
        }
    }

    pub(super) fn reviewer_fact(&self, explicit: Option<&str>) -> ReviewerFact {
        match self.check_reviewer(explicit) {
            Ok(text) => ReviewerFact { state: "ran".into(), text: text.map(|t| flat_clip(&t, MAX_REVIEW_TEXT)), note: None },
            Err(gap) => ReviewerFact::none(gap.chip_note()),
        }
    }
}

/// How many changed lines (old plus new text of each edit) after a review still
/// leave it standing, so a one-line fix or a renamed identifier does not buy a
/// second full review. Measured on 108 sub transcripts that ran a reviewer
/// (docs/architecture/subchats.md, "Usage levers"): 24 is about twelve modified lines.
pub const TRIVIAL_EDIT_LINES: usize = 24;

/// One edit that landed: where it sits, which file it names and how many lines
/// its text changes (`None` when the input does not show it).
struct LandedEdit {
    at: usize,
    /// [`git::path_key`] of the named file, for comparing.
    path: String,
    /// The file as the call named it, for [`journal_edited_paths`].
    file: String,
    lines: Option<usize>,
}

impl LandedEdit {
    fn of(at: usize, tool: &str, input: &Value) -> Self {
        let count = |v: &Value| v.as_str().map_or(0, |s| s.lines().count());
        let path = input["file_path"].as_str().or_else(|| input["notebook_path"].as_str()).unwrap_or("");
        let lines = match tool {
            // `replace_all` rewrites an unbounded number of sites, and a Write replaces a
            // file whose old size the transcript does not show, so neither is sized.
            "Edit" if input["old_string"].is_string() && input["new_string"].is_string() && input["replace_all"].as_bool() != Some(true) => {
                Some(count(&input["old_string"]) + count(&input["new_string"]))
            }
            // Every part must show both texts and none may be `replace_all`, or the
            // whole call is unsized.
            "MultiEdit" => input["edits"]
                .as_array()
                .filter(|a| {
                    !a.is_empty()
                        && a.iter().all(|e| {
                            e["old_string"].is_string() && e["new_string"].is_string() && e["replace_all"].as_bool() != Some(true)
                        })
                })
                .map(|a| a.iter().map(|e| count(&e["old_string"]) + count(&e["new_string"])).sum()),
            _ => None,
        };
        LandedEdit { at, path: git::path_key(path), file: path.to_string(), lines }
    }

    fn is_doc(&self) -> bool {
        let path = self.path.to_ascii_lowercase();
        [".md", ".mdx", ".rst"].iter().any(|ext| path.ends_with(ext))
    }
}

/// Tool names under which the CLI runs a subagent (`Task` is the older name).
const SUBAGENT_TOOLS: [&str; 2] = ["Agent", "Task"];

/// The name a `_conductor/review_run` is filed under in `Scan::use_names`: the daemon-run review of
/// a sub that has no subagent tool counts as a reviewer call like an `Agent`.
const REVIEW_RUN_TOOL: &str = "_conductor/review_run";

/// Why a sub that changed files has not shown a review of its own diff. Each
/// variant maps to a refusal that names its fix (`finish::request_finish`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReviewGap {
    /// No subagent ran whose review still stands (and none was named).
    NotNamed,
    /// The id matches no tool call in the transcript.
    NotInTranscript,
    /// The id names a call to this tool, which is not a subagent.
    NotASubagent(String),
    /// The subagent started at or before an edit that is worth a new review (see
    /// `Scan::material_edit_since`), so it read older code.
    BeforeLastEdit,
    /// The subagent has no result yet, or returned an error or nothing.
    NoResult,
}

impl ReviewGap {
    /// The reason in words a chip can show.
    fn chip_note(&self) -> &'static str {
        match self {
            ReviewGap::NotNamed => "no reviewer ran",
            ReviewGap::NotInTranscript => "the named reviewer run is not in the transcript",
            ReviewGap::NotASubagent(_) => "the named reviewer run is not a subagent call",
            ReviewGap::BeforeLastEdit => "the reviewer ran before a material edit",
            ReviewGap::NoResult => "the reviewer has not returned a result",
        }
    }
}

/// Whether the sub, which edited files, has a fresh subagent's result for its
/// own diff that still stands (no material edit since, `Scan::material_edit_since`). `None` is "nothing owed": the sub made no edit
/// or the review is in order. An unreadable transcript is also `None`, because a
/// finish that can never be accepted would trap the sub, and the chip says
/// "unknown" for it.
///
/// `reviewer_tool_use_id` is optional and normally absent: a model cannot see
/// its own tool_use ids, so the daemon takes the last `Agent`/`Task` call whose
/// review still stands. An id that is passed is still checked.
///
/// What this cannot see: whether the subagent really started with no shared
/// context (a subagent resumed from an earlier one, or told to approve, reads
/// the same), and edits made through Bash.
pub fn review_gap(transcript: &Path, reviewer_tool_use_id: Option<&str>) -> Option<ReviewGap> {
    let scan = scan_transcript(transcript)?;
    scan.last_edit?;
    scan.check_reviewer(reviewer_tool_use_id).err()
}

#[cfg(test)]
#[path = "scan_tests.rs"]
mod tests;
