//! One hook of Joe's list, and what a chat can provide for it. A hook says what it
//! `needs`; a chat says what it `provides`; the hook runs when every need is met.
//! There is no hand-kept skip list: a Claude-only hook stays off a Gemini chat
//! because it says why (design.md section 3).

use std::path::Path;

use serde::{Deserialize, Serialize};

/// The provider ids a hook's `applies_to` and `exclude` name.
pub const CLAUDE: &str = "claude";
pub const ANTIGRAVITY: &str = "antigravity";

/// What a hook cannot work without. The first group are things only a Claude chat
/// has; `ClaudeHome` is a fact about the machine; `ScriptMissing` marks an entry
/// whose script is not on this machine.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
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
            Need::ScriptMissing => "names a script that is not in the hub or not on this machine",
        }
    }
}

/// What a chat does with a hook it cannot run, when a tool call matches it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Os {
    Windows,
    Posix,
}

impl Os {
    pub fn current() -> Os {
        if cfg!(windows) { Os::Windows } else { Os::Posix }
    }
}

/// One entry of `hooks/hooks.json`. The event and matcher vocabulary is Claude's, because
/// the payload fed to the command is Claude-shaped.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct HookEntry {
    /// The script's file stem (`commit-guard`), `daemon-curl` for a daemon route.
    pub id: String,
    /// `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, ...
    pub event: String,
    /// Claude's matcher: tool names joined by `|`, or a regex. `None` matches all.
    #[serde(default)]
    pub matcher: Option<String>,
    /// May hold `{{HUB}}`, `{{PY}}`, `{{SKILLS}}` (`tokens.rs`).
    pub command: String,
    #[serde(default = "default_timeout")]
    pub timeout_s: u64,
    /// Empty means every OS.
    #[serde(default)]
    pub os: Vec<Os>,
    #[serde(default)]
    pub needs: Vec<Need>,
    #[serde(default = "default_unsupported")]
    pub unsupported: Unsupported,
    /// What to do instead, told to the model before it tries (design.md section 6).
    #[serde(default)]
    pub remedy: Option<String>,
    /// Provider ids this entry is limited to; empty means every provider.
    #[serde(default)]
    pub applies_to: Vec<String>,
    /// Provider ids this entry never runs on, whatever its `needs` say.
    #[serde(default)]
    pub exclude: Vec<String>,
    /// Runs, but weaker than for a Claude chat.
    #[serde(default)]
    pub degraded: Option<String>,
}

fn default_timeout() -> u64 {
    60
}

fn default_unsupported() -> Unsupported {
    Unsupported::Warn
}

/// Why an entry does not run in a chat.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Block {
    /// `applies_to` or `exclude` leaves this provider out.
    NotForProvider,
    /// `os` leaves this machine out.
    Os,
    Need(Need),
}

impl Block {
    pub fn why(self) -> &'static str {
        match self {
            Block::NotForProvider => "is limited to other providers (a hook nobody reviewed is Claude only until it is widened)",
            Block::Os => "is for another operating system",
            Block::Need(n) => n.why(),
        }
    }
}

impl HookEntry {
    /// `commit-guard (PreToolUse)`: ids repeat across events.
    pub fn label(&self) -> String {
        format!("{} ({})", self.id, self.event)
    }

    /// Everything that keeps this entry from running in a chat that provides `p`.
    pub fn blocks(&self, p: &Provides) -> Vec<Block> {
        let mut out = Vec::new();
        let listed = |l: &[String]| l.iter().any(|x| x == p.provider);
        if (!self.applies_to.is_empty() && !listed(&self.applies_to)) || listed(&self.exclude) {
            out.push(Block::NotForProvider);
        }
        if !self.os.is_empty() && !self.os.contains(&p.os) {
            out.push(Block::Os);
        }
        out.extend(self.needs.iter().copied().filter(|n| !p.has(*n)).map(Block::Need));
        out
    }

    pub fn runs_on(&self, p: &Provides) -> bool {
        self.blocks(p).is_empty()
    }
}

/// The capabilities of one chat of one provider on one machine.
#[derive(Clone, Debug)]
pub struct Provides {
    pub provider: &'static str,
    pub os: Os,
    tags: Vec<Need>,
}

impl Provides {
    /// A chat run through a harness: none of the Claude-only tags, plus the machine
    /// tags this machine really has.
    pub fn harness(home: &Path) -> Provides {
        let mut tags = Vec::new();
        if home.join(".claude").is_dir() {
            tags.push(Need::ClaudeHome);
        }
        Provides { provider: ANTIGRAVITY, os: Os::current(), tags }
    }

    /// A Claude chat has every tag a hook can name.
    pub fn claude() -> Provides {
        use Need::*;
        Provides {
            provider: CLAUDE,
            os: Os::current(),
            tags: vec![
                AgentTool, ToolSearch, ScheduleTool, UpdatedInput, PostResultEdit, CompactEvent, NotificationEvent, GroundCheck, LiveToken,
                ClaudeCodeOnly, PostedByShim, ClaudeHome,
            ],
        }
    }

    pub fn has(&self, n: Need) -> bool {
        self.tags.contains(&n)
    }
}
