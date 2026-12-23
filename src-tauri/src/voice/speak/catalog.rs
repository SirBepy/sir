//! Which voice a stored id means, and Joe's own listening marks.
//!
//! The list the picker shows (names, pros, cons, licences, sample clips) is NOT here: it is one
//! file hosted on Joe's site and fetched by the page (docs/architecture/speech.md, "Hosted sample
//! clips"). The app only has to understand an id: `pocket:<name>` and `kokoro:<name>` are rendered
//! by `tts-sidecar/render.py`, and `piper:default` by the Piper binary the notification "Voice"
//! mode already uses. Nothing is selected by default: `SpeechConfig.voice` stays `None` until he
//! chooses.
//!
//! His verdicts stay on this PC and are drawn over the hosted list by id; they never go in a file
//! that is published.

use serde::Serialize;

/// Which program renders a voice.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Engine {
    /// Kyutai Pocket TTS, run by `tts-sidecar/render.py` (one process per line, gone afterwards).
    Pocket,
    /// Kokoro through onnxruntime, run by the same `render.py` (CPU, one thread).
    Kokoro,
    /// The Piper binary the notification "Voice" mode already uses.
    Piper,
}

impl Engine {
    /// The word before the colon in a stored id, and the engine's name on the page.
    pub fn prefix(self) -> &'static str {
        match self {
            Engine::Pocket => "pocket",
            Engine::Kokoro => "kokoro",
            Engine::Piper => "piper",
        }
    }
}

/// The voice behind a stored id, for the engine to render.
#[derive(Clone, Debug, PartialEq)]
pub struct ResolvedVoice {
    pub engine: Engine,
    /// The engine's own name for it (`alba`, `am_adam`); empty for Piper, whose voice is picked at render time.
    pub key: String,
    /// What a toast calls it.
    pub name: String,
}

/// An engine voice name is lowercase letters, digits and underscores: it goes on a command line.
fn valid_key(key: &str) -> bool {
    (1..=40).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn title(key: &str) -> String {
    key.split('_')
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().collect::<String>() + c.as_str()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

pub fn resolve(id: &str) -> Option<ResolvedVoice> {
    if id == "piper:default" {
        return Some(ResolvedVoice { engine: Engine::Piper, key: String::new(), name: "Piper".to_string() });
    }
    let (prefix, key) = id.split_once(':')?;
    let engine = match prefix {
        "pocket" => Engine::Pocket,
        "kokoro" => Engine::Kokoro,
        _ => return None,
    };
    if !valid_key(key) {
        return None;
    }
    // A Kokoro name carries its accent and gender (`am_adam`); the person's name is the rest.
    let shown = if engine == Engine::Kokoro { key.split_once('_').map_or(key, |(_, n)| n) } else { key };
    Some(ResolvedVoice { engine, key: key.to_string(), name: title(shown) })
}

/// Joe's verdict on a voice from the earlier listening round, drawn as a small mark.
const VERDICTS: &[(&str, &str)] = &[
    ("pocket:bill_boerst", "suggested"),
    ("pocket:alba", "liked"),
    ("pocket:george", "liked"),
    ("pocket:peter_yearsley", "liked"),
    ("pocket:charles", "not_for_me"),
    ("pocket:paul", "not_for_me"),
    ("pocket:stuart_bell", "not_for_me"),
    ("pocket:marius", "not_for_me"),
    ("piper:default", "not_for_me"),
];

/// One of Joe's marks, by voice id.
#[derive(Serialize, Clone, Debug, PartialEq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct VoiceMark {
    pub id: String,
    /// `suggested`, `liked` or `not_for_me`.
    pub verdict: String,
}

pub fn marks() -> Vec<VoiceMark> {
    VERDICTS.iter().map(|(id, v)| VoiceMark { id: id.to_string(), verdict: v.to_string() }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stored_id_resolves_by_its_engine_prefix() {
        let alba = resolve("pocket:alba").unwrap();
        assert_eq!((alba.engine, alba.key.as_str(), alba.name.as_str()), (Engine::Pocket, "alba", "Alba"));
        let adam = resolve("kokoro:am_adam").unwrap();
        assert_eq!((adam.engine, adam.key.as_str(), adam.name.as_str()), (Engine::Kokoro, "am_adam", "Adam"));
        assert_eq!(resolve("pocket:peter_yearsley").unwrap().name, "Peter Yearsley");
        assert_eq!(resolve("piper:default").map(|v| v.engine), Some(Engine::Piper));
    }

    #[test]
    fn an_unknown_engine_or_an_unsafe_name_is_refused() {
        assert_eq!(resolve("off"), None);
        assert_eq!(resolve("sapi:david"), None);
        assert_eq!(resolve("pocket:"), None);
        assert_eq!(resolve("pocket:Alba"), None);
        assert_eq!(resolve("pocket:alba --out x"), None);
        assert_eq!(resolve("kokoro:../../x"), None);
        assert_eq!(resolve(&format!("pocket:{}", "a".repeat(41))), None);
    }

    #[test]
    fn every_mark_names_a_voice_the_app_can_resolve() {
        for m in marks() {
            assert!(resolve(&m.id).is_some(), "{} does not resolve", m.id);
        }
    }

    #[test]
    fn the_voice_he_picked_first_is_suggested_and_nothing_is_chosen_for_him() {
        let suggested: Vec<_> = marks().into_iter().filter(|m| m.verdict == "suggested").map(|m| m.id).collect();
        assert_eq!(suggested, vec!["pocket:bill_boerst".to_string()]);
        // The suggestion is only a mark: the stored choice starts empty.
        assert_eq!(crate::types::SpeechConfig::default().voice, None);
    }

    #[test]
    fn his_verdicts_are_kept() {
        let all = marks();
        let verdict = |id: &str| all.iter().find(|m| m.id == id).map(|m| m.verdict.clone());
        for id in ["pocket:alba", "pocket:george", "pocket:peter_yearsley"] {
            assert_eq!(verdict(id).as_deref(), Some("liked"), "{id}");
        }
        for id in ["pocket:charles", "pocket:paul", "pocket:stuart_bell", "pocket:marius", "piper:default"] {
            assert_eq!(verdict(id).as_deref(), Some("not_for_me"), "{id}");
        }
    }
}
