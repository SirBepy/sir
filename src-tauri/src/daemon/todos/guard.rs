//! What the daemon refuses when a todo is filed: an em dash, an id another file
//! already has, and a probable duplicate of a live or done todo. Ported from the
//! three write hooks the older workflow used; the duplicate check stays a
//! heuristic that can be overridden with a reason, the other two never are
//! (except an explicit em-dash exemption, for a todo whose subject is the dash).

use super::FileStore;
use crate::project_dashboard::todo_ids::{parse_file_name, parse_stem, TodoKey};
use std::path::{Path, PathBuf};

pub const EM_DASH: char = '\u{2014}';
pub const EM_DASH_EXEMPT: &str = "<!-- em-dash-exempt -->";

/// A word in more than this share of the corpus's comparable texts carries no
/// signal about which todo it is.
const COMMON_TOKEN_RATIO: f64 = 0.25;
const COMMON_TOKEN_MIN_DOCS: usize = 3;
const COMMON_TOKEN_MIN_CORPUS: usize = 8;

const STOPWORDS: &[&str] = &[
    "that", "this", "from", "have", "must", "never", "always", "also", "only", "when", "then", "than", "into", "onto", "over",
    "under", "about", "after", "before", "while", "where", "which", "their", "there", "these", "those", "being", "been", "were",
    "will", "would", "could", "should", "does", "did", "each", "every", "some", "such", "more", "most", "less", "least", "very",
    "just", "todo", "todos",
];

/// Words that name the KIND of a structural todo ("split X", "extract a shared
/// Y"), never its subject; they neither count toward a hit nor pad the ratio.
const STRUCTURAL_VOCAB: &[&str] =
    &["split", "module", "file", "shared", "existing", "consider", "extract", "render", "panel", "priority", "duplicate", "helper"];

/// Refuses an em dash anywhere in `text` unless the exemption marker is there.
pub fn check_em_dash(text: &str) -> Result<(), String> {
    let Some(at) = text.find(EM_DASH) else { return Ok(()) };
    if text.contains(EM_DASH_EXEMPT) {
        return Ok(());
    }
    let start = text[..at].char_indices().rev().nth(19).map_or(0, |(i, _)| i);
    let near: String = text[start..].chars().take(41).collect::<String>().replace('\n', " ");
    Err(format!(
        "an em dash (U+2014) is not allowed in a todo, near \"...{near}...\": use a comma, colon or hyphen. If the dash is the subject of the todo, add {EM_DASH_EXEMPT} anywhere in it."
    ))
}

/// The file or marker that already holds `key`, if any. Searches the backlog,
/// `done/` and the reservation markers, except `own_marker`: the caller's own
/// reservation for this id.
pub fn id_collision(store: &FileStore, key: &TodoKey, own_marker: bool) -> Option<PathBuf> {
    let scan = |dir: &Path, markers: bool| -> Option<PathBuf> {
        for e in std::fs::read_dir(dir).ok()?.flatten() {
            let name = e.file_name().to_string_lossy().into_owned();
            let hit = if name.ends_with(".md") {
                parse_file_name(&name).map(|p| p.key)
            } else if markers && name.ends_with(".reserved") {
                if own_marker {
                    continue;
                }
                parse_stem(name.strip_suffix(".reserved")?).map(|p| p.key)
            } else {
                None
            };
            if hit.as_ref() == Some(key) {
                return Some(e.path());
            }
        }
        None
    };
    scan(store.dir(), true).or_else(|| scan(&store.done_dir(), false))
}

/// The one-line title: the first `# ` heading.
pub fn title_of(content: &str) -> String {
    content.lines().find_map(|l| l.strip_prefix("# ")).map(|t| t.trim().to_string()).unwrap_or_default()
}

/// Title plus Goal, never the whole body: matching full text made every long
/// todo a hit on shared vocabulary.
fn comparable_text(content: &str) -> String {
    let mut goal = String::new();
    let mut in_goal = false;
    for line in content.lines() {
        if line.starts_with("## ") {
            in_goal = line[3..].trim().eq_ignore_ascii_case("goal");
        } else if in_goal {
            goal.push_str(line);
            goal.push('\n');
        }
    }
    format!("{}\n{goal}", title_of(content))
}

