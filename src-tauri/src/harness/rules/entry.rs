//! One hook of Joe's list, and what a chat can provide for it. A hook says what it
//! `needs`; a chat says what it `provides`; the hook runs when every need is met.
//! There is no hand-kept skip list: a Claude-only hook stays off a Gemini chat
//! because it says why (design.md section 3).

use std::path::Path;

/// What a hook cannot work without. The first group are things only a Claude chat
/// has; `ClaudeHome` is a fact about the machine; the last three mark an entry the
/// importer could not or must not run.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Need {
    /// A dispatched subagent exists (`agent_id`, the `Agent` and `Task` tools).
    AgentTool,
    /// `ToolSearch`: a tool's schema is loaded before its first call.
    ToolSearch,
    /// The `ScheduleWakeup` tool.
    ScheduleTool,
    /// A rewrite of the tool input (`updatedInput`), which ACP has no form for.
    UpdatedInput,
    /// An edit of a tool result after the run (`PostToolUse` that rewrites output).
    PostResultEdit,
    /// A `PreCompact` event.
    CompactEvent,
    /// A `Notification` event.
    NotificationEvent,
    /// A Claude step that records a marker before an outbound write (`/create-pr`, a
    /// ticket ground check). A harness chat has no such step yet (round R7).
    GroundCheck,
    /// A live service token read by the hook itself (an owner check over the network).
    LiveToken,
    /// Some other feature of the Claude Code CLI with no harness form.
    ClaudeCodeOnly,
    /// The daemon's own curl hooks: the shim already posts those routes (round S2a).
    PostedByShim,
    /// The machine has a Claude Code home (`~/.claude`) the script reads state from.
    ClaudeHome,
    /// The script the command names is not on this machine.
    ScriptMissing,
    /// A hook the catalog does not know: Claude only until Joe says otherwise.
    Unreviewed,
}

impl Need {
    /// Why a chat that lacks it cannot run the hook, in a sentence for the report.
    pub fn why(self) -> &'static str {
        match self {
            Need::AgentTool => "needs a dispatched subagent, which this chat has none of",
            Need::ToolSearch => "needs a tool-schema load step (ToolSearch), which this chat has none of",
            Need::ScheduleTool => "guards a scheduling tool this chat does not have",
            Need::UpdatedInput => "rewrites the tool input, which ACP cannot carry",
            Need::PostResultEdit => "needs the moment after a command ran, which ACP does not give",
            Need::CompactEvent => "needs a compaction event, which ACP does not send",
            Need::NotificationEvent => "needs a notification event, which ACP does not send",
            Need::GroundCheck => "needs a ground-check or create-PR step that only a Claude chat performs today",
            Need::LiveToken => "needs a live service token read and a network owner check",
            Need::ClaudeCodeOnly => "belongs to the Claude Code CLI only",
            Need::PostedByShim => "is a daemon curl route the shim already posts",
            Need::ClaudeHome => "needs the Claude Code home folder (~/.claude), which this machine lacks",
            Need::ScriptMissing => "names a script that is not on this machine",
            Need::Unreviewed => "is not in the catalog yet, so it stays Claude only",
        }
    }
}

/// What a chat does with a hook it cannot run, when a tool call matches it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unsupported {
    /// Nothing: advisory, telemetry, a state recorder, or a rule that does not exist here.
    Skip,
    /// The call goes ahead and one note tells the log the rule is not enforced (the
    /// default for a guard, Joe 2026-12-21: no doors closed before other users exist).
    Warn,
    /// The matching tool is refused. Built and tested, off by default: it is the
    /// switch to flip before a release that has other users.
    DenyTool,
}

#[derive(Clone, Debug)]
pub struct HookEntry {
    /// The script's file stem (`commit-guard`), `daemon-curl` for a daemon route.
    pub id: String,
    /// `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, ...
    pub event: String,
    /// Claude's matcher: tool names joined by `|`, or a regex. `None` matches all.
    pub matcher: Option<String>,
    pub command: String,
    pub timeout_s: u64,
    pub needs: Vec<Need>,
    pub unsupported: Unsupported,
    /// What to do instead, told to the model before it tries (design.md section 6).
    pub remedy: Option<String>,
    /// Runs, but weaker than for a Claude chat.
    pub degraded: Option<String>,
}

impl HookEntry {
    /// `commit-guard (PreToolUse)`: ids repeat across events.
    pub fn label(&self) -> String {
        format!("{} ({})", self.id, self.event)
    }

    /// The needs this chat cannot meet.
    pub fn missing(&self, p: &Provides) -> Vec<Need> {
        self.needs.iter().copied().filter(|n| !p.has(*n)).collect()
    }

    pub fn runs_on(&self, p: &Provides) -> bool {
        self.missing(p).is_empty()
    }
}

/// The capabilities of one chat on one machine.
#[derive(Clone, Debug)]
pub struct Provides(Vec<Need>);

impl Provides {
    /// A chat run through a harness: none of the Claude-only tags, plus the machine
    /// tags this machine really has.
    pub fn harness(home: &Path) -> Provides {
        let mut tags = Vec::new();
        if home.join(".claude").is_dir() {
            tags.push(Need::ClaudeHome);
        }
        Provides(tags)
    }

    /// A Claude chat has every tag except the importer's own markers.
    pub fn claude() -> Provides {
        use Need::*;
        Provides(vec![
            AgentTool, ToolSearch, ScheduleTool, UpdatedInput, PostResultEdit, CompactEvent, NotificationEvent, GroundCheck, LiveToken,
            ClaudeCodeOnly, PostedByShim, ClaudeHome, Unreviewed,
        ])
    }

    pub fn has(&self, n: Need) -> bool {
        self.0.contains(&n)
    }
}
