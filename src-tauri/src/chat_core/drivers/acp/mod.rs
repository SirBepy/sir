//! The in-process ACP driver for a Google chat (`agy acp`), the core's replacement for the
//! `--acp-shim` child (`HarnessConfig.driver`, `Shim` or `Core`). K8a1 is the open path only:
//! the guarded spawn ([`env`]) and the session open ([`open`]). Turns, decode, tool names, MCP,
//! the rules text, the permission relay and the journal follow in K8a2 to K8c. Read
//! docs/architecture/harness-adapter.md ("Round K8a1") and chat-core.md.

pub mod env;
pub mod open;

pub use env::{AcpEnv, AgentLaunch};
pub use open::{open, refuse_all_permissions, ConfigNote, Opened, OpenError, OpenParams};

#[cfg(test)]
mod open_tests;
