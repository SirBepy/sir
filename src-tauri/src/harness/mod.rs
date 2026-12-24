//! Non-Claude chat harnesses (Gemini through `agy acp`, later Codex). Read
//! docs/architecture/harness-adapter.md and todo pc-2012 before editing.

/// The context window `agy` reported on its `usage_update` (`size`) for a Gemini
/// session on Joe's login (S1-0, VERIFIED on 1.5.18: 1,048,576). A Google chat's
/// history (a core journal, or a shim-made chat's imported transcript) does not
/// always carry this size beside the used tokens, and the name heuristic
/// in `context_status` knows only Claude names (it would read a Gemini chat as a
/// 200K window and show 55% after a few small turns). Not verified for a Claude
/// model offered through Antigravity.
pub const AGY_CONTEXT_WINDOW: u64 = 1_048_576;

pub mod acp;
pub mod entry;
pub mod fake_agent;
pub mod hub;
pub mod rules;
pub mod shim;
pub mod tool_names;
