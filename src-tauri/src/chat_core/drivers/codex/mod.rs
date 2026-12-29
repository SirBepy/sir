//! The Codex driver, built straight onto the core (no shim). Round C1 is the transport: the
//! `codex app-server` client ([`client`]) and the pure wire builders it uses ([`wire`]), proven
//! against a Rust fake app-server (`fake_server`, test-only). Round C2a is the subscription-only
//! spawn: the locator (`util::codex_bin`), the per-account `CODEX_HOME` (`accounts::codex_home`),
//! the billing guard (`chat::billing_codex`), the command builder ([`launch`]) and `account/read`
//! before every thread (the client). Round C2b is the chat: the decode of `item/*` to CCP
//! ([`decode`]), the three approval requests through the in-process `TurnHooks` ([`approval`]),
//! the MCP servers and instructions a thread opens with ([`inputs`]), the open with resume
//! ([`open`], [`env`]) and the turn loop with its journal ([`chat`]). Round C2c is the account's own
//! reads: the models with their efforts and the plan limits ([`catalog`], [`usage`]). Read `docs/architecture/harness-adapter.md` ("Round C1", "Round C2b")
//! and `docs/design/acp-core/plan.md` ("Codex on the core").
//!
//! The safety pins: every thread and turn is sent with an approval policy (a policy that never
//! asks does not exist in [`wire::ApprovalPolicy`]) and the workspace-write sandbox, and the
//! client sends only [`wire::ALLOWED_METHODS`], which has no way to run a shell command
//! outside the sandbox.

pub mod approval;
pub mod catalog;
pub mod chat;
pub mod client;
pub mod decode;
pub mod env;
pub mod error;
pub mod inputs;
pub mod launch;
pub mod open;
pub mod usage;
pub mod wire;

pub use approval::CodexRelay;
pub use catalog::{default_model, CodexModel, RateLimits, RateWindow};
pub use usage::{read_info, read_info_in, CodexInfo};
pub use chat::{CodexChat, StartParams};
pub use client::{decline_all, AppServerClient, ApprovalHandler, Notification, ThreadOpened, Timeouts, TurnStarted};
pub use decode::CodexDecoder;
pub use env::CodexEnv;
pub use error::{CodexError, CodexErrorKind};
pub use inputs::{developer_instructions, mcp_config};
pub use open::{open, OpenError, OpenParams, Opened};
pub use launch::{app_server_args, guarded_command, guarded_login_command, launch_command, login_args};
pub use wire::{ApprovalDecision, ApprovalKind, ApprovalPolicy, ApprovalRequest, ChatGptAccount, ThreadParams, TurnParams};

#[cfg(test)]
mod catalog_tests;
#[cfg(test)]
mod client_tests;
#[cfg(test)]
pub(crate) mod fake_server;
#[cfg(test)]
mod launch_tests;
#[cfg(test)]
pub(crate) mod rig_tests;
#[cfg(test)]
mod usage_tests;
#[cfg(test)]
mod wire_tests;
