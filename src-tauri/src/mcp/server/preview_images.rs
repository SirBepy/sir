//! Refuses a pushed preview whose `<img src="file:///...">` cannot draw: the file
//! is missing, unreadable, or not a raster picture. Without it the card reaches
//! Joe with a broken-image icon and the chat that pushed it never learns why
//! (2026-12-18, a CV preview whose PNGs sat in the main checkout's git-ignored
//! `.for_bepy` while the pusher ran in a worktree).
//!
//! The path comes from model-written HTML, so it is treated as untrusted: it is
//! judged by extension BEFORE any filesystem call, only a plain local drive (or,
//! off Windows, rooted) path is touched (a UNC name would open an SMB session),
//! and the check runs on the canonical target so a `..` or a symlink named
//! `x.png` cannot smuggle in another file type. Only existence, file-ness and
//! readability are checked here: the folder confinement that governs a PHONE
//! (`registry/image_read.rs`) is a read-side limit and stays where it is.

use once_cell::sync::Lazy;
use regex::Regex;
use std::path::{Component, Path, PathBuf, Prefix};

/// `<img ... src="file:///...">` in either quote style. The captured group is
/// everything after `file:///`.
static IMG_FILE_SRC: Lazy<Regex> = Lazy::new(|| {
    Regex::new(r#"(?is)<img\b[^>]*?\ssrc\s*=\s*(?:"file:///([^"]*)"|'file:///([^']*)')"#).expect("img src regex")
});

/// How many pictures one page is checked for; a runaway page is not walked
/// image by image.
const MAX_CHECKED: usize = 40;

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 3 <= b.len() && s.is_char_boundary(i + 1) && s.is_char_boundary(i + 3) {
            if s.as_bytes()[i + 1].is_ascii_hexdigit() && s.as_bytes()[i + 2].is_ascii_hexdigit() {
                let v = u8::from_str_radix(&s[i + 1..i + 3], 16).expect("two hex digits");
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// The named entities an attribute value is written with, and every numeric one (`&#32;`,
/// `&#x20;`). The browser decodes them before it reads the URL, so `a&amp;b.png` draws
/// `a&b.png`. One pass, so `&amp;lt;` stays `&lt;`; an entity it does not know is kept as written.
fn decode_entities(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        let tail = &rest[at..];
        // The longest entity read here, `&#x10FFFF;`, is 10 bytes. The window is bytes, not a str slice: a cut
        // inside a multi-byte character after a short entity must not hide that entity.
        let window = &tail.as_bytes()[1..tail.len().min(11)];
        let decoded = window.iter().position(|&b| b == b';').and_then(|end| {
            let body = &tail[1..end + 1];
            let ch = match body {
                "quot" => Some('"'),
                "apos" => Some('\''),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "amp" => Some('&'),
                _ => {
                    let num = body.strip_prefix('#')?;
                    let code = match num.strip_prefix(['x', 'X']) {
                        Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                        None => num.parse::<u32>().ok()?,
                    };
                    char::from_u32(code)
                }
            };
            ch.map(|c| (c, end + 2))
        });
        match decoded {
            Some((c, len)) => {
                out.push(c);
                rest = &tail[len..];
            }
            None => {
                out.push('&');
                rest = &tail[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// The local path a `file:///` tail names: `C:/a/b.png` on Windows,
/// `/a/b.png` elsewhere.
fn local_path(tail: &str) -> PathBuf {
    let tail = decode_entities(tail);
    // A query or fragment is not part of the file name (`shot.png?v=2` draws shot.png).
    let tail = tail.split(['?', '#']).next().unwrap_or(&tail);
    let decoded = percent_decode(tail);
    if cfg!(windows) {
        PathBuf::from(decoded.replace('/', "\\"))
    } else {
        PathBuf::from(format!("/{}", decoded.trim_start_matches('/')))
    }
}

pub(super) fn is_plain_local(p: &Path) -> bool {
    if !p.is_absolute() {
        return false;
    }
    match p.components().next() {
        Some(Component::Prefix(pre)) => matches!(pre.kind(), Prefix::Disk(_) | Prefix::VerbatimDisk(_)),
        Some(Component::RootDir) => cfg!(unix),
        _ => false,
    }
}

fn raster(p: &Path) -> bool {
    p.extension()
        .and_then(|e| e.to_str())
        .is_some_and(crate::ipc::chat::attachments::is_raster_ext)
}

/// `None` when the picture is fine, else what is wrong with it.
fn problem_with(path: &Path) -> Option<String> {
    let shown = path.display();
    if !raster(path) {
        return Some(format!("{shown} is not a raster image (png, jpg, gif, webp or bmp; svg and pdf do not draw)"));
    }
    if !is_plain_local(path) {
        return Some(format!("{shown} is not a plain local file path"));
    }
    let target = match path.canonicalize() {
        Ok(t) => t,
        Err(_) => return Some(format!("{shown} does not exist on this machine")),
    };
    // A junction or mapped drive can resolve to a network share: judge where it landed.
    if !is_plain_local(&target) {
        return Some(format!("{shown} resolves to {}, which is not a plain local file path", target.display()));
    }
    if !raster(&target) {
        return Some(format!("{shown} resolves to {}, which is not a raster image", target.display()));
    }
    // Metadata first: opening a directory fails on Windows with an unhelpful error.
    match std::fs::metadata(&target) {
        Ok(m) if m.is_file() => {}
        Ok(_) => return Some(format!("{shown} is not a file")),
        Err(e) => return Some(format!("{shown} cannot be read: {e}")),
    }
    std::fs::File::open(&target).err().map(|e| format!("{shown} cannot be read: {e}"))
}

/// Every `file:///` picture in `html` that cannot draw, one line each naming
/// the path. Empty when the page has none or all are fine.
pub fn broken_local_images(html: &str) -> Vec<String> {
    IMG_FILE_SRC
        .captures_iter(html)
        .take(MAX_CHECKED)
        .filter_map(|c| {
            let tail = c.get(1).or_else(|| c.get(2))?.as_str();
            problem_with(&local_path(tail))
        })
        .collect()
}

/// The error a push is refused with, or `None` when every picture can draw.
pub fn refusal(html: &str) -> Option<String> {
    let broken = broken_local_images(html);
    if broken.is_empty() {
        return None;
    }
    Some(format!(
        "preview picture(s) would show as broken: {}. {}",
        broken.join("; "),
        FIX
    ))
}

/// What to do about it; also in the `show_preview` and `ask_user_question`
/// descriptions so the chat knows before it pushes.
pub const FIX: &str = "Save the picture under THIS chat's own working folder (a sub in a worktree: its own worktree, never the main checkout's git-ignored .for_bepy, which a worktree does not have) as png, jpg, gif, webp or bmp, then use its full absolute path in <img src=\"file:///...\">";

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

    fn tag(p: &Path) -> String {
        format!("<img src=\"file:///{}\">", p.display().to_string().replace('\\', "/"))
    }

    /// pc-2043: every numeric entity decodes, not only `&#39;`, in one pass.
    #[test]
    fn named_and_numeric_entities_decode_in_one_pass() {
        assert_eq!(decode_entities("a&#32;b&#x20;c&#X41;&#39;&quot;&lt;&gt;&apos;"), "a b cA'\"<>'");
        assert_eq!(decode_entities("&amp;lt; &amp;#32;"), "&lt; &#32;", "a decoded ampersand never starts a second entity");
        assert_eq!(decode_entities("&nbsp; & &#; &#xZZ; &#99999999; &"), "&nbsp; & &#; &#xZZ; &#99999999; &", "unknown or bad ones stay as written");
        assert_eq!(decode_entities("ü&#252;"), "üü");
        // `&amp;Jerry` is 10 bytes, so the window's end falls inside the é.
        assert_eq!(decode_entities("Tom&amp;Jerryé.png"), "Tom&Jerryé.png");
    }

    #[test]
    fn a_missing_picture_is_refused_naming_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("nope.png");
        let msg = refusal(&tag(&p)).expect("refused");
        assert!(msg.contains("nope.png"), "{msg}");
        assert!(msg.contains("does not exist"), "{msg}");
    }

    #[test]
    fn a_picture_that_exists_passes() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("ok.PNG");
        std::fs::write(&p, PNG).unwrap();
        assert_eq!(refusal(&tag(&p)), None);
        assert_eq!(refusal(&format!("<img alt='x' src='file:///{}'>", p.display().to_string().replace('\\', "/"))), None);
    }

    #[test]
    fn a_non_raster_file_is_refused_even_when_it_exists() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a.svg");
        std::fs::write(&p, "<svg/>").unwrap();
        let msg = refusal(&tag(&p)).expect("refused");
        assert!(msg.contains("a.svg") && msg.contains("not a raster"), "{msg}");
    }

    #[test]
    fn a_directory_named_like_a_picture_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("fake.png");
        std::fs::create_dir(&p).unwrap();
        assert!(refusal(&tag(&p)).expect("refused").contains("not a file"));
    }

    #[test]
    fn a_dotdot_path_is_judged_on_where_it_lands() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("secret.txt"), "x").unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        let sneaky = dir.path().join("sub").join("..").join("secret.txt");
        // The extension is judged before the file is touched.
        assert!(refusal(&tag(&sneaky)).expect("refused").contains("not a raster"));
    }

    #[test]
    fn a_percent_encoded_path_is_decoded_before_the_check() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("my shot.png");
        std::fs::write(&p, PNG).unwrap();
        let encoded = tag(&p).replace(' ', "%20");
        assert_eq!(refusal(&encoded), None);
    }

    #[test]
    fn an_entity_in_the_file_name_is_decoded_like_the_browser_does() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("a&b.png");
        std::fs::write(&p, PNG).unwrap();
        let encoded = tag(&p).replace('&', "&amp;");
        assert!(encoded.contains("a&amp;b.png"));
        assert_eq!(refusal(&encoded), None);
    }

    #[test]
    fn a_page_without_local_pictures_is_untouched() {
        assert_eq!(refusal("<img src=\"https://x.test/a.png\"><p>hi</p>"), None);
        assert_eq!(refusal("<img src=\"data:image/png;base64,AAAA\">"), None);
    }

    #[test]
    fn a_query_or_fragment_after_the_file_name_is_not_part_of_it() {
        let dir = tempfile::tempdir().unwrap();
        let p = dir.path().join("q.png");
        std::fs::write(&p, PNG).unwrap();
        let base = tag(&p);
        assert_eq!(refusal(&base.replace(".png\"", ".png?v=2\"")), None);
        assert_eq!(refusal(&base.replace(".png\"", ".png#x\"")), None);
    }

    #[test]
    fn data_src_is_not_the_pictures_source() {
        assert_eq!(refusal("<img data-src=\"file:///C:/nope/missing.png\" src=\"https://x.test/a.png\">"), None);
    }

    #[test]
    fn a_percent_sign_without_two_hex_digits_stays_literal() {
        assert_eq!(percent_decode("a%+1b"), "a%+1b");
        assert_eq!(percent_decode("a%41b"), "aAb");
    }

    #[test]
    fn every_broken_picture_is_named() {
        let dir = tempfile::tempdir().unwrap();
        let a = dir.path().join("a.png");
        let b = dir.path().join("b.png");
        let html = format!("{}{}", tag(&a), tag(&b));
        let msg = refusal(&html).expect("refused");
        assert!(msg.contains("a.png") && msg.contains("b.png"), "{msg}");
    }
}
