//! Non-Claude chat harnesses (Gemini through `agy acp`, later Codex). Read
//! docs/architecture/harness-adapter.md and todo pc-2012 before editing.

pub mod acp;
pub mod entry;
pub mod fake_agent;
pub mod shim;
pub mod tool_names;
