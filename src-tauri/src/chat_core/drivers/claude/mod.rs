//! The Claude CLI as a CCP source and sink: [`events`] reads its stdout as events (through
//! [`decode`]), [`driver`] owns the writes into its stdin.

pub mod decode;
pub mod driver;
pub mod events;

pub use decode::{ClaudeDecoder, Mode};
pub use events::ClaudeEvents;
pub use driver::{bare_line, interrupt_line, live_effort_accepted, user_line, ClaudeDriver, InterruptNotes};

#[cfg(test)]
mod driver_tests;
#[cfg(test)]
mod events_tests;
#[cfg(test)]
mod golden_tests;
