//! The voices Joe can pick for spoken asks, each with plain pros and cons.
//!
//! The numbers are the ones measured on his PC on 2026-12-22 (CPU only, one voice at a time, quiet
//! machine; docs/architecture/speech.md). Joe's own listening verdicts are part of the text, so the
//! picker says why a voice is suggested or why he marked it "not for me". Nothing here is selected
//! by default: `SpeechConfig.voice` stays `None` until he chooses.

use serde::Serialize;

/// Which program renders a voice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Engine {
    /// Kyutai Pocket TTS, run by `tts-sidecar/render.py` (one process per line, gone afterwards).
    Pocket,
    /// The Piper binary the notification "Voice" mode already uses.
    Piper,
}

struct Entry {
    /// Stored in `SpeechConfig.voice`: `<engine>:<name>`.
    id: &'static str,
    engine: Engine,
    /// The name the engine knows the voice by.
    key: &'static str,
    name: &'static str,
    /// One plain line about what it sounds like, from Joe's own listening.
    sound: &'static str,
    pros: &'static [&'static str],
    cons: &'static [&'static str],
    /// `"suggested"`, `"liked"` or `"not_for_me"`: Joe's own verdict, drawn as a small mark.
    verdict: Option<&'static str>,
}

const POCKET_PROS: &str = "Runs on this PC, nothing is sent anywhere";
const POCKET_COST: &str = "About 4 s to render a line and about 1 GB of RAM while it does, then nothing stays loaded";

const CATALOG: &[Entry] = &[
    Entry {
        id: "pocket:bill_boerst",
        engine: Engine::Pocket,
        key: "bill_boerst",
        name: "Bill Boerst",
        sound: "A male voice",
        pros: &["The one you picked in the last listening round", POCKET_PROS],
        cons: &[POCKET_COST],
        verdict: Some("suggested"),
    },
    Entry {
        id: "pocket:alba",
        engine: Engine::Pocket,
        key: "alba",
        name: "Alba",
        sound: "Sounds male to you, despite the name",
        pros: &["Your favourite of the Pocket voices", POCKET_PROS],
        cons: &[POCKET_COST],
        verdict: Some("liked"),
    },
    Entry {
        id: "pocket:george",
        engine: Engine::Pocket,
        key: "george",
        name: "George",
        sound: "A male voice",
        pros: &["You liked it", POCKET_PROS],
        cons: &[POCKET_COST],
        verdict: Some("liked"),
    },
    Entry {
        id: "pocket:peter_yearsley",
        engine: Engine::Pocket,
        key: "peter_yearsley",
        name: "Peter Yearsley",
        sound: "A male voice",
        pros: &["You liked it", POCKET_PROS],
        cons: &[POCKET_COST],
        verdict: Some("liked"),
    },
    Entry {
        id: "pocket:charles",
        engine: Engine::Pocket,
        key: "charles",
        name: "Charles",
        sound: "A male voice",
        pros: &[POCKET_PROS],
        cons: &["You marked it not for me", POCKET_COST],
        verdict: Some("not_for_me"),
    },
    Entry {
        id: "pocket:paul",
        engine: Engine::Pocket,
        key: "paul",
        name: "Paul",
        sound: "A male voice",
        pros: &[POCKET_PROS],
        cons: &["You marked it not for me", POCKET_COST],
        verdict: Some("not_for_me"),
    },
    Entry {
        id: "pocket:stuart_bell",
        engine: Engine::Pocket,
        key: "stuart_bell",
        name: "Stuart Bell",
        sound: "A male voice",
        pros: &[POCKET_PROS],
        cons: &["You marked it not for me", POCKET_COST],
        verdict: Some("not_for_me"),
    },
    Entry {
        id: "pocket:marius",
        engine: Engine::Pocket,
        key: "marius",
        name: "Marius",
        sound: "Raspy and distant",
        pros: &[POCKET_PROS],
        cons: &["You found it raspy and far away", POCKET_COST],
        verdict: Some("not_for_me"),
    },
    Entry {
        id: "piper:default",
        engine: Engine::Piper,
        key: "",
        name: "Piper",
        sound: "The older built-in voice the sound-alert Voice mode uses",
        pros: &["Instant: about 0.3 s a line", "Light: about 300 MB of RAM while it renders", "Already on your PC, nothing to set up"],
        cons: &["You rejected it: it stops badly at punctuation", "Voices are US or UK Piper models, not the ones you picked"],
        verdict: Some("not_for_me"),
    },
];

