//! The in-process ACP driver for a Google chat (`agy acp`), the core's replacement for the
//! `--acp-shim` child (`HarnessConfig.driver`, `Shim` or `Core`). K8a1 is the open path: the
//! guarded spawn ([`env`]) and the session open ([`open`]). K8a2 is what a turn's events and a
//! session's inputs are made of: [`decode`] (ACP updates and a turn's end as CCP, tool names,
//! quota) and [`inputs`] (MCP servers, the system prompt). The turn loop, the permission relay
//! and the journal follow in K8b to K8c. Read docs/architecture/harness-adapter.md ("Round
//! K8a1", "Round K8a2") and chat-core.md.

pub mod decode;
pub mod env;
pub mod inputs;
pub mod open;

pub use decode::AcpDecoder;
pub use env::{AcpEnv, AgentLaunch};
pub use inputs::{mcp_setup, own_env, system_prompt, McpSetup};
pub use open::{open, refuse_all_permissions, ConfigNote, Opened, OpenError, OpenParams};

#[cfg(test)]
mod decode_tests;
#[cfg(test)]
mod open_tests;
