//! What Joe chose about spoken asks (`voice::speak`, docs/architecture/speech.md).

use serde::{Deserialize, Serialize};

/// The voice that reads his asks aloud. `voice` is `None` until he picks one in Settings (the app
/// never picks for him: the first line that would be spoken shows a toast instead), `Some("off")`
/// when he chose silence, otherwise a catalog id such as `pocket:bill_boerst`.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, ts_rs::TS)]
#[serde(default)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct SpeechConfig {
    pub voice: Option<String>,
}

/// The id stored in `SpeechConfig.voice` when Joe chose "no spoken asks" on purpose, so the app can
/// tell a chosen silence from a voice nobody picked yet.
pub const VOICE_OFF: &str = "off";