/// One row of the picker.
#[derive(Serialize, Clone, Debug, PartialEq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct VoiceOption {
    pub id: String,
    pub name: String,
    /// `pocket` or `piper`.
    pub engine: String,
    pub sound: String,
    pub pros: Vec<String>,
    pub cons: Vec<String>,
    /// `suggested`, `liked` or `not_for_me`.
    pub verdict: Option<String>,
    /// The program that renders it is installed and can run now.
    pub ready: bool,
}

/// The voice behind a stored id, for the engine to render.
#[derive(Clone, Debug, PartialEq)]
pub struct ResolvedVoice {
    pub engine: Engine,
    /// The engine's own name for it (`alba`); empty for Piper, whose voice is picked at render time.
    pub key: String,
    pub name: String,
}

pub fn resolve(id: &str) -> Option<ResolvedVoice> {
    CATALOG.iter().find(|e| e.id == id).map(|e| ResolvedVoice { engine: e.engine, key: e.key.to_string(), name: e.name.to_string() })
}

/// Every voice, with whether its engine can run now. A Piper entry is listed only while Piper is
/// installed, since Joe rejected it and an unusable row is only noise.
pub fn options(pocket_ready: bool, piper_ready: bool) -> Vec<VoiceOption> {
    CATALOG
        .iter()
        .filter(|e| e.engine != Engine::Piper || piper_ready)
        .map(|e| VoiceOption {
            id: e.id.to_string(),
            name: e.name.to_string(),
            engine: match e.engine {
                Engine::Pocket => "pocket",
                Engine::Piper => "piper",
            }
            .to_string(),
            sound: e.sound.to_string(),
            pros: e.pros.iter().map(|s| s.to_string()).collect(),
            cons: e.cons.iter().map(|s| s.to_string()).collect(),
            verdict: e.verdict.map(|v| v.to_string()),
            ready: match e.engine {
                Engine::Pocket => pocket_ready,
                Engine::Piper => piper_ready,
            },
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_are_unique_and_namespaced_by_engine() {
        let mut seen = std::collections::HashSet::new();
        for e in CATALOG {
            assert!(seen.insert(e.id), "duplicate id {}", e.id);
            let prefix = match e.engine {
                Engine::Pocket => "pocket:",
                Engine::Piper => "piper:",
            };
            assert!(e.id.starts_with(prefix), "{} is not under {prefix}", e.id);
        }
    }

    #[test]
    fn every_voice_says_both_a_pro_and_a_con() {
        for e in CATALOG {
            assert!(!e.pros.is_empty() && !e.cons.is_empty(), "{} needs pros and cons", e.id);
        }
    }

    #[test]
    fn the_voice_he_picked_first_is_suggested_and_nothing_is_chosen_for_him() {
        let all = options(true, true);
        assert_eq!(all.iter().find(|o| o.verdict.as_deref() == Some("suggested")).map(|o| o.id.as_str()), Some("pocket:bill_boerst"));
        // The suggestion is only a mark: the stored choice starts empty.
        assert_eq!(crate::types::SpeechConfig::default().voice, None);
    }

    #[test]
    fn his_verdicts_are_kept() {
        let all = options(true, true);
        let verdict = |id: &str| all.iter().find(|o| o.id == id).and_then(|o| o.verdict.clone());
        for id in ["pocket:alba", "pocket:george", "pocket:peter_yearsley"] {
            assert_eq!(verdict(id).as_deref(), Some("liked"), "{id}");
        }
        for id in ["pocket:charles", "pocket:paul", "pocket:stuart_bell", "pocket:marius", "piper:default"] {
            assert_eq!(verdict(id).as_deref(), Some("not_for_me"), "{id}");
        }
    }

    #[test]
    fn piper_is_listed_only_while_it_is_installed() {
        assert!(options(true, false).iter().all(|o| o.engine != "piper"));
        assert!(options(true, true).iter().any(|o| o.engine == "piper"));
    }

    #[test]
    fn readiness_follows_the_engine() {
        let none = options(false, true);
        assert!(none.iter().filter(|o| o.engine == "pocket").all(|o| !o.ready));
        assert!(none.iter().filter(|o| o.engine == "piper").all(|o| o.ready));
    }

    #[test]
    fn resolve_finds_known_ids_only() {
        assert_eq!(resolve("pocket:alba").map(|v| v.key), Some("alba".to_string()));
        assert_eq!(resolve("pocket:nobody"), None);
        assert_eq!(resolve("off"), None);
    }
}