fn words(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_ascii_lowercase).collect()
}

/// A token like `message_drafts` or `api.rs`: a subject marker, kept whole.
fn filename_shaped(raw: &str) -> bool {
    raw.len() >= 5
        && raw.chars().any(|c| matches!(c, '.' | '_' | '-'))
        && raw.split(|c| matches!(c, '.' | '_' | '-')).all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_alphanumeric()))
}

fn match_tokens(title: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in words(title) {
        if w.len() >= 4 && !STOPWORDS.contains(&w.as_str()) && !out.contains(&w) {
            out.push(w);
        }
    }
    for raw in title.split(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))) {
        let low = raw.trim_matches(|c| matches!(c, '.' | '_' | '-')).to_ascii_lowercase();
        if filename_shaped(&low) && !out.contains(&low) {
            out.push(low);
        }
    }
    out
}

fn is_structural(token: &str) -> bool {
    STRUCTURAL_VOCAB.contains(&token) && !filename_shaped(token)
}

fn mentions(token: &str, text: &str) -> bool {
    let (text, token) = (text.to_ascii_lowercase(), token.to_ascii_lowercase());
    text.match_indices(&token).any(|(i, _)| {
        let before = text[..i].chars().next_back();
        let after = text[i + token.len()..].chars().next();
        let edge = |c: Option<char>| c.is_none_or(|c| !(c.is_ascii_alphanumeric() || c == '_'));
        edge(before) && edge(after)
    })
}

fn plausible(tokens: &[String], matched: &[String]) -> bool {
    let tokens: Vec<_> = tokens.iter().filter(|t| !is_structural(t)).collect();
    let matched: Vec<_> = matched.iter().filter(|t| !is_structural(t)).collect();
    if tokens.len() < 2 || matched.len() < 2 {
        return false;
    }
    matched.len() >= 3 || matched.len() as f64 / tokens.len() as f64 >= 0.6
}

/// A todo that probably covers the same subject as a new one.
#[derive(Clone, Debug, serde::Serialize)]
pub struct Duplicate {
    pub file: String,
    pub shares: Vec<String>,
}

/// Live and done todos whose title and goal overlap `content`'s title enough to
/// count as the same subject. `skip_name` is a file never compared (the one
/// being rewritten).
pub fn find_duplicates(store: &FileStore, content: &str, skip_name: &str) -> Vec<Duplicate> {
    let mut tokens = match_tokens(&title_of(content));
    if tokens.len() < 2 {
        return Vec::new();
    }
    let mut texts: Vec<(String, String)> = Vec::new();
    for dir in [store.dir().to_path_buf(), store.done_dir()] {
        let Ok(rd) = std::fs::read_dir(&dir) else { continue };
        let mut files: Vec<_> = rd.flatten().map(|e| e.path()).collect();
        files.sort();
        for p in files {
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            if name.eq_ignore_ascii_case(skip_name) || parse_file_name(&name).is_none() {
                continue;
            }
            if let Ok(text) = std::fs::read_to_string(&p) {
                texts.push((name, comparable_text(&text)));
            }
        }
    }
    // Domain words ("skill", "dispatch") kill the signal and no stopword list
    // knows them; document frequency finds them per repo.
    if texts.len() >= COMMON_TOKEN_MIN_CORPUS {
        let floor = (COMMON_TOKEN_MIN_DOCS as f64).max(texts.len() as f64 * COMMON_TOKEN_RATIO);
        let kept: Vec<String> =
            tokens.iter().filter(|t| texts.iter().filter(|(_, x)| mentions(t, x)).count() as f64 <= floor).cloned().collect();
        if !kept.is_empty() {
            tokens = kept;
        }
    }
    texts
        .iter()
        .filter_map(|(name, text)| {
            let shares: Vec<String> = tokens.iter().filter(|t| mentions(t, text)).cloned().collect();
            plausible(&tokens, &shares).then(|| Duplicate { file: name.clone(), shares })
        })
        .collect()
}
