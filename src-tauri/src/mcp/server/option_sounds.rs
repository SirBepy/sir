//! Checks an `ask_user_question` option's `sound` before the card is posted. A sound is a short
//! wav, mp3 or ogg file the card plays from a chip in the option's row. Without this check a path
//! that is missing, too big or not audio reaches Joe as a chip that fails when pressed, and the chat
//! that wrote it never learns why (the same failure `preview_images.rs` closes for pictures).
//!
//! The path comes from the chat, so it is treated as untrusted: judged by extension BEFORE any
//! filesystem call, only a plain local drive (or, off Windows, rooted) path is touched, and the
//! canonical target is judged again so a link named `x.wav` cannot smuggle in another file. The
//! folder confinement that governs a phone is a read-side limit (`registry/image_read.rs`).

use serde_json::Value;
use std::path::Path;

/// Audio the card can play. Matches what `registry/image_read.rs` serves.
const SOUND_EXTS: [&str; 3] = ["wav", "mp3", "ogg"];

/// A sound is a short cue. The cap keeps one card from base64-ing a song over the phone link.
const MAX_SOUND_BYTES: u64 = 10 * 1024 * 1024;

/// One card's chips: each is a file read when pressed, and a row of a dozen would be a sound board.
const MAX_SOUNDS_PER_QUESTION: usize = 8;

fn audio(p: &Path) -> bool {
    p.extension().and_then(|e| e.to_str()).is_some_and(|e| SOUND_EXTS.iter().any(|x| x.eq_ignore_ascii_case(e)))
}

/// `None` when the sound is fine, else what is wrong with it.
fn problem_with(raw: &str) -> Option<String> {
    let path = Path::new(raw);
    if raw.to_ascii_lowercase().starts_with("file:") {
        return Some(format!("{raw} is a file URL: give the plain absolute path (C:/dir/cue.wav)"));
    }
    if !audio(path) {
        return Some(format!("{raw} is not a wav, mp3 or ogg file"));
    }
    if !super::preview_images::is_plain_local(path) {
        return Some(format!("{raw} is not a plain absolute local file path"));
    }
    let target = match path.canonicalize() {
        Ok(t) => t,
        Err(_) => return Some(format!("{raw} does not exist on this machine")),
    };
    if !super::preview_images::is_plain_local(&target) || !audio(&target) {
        return Some(format!("{raw} resolves to {}, which is not a plain local wav, mp3 or ogg file", target.display()));
    }
    match std::fs::metadata(&target) {
        Ok(m) if !m.is_file() => return Some(format!("{raw} is not a file")),
        Ok(m) if m.len() > MAX_SOUND_BYTES => {
            return Some(format!("{raw} is {} bytes, over the {MAX_SOUND_BYTES}-byte cap", m.len()));
        }
        Ok(_) => {}
        Err(e) => return Some(format!("{raw} cannot be read: {e}")),
    }
    std::fs::File::open(&target).err().map(|e| format!("{raw} cannot be read: {e}"))
}

/// Every problem with the options' `sound` values of question `n`, one line each, worded as the fix.
pub fn problems(q: &Value, n: usize) -> Vec<String> {
    let mut out = Vec::new();
    let mut count = 0;
    for (oi, opt) in q.get("options").and_then(Value::as_array).into_iter().flatten().enumerate() {
        let Some(sound) = opt.get("sound").filter(|s| !s.is_null()) else { continue };
        let label = format!("question {n} option {}", oi + 1);
        let Some(raw) = sound.as_str() else {
            out.push(format!("{label}: sound must be a string (the absolute path of a wav, mp3 or ogg file)"));
            continue;
        };
        count += 1;
        if raw.trim().is_empty() {
            out.push(format!("{label}: sound is empty, leave it out instead"));
        } else if let Some(p) = problem_with(raw) {
            out.push(format!("{label}: sound {p}"));
        }
    }
    if count > MAX_SOUNDS_PER_QUESTION {
        out.push(format!("question {n}: {count} option sounds, over {MAX_SOUNDS_PER_QUESTION}"));
    }
    out
}

/// What to do about it; named in the refusal so the chat knows how to fix the call.
pub const FIX: &str = "an option's `sound` is the plain absolute path of a short wav, mp3 or ogg file (at most 10 MB) that exists on this machine; \
the card draws a play chip in that option's row and plays it only when pressed. At most 8 per question; leave `sound` out when there is nothing to hear";

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn q(sound: Value) -> Value {
        json!({"question": "Q", "options": [{"label": "A", "sound": sound}, {"label": "B"}]})
    }

    #[test]
    fn an_existing_wav_mp3_and_ogg_pass() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["a.wav", "b.MP3", "c.ogg"] {
            let f = dir.path().join(name);
            std::fs::write(&f, b"x").unwrap();
            assert!(problems(&q(json!(f.to_str().unwrap())), 1).is_empty(), "{name}");
        }
    }

    #[test]
    fn a_missing_file_is_refused_naming_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("gone.wav");
        let out = problems(&q(json!(p.to_str().unwrap())), 2);
        assert_eq!(out.len(), 1);
        assert!(out[0].starts_with("question 2 option 1: sound "), "{out:?}");
        assert!(out[0].contains("gone.wav") && out[0].contains("does not exist"), "{out:?}");
    }

    #[test]
    fn other_extensions_urls_directories_and_empties_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let txt = dir.path().join("a.txt");
        std::fs::write(&txt, b"x").unwrap();
        let folder = dir.path().join("fake.wav");
        std::fs::create_dir(&folder).unwrap();
        for (v, want) in [
            (json!(txt.to_str().unwrap()), "not a wav, mp3 or ogg"),
            (json!(format!("file:///{}", dir.path().join("a.wav").display().to_string().replace('\\', "/"))), "file URL"),
            (json!(folder.to_str().unwrap()), "not a file"),
            (json!("rel/a.wav"), "not a plain absolute"),
            (json!("  "), "is empty"),
            (json!(7), "must be a string"),
        ] {
            let out = problems(&q(v.clone()), 1);
            assert_eq!(out.len(), 1, "{v}: {out:?}");
            assert!(out[0].contains(want), "{v}: {out:?}");
        }
    }

    #[test]
    fn a_file_over_the_cap_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let big = dir.path().join("big.wav");
        std::fs::File::create(&big).unwrap().set_len(MAX_SOUND_BYTES + 1).unwrap();
        let out = problems(&q(json!(big.to_str().unwrap())), 1);
        assert!(out.len() == 1 && out[0].contains("over the"), "{out:?}");
    }

    #[test]
    fn a_network_path_is_never_touched() {
        let out = problems(&q(json!(r"\\evil.example\share\a.wav")), 1);
        assert!(out.len() == 1 && out[0].contains("not a plain absolute"), "{out:?}");
    }

    #[test]
    fn more_than_eight_sounds_on_one_question_are_refused() {
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("a.wav");
        std::fs::write(&f, b"x").unwrap();
        let opts: Vec<Value> = (0..9).map(|i| json!({"label": format!("o{i}"), "sound": f.to_str().unwrap()})).collect();
        let out = problems(&json!({"question": "Q", "options": opts}), 1);
        assert_eq!(out, ["question 1: 9 option sounds, over 8"]);
    }

    #[test]
    fn a_question_without_sounds_has_no_problems() {
        assert!(problems(&json!({"question": "Q", "options": [{"label": "A"}]}), 1).is_empty());
        assert!(problems(&json!({"question": "Q"}), 1).is_empty());
    }
}
