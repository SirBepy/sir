//! CCP, the Conductor Chat Protocol: ACP's `session/update` kinds plus a `_conductor/*`
//! extension namespace, the one language every chat driver reports in.
//!
//! Round K1 of `docs/design/acp-core/plan.md` added it; round K2 made the stdout pump
//! (`daemon/pump.rs`) read a Claude child through [`drivers::claude::decode::ClaudeDecoder`].
//! `ChatEvent` stays the outward wire; [`project`] maps CCP onto it. Read
//! `docs/architecture/chat-core.md` before editing.

pub mod drivers;
pub mod event;
pub mod exit;
pub mod ext;
pub mod hooks;
pub mod journal;
pub mod journal_fmt;
pub mod journal_import;
pub mod log;
pub mod policy;
pub mod project;
pub mod turn_end;

#[cfg(test)]
mod tests;
#[cfg(test)]
mod turn_end_tests;
#[cfg(test)]
mod exit_tests;
