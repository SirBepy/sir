//! The Claude CLI as a CCP source. K1 has the decoder only; the driver that owns the child's
//! stdin comes in K4.

pub mod decode;

pub use decode::{ClaudeDecoder, Mode};

#[cfg(test)]
mod golden_tests;
