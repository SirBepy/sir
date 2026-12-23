//! The Claude CLI as a CCP source and sink: [`decode`] turns its stdout into events, [`driver`]
//! owns the writes into its stdin.

pub mod decode;
pub mod driver;

pub use decode::{ClaudeDecoder, Mode};
pub use driver::{bare_line, interrupt_line, user_line, ClaudeDriver, InterruptNotes};

#[cfg(test)]
mod driver_tests;
#[cfg(test)]
mod golden_tests;
