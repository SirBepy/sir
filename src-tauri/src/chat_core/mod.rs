//! CCP, the Conductor Chat Protocol: ACP's `session/update` kinds plus a `_conductor/*`
//! extension namespace, the one language every chat driver reports in.
//!
//! Round K1 of `docs/design/acp-core/plan.md` only adds it: nothing in the daemon reads CCP yet.
//! `ChatEvent` stays the outward wire; [`project`] maps CCP onto it. Read
//! `docs/architecture/chat-core.md` before editing.

pub mod drivers;
pub mod event;
pub mod ext;
pub mod journal_fmt;
pub mod project;

#[cfg(test)]
mod tests;
