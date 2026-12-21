//! Joe's hook rules for a chat run through a harness (Gemini through `agy`), which has
//! no hook settings of its own. The hook list is read from Joe's `settings.json`
//! (`import.rs`), each hook is classified by what it needs against what a harness chat
//! provides (`catalog.rs`, `entry.rs`), and the shim runs the ones that fit as Joe's own
//! scripts with Claude-shaped payloads (`engine.rs`, `runner.rs`). Read docs/architecture/
//! harness-adapter.md "Round H1" and docs/design/provider-neutral-rules/design.md first.
//!
//! Nothing here enforces a rule: a refusal is always an answer of a script that
//! the user owns, or of the one `no-push` script this module ships.

pub mod catalog;
pub mod engine;
pub mod entry;
pub mod import;
pub mod report;
pub mod runner;

pub use engine::{PreOutcome, RunCtx, Rules};
pub use runner::Decision;

#[cfg(test)]
mod tests;
