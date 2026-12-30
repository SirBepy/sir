//! The pictures a chat's own open question cards and previews name.
//!
//! `image_read` serves a remote caller only pictures under a project root. A
//! chat also shows pictures it saved elsewhere (a card's `<img src="file:///C:/tmp/..">`),
//! and a paired machine mirroring that chat can only draw them if the host
//! reads them out. The set is computed from the host's own live prompts and
//! stored previews at the moment of the read, never remembered: it dies with
//! the card (answered, expired, chat ended) and the preview (replaced,
//! evicted) with nothing to clean up, and it can only grow as large as those
//! two stores already are. Only the exact file a card or page names is in it.

use crate::daemon::state::DaemonState;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::OnceLock;

/// Most distinct pictures one session can name at once. A card or page names a
/// handful; the cap keeps a page stuffed with thousands of `<img>` from making
/// every outside-root read scan them all.
const MAX_NAMED: usize = 256;

fn img_src() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r#"(?is)<img\b(?:\s+[^\s=>/"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*?\s+src\s*=\s*(?:"([^"]*)"|'([^']*)')"#).expect("static regex"))
}

fn is_win_path(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && (b[2] == b'\\' || b[2] == b'/')
}

fn percent_decode(s: &str) -> Option<String> {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' {
            let hex = std::str::from_utf8(b.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(b[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// The filesystem path a picture `src` points at. Mirrors the page's own
/// `localImagePath` (option-preview-images.ts), which is what builds the path
/// the viewer sends, so the two agree on what a src names.
fn src_to_path(src: &str) -> Option<String> {
    let lower = src.get(..7).map(str::to_ascii_lowercase);
    if lower.as_deref() == Some("file://") {
        let rest = &src[7..];
        // `file://localhost/x` names the same local file as `file:///x`.
        let rest = rest
            .get(..9)
            .filter(|h| h.eq_ignore_ascii_case("localhost"))
            .map(|_| &rest[9..])
            .filter(|r| r.starts_with('/'))
            .unwrap_or(rest);
        let rest = rest.strip_prefix('/').unwrap_or(rest);
        let rest = rest.split(['?', '#']).next().unwrap_or("");
        let path = percent_decode(rest)?;
        return Some(if is_win_path(&path) { path } else { format!("/{path}") });
    }
    is_win_path(src).then(|| src.to_string())
}

/// Every local picture path the `<img src>`s in `html` name.
pub(super) fn image_paths_in(html: &str) -> Vec<String> {
    img_src()
        .captures_iter(html)
        .filter_map(|c| c.get(1).or_else(|| c.get(2)))
        .filter_map(|m| src_to_path(m.as_str()))
        .collect()
}

fn video_src() -> &'static regex::Regex {
    static RE: OnceLock<regex::Regex> = OnceLock::new();
    RE.get_or_init(|| regex::Regex::new(r#"(?is)<(?:video|source)\b(?:\s+[^\s=>/"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*?\s+src\s*=\s*(?:"([^"]*)"|'([^']*)')"#).expect("static regex"))
}

/// Every local video path the `<video src>` and `<source src>`s in `html` name.
pub(super) fn video_paths_in(html: &str) -> Vec<String> {
    video_src()
        .captures_iter(html)
        .filter_map(|c| c.get(1).or_else(|| c.get(2)))
        .filter_map(|m| src_to_path(m.as_str()))
        .collect()
}

/// The `preview` HTML strings anywhere under `v` (a question's, an option's, a
/// reply's): the only fields a card draws pictures from. Question text and
/// labels, which can quote a third party's mail or issue, name nothing.
fn collect_previews(v: &Value, out: &mut Vec<String>) {
    match v {
        Value::Array(a) => a.iter().for_each(|x| collect_previews(x, out)),
        Value::Object(o) => {
            for (k, x) in o {
                match (k.as_str(), x) {
                    ("preview", Value::String(s)) => out.push(s.clone()),
                    _ => collect_previews(x, out),
                }
            }
        }
        _ => {}
    }
}

/// The `sound` paths of every option under `questions`: a card's play chips read exactly
/// these files, so a paired machine mirroring the chat can play what the host's card names.
fn collect_sounds(questions: &Value, out: &mut Vec<String>) {
    for q in questions.as_array().into_iter().flatten() {
        for opt in q["options"].as_array().into_iter().flatten() {
            if let Some(s) = opt["sound"].as_str() {
                out.push(s.to_string());
            }
        }
    }
}

/// The pictures named by the open question cards of `session_id` (its own, or
/// a sub's card drawn in its window) and by the pages `session_id` pushed.
pub(super) async fn named_by_session(state: &DaemonState, session_id: &str) -> Vec<PathBuf> {
    // A page outlives its chat in the preview store; a chat the host no longer
    // has names nothing.
    if state.registry.get(session_id).is_none() {
        return Vec::new();
    }
    let mut fragments: Vec<String> = Vec::new();
    let mut sounds: Vec<String> = Vec::new();
    {
        let prompts = state.pending_prompts.lock().await;
        for v in prompts.values().filter(|v| v["event"].as_str() == Some("question-requested") && !crate::daemon::state::is_quiet(v)) {
            let p = &v["payload"];
            if p["session_id"].as_str() != Some(session_id) && p["display_session_id"].as_str() != Some(session_id) {
                continue;
            }
            // Only the fields a card draws pictures from, never ids or answers.
            for field in ["questions", "reply"] {
                collect_previews(&p[field], &mut fragments);
            }
            collect_sounds(&p["questions"], &mut sounds);
        }
    }
    let sid = session_id.to_string();
    let pages = tokio::task::spawn_blocking(move || crate::daemon::preview::html_of_session(&sid)).await.unwrap_or_default();
    fragments.extend(pages);

    let mut out: Vec<PathBuf> = Vec::new();
    for s in sounds {
        let p = PathBuf::from(s);
        if !out.contains(&p) && out.len() < MAX_NAMED {
            out.push(p);
        }
    }
    for fragment in &fragments {
        for p in image_paths_in(fragment).into_iter().chain(video_paths_in(fragment)) {
            let p = PathBuf::from(p);
            if !out.contains(&p) {
                out.push(p);
            }
            if out.len() >= MAX_NAMED {
                return out;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_url_and_a_bare_windows_path_name_their_pictures_and_other_srcs_name_none() {
        let html = r#"<img src="file:///C:/tmp/a%20b.png"><IMG alt=x SRC='D:\shots\c.png'>
            <img src="https://x.test/e.png"><img src="data:image/png;base64,AA"><img src="rel/f.png">
            <img src="file:///home/me/g.png?v=2#x">"#;
        assert_eq!(image_paths_in(html), ["C:/tmp/a b.png", r"D:\shots\c.png", "/home/me/g.png"]);
    }

    /// A card can spell a network share as a file URL; the path it yields must be one the
    /// read guard refuses before any filesystem call (a UNC name would leak an NTLM hash).
    #[cfg(windows)]
    #[test]
    fn a_file_url_for_a_network_share_yields_a_path_the_guard_refuses() {
        let html = r#"<img src="file:////evil.example/share/x.png"><img src="file:///%5C%5Cevil.example%5Cshare%5Cx.png">"#;
        let paths = image_paths_in(html);
        assert_eq!(paths.len(), 2, "{paths:?}");
        for p in paths {
            assert!(!super::super::is_plain_local_path(std::path::Path::new(&p)), "{p}");
        }
    }

    #[test]
    fn a_localhost_file_url_names_the_same_file_as_the_plain_one() {
        assert_eq!(image_paths_in(r#"<img src="file://localhost/C:/a.png"><img src="file://LOCALHOST/home/x.png">"#), ["C:/a.png", "/home/x.png"]);
    }

    #[test]
    fn only_a_real_src_attribute_names_a_picture() {
        assert!(image_paths_in(r#"<img data-src="C:/a.png">"#).is_empty());
        assert!(image_paths_in(r#"<img alt="x src='C:/a.png'">"#).is_empty());
        assert_eq!(image_paths_in("<img\n src = 'C:/a.png'>"), ["C:/a.png"]);
    }

    #[test]
    fn only_preview_fields_are_read_from_a_card() {
        let card = serde_json::json!({"questions": [{
            "question": "<img src=\"C:/text.png\">", "preview": "<img src=\"C:/q.png\">",
            "options": [{"label": "<img src=\"C:/label.png\">", "preview": "<img src=\"C:/o.png\">"}]}]});
        let mut out = Vec::new();
        collect_previews(&card["questions"], &mut out);
        out.sort();
        assert_eq!(out, ["<img src=\"C:/o.png\">", "<img src=\"C:/q.png\">"]);
    }

    #[test]
    fn only_an_options_sound_is_read_as_a_sound_from_a_card() {
        let card = serde_json::json!([{
            "question": "C:/text.wav", "sound": "C:/q.wav",
            "options": [{"label": "C:/label.wav", "sound": "C:/a.wav"}, {"label": "B"}, {"label": "C", "sound": "D:/c.ogg"}]}]);
        let mut out = Vec::new();
        collect_sounds(&card, &mut out);
        assert_eq!(out, ["C:/a.wav", "D:/c.ogg"]);
    }

    #[test]
    fn a_video_and_its_source_tags_name_their_files_and_an_img_names_no_video() {
        let html = r#"<video controls src="file:///C:/tmp/demo%20a.mp4"></video>
            <video poster="C:/p.png" controls><source type="video/mp4" src='D:\clips\b.webm'></video>
            <video src="https://x.test/c.mp4"></video><video data-src="C:/d.mp4"></video><img src="C:/e.mp4">"#;
        assert_eq!(video_paths_in(html), ["C:/tmp/demo a.mp4", r"D:\clips\b.webm"]);
        assert!(image_paths_in(html).iter().all(|p| p != "C:/tmp/demo a.mp4"));
    }

    #[test]
    fn a_broken_percent_escape_names_nothing() {
        assert!(image_paths_in(r#"<img src="file:///C:/tmp/%zz.png">"#).is_empty());
        assert!(image_paths_in(r#"<img src="file:///C:/tmp/%4">"#).is_empty());
    }
}
