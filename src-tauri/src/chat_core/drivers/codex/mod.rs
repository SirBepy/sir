//! The Codex driver, built straight onto the core (no shim). Round C1 is the transport: the
//! `codex app-server` client ([`client`]) and the pure wire builders it uses ([`wire`]), proven
//! against a Rust fake app-server (`fake_server`, test-only). Round C2a is the subscription-only
//! spawn: the locator (`util::codex_bin`), the per-account `CODEX_HOME` (`accounts::codex_home`),
//! the billing guard (`chat::billing_codex`), the command builder ([`launch`]) and `account/read`
//! before every thread (the client). Not here yet: the decode of `item/*` to CCP and the
//! permission relay (C2b), model and rate-limit reads (C2c). Read
//! `docs/architecture/harness-adapter.md` ("Round C1") and `docs/design/acp-core/plan.md`
//! ("Codex on the core").
//!
//! The safety pins: every thread and turn is sent with an approval policy (a policy that never
//! asks does not exist in [`wire::ApprovalPolicy`]) and the workspace-write sandbox, and the
//! client sends only [`wire::ALLOWED_METHODS`], which has no way to run a shell command
//! outside the sandbox.

pub mod client;
pub mod error;
pub mod launch;
pub mod wire;

pub use client::{decline_all, AppServerClient, ApprovalHandler, Notification, ThreadOpened, Timeouts, TurnStarted};
pub use error::{CodexError, CodexErrorKind};
pub use launch::{app_server_args, guarded_command, launch_command};
pub use wire::{ApprovalDecision, ApprovalKind, ApprovalPolicy, ApprovalRequest, ChatGptAccount, ThreadParams, TurnParams};

#[cfg(test)]
mod client_tests;
#[cfg(test)]
pub(crate) mod fake_server;
#[cfg(test)]
mod launch_tests;
#[cfg(test)]
mod wire_tests;
