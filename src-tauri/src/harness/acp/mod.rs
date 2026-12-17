//! Hand-rolled ACP (Agent Client Protocol) client. Read
//! docs/architecture/harness-adapter.md first: it holds the wire facts
//! (string server ids, mixed path styles, extra `name`/`args` fields) this
//! client is shaped around.

pub mod client;
pub mod errors;
pub mod wire;

#[cfg(test)]
mod tests;

pub use client::{AcpClient, PermissionFuture, PermissionHandler, Timeouts};
pub use errors::{AcpError, AcpErrorKind};
