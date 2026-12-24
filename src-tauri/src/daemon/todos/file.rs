//! `file_todo`: reserve an id, run the guards, write `<id>-<slug>.md`, drop the
//! marker. The file is created with `create_new`, so even a bypassed reservation
//! can never overwrite another todo.

use super::proc_id::{Env, Owner};
use super::{guard, ids, FileStore};
use crate::project_dashboard::todo_read::valid_due;
use std::io::Write;

pub const KINDS: [&str; 2] = ["task", "skill-improvement"];
pub const ORIGINS: [&str; 2] = ["ai", "dev"];
const SLUG_WORDS: usize = 10;
const SLUG_MAX: usize = 80;

#[derive(Clone, Debug, Default, serde::Deserialize)]
pub struct Section {
    pub heading: String,
    pub body: String,
}

#[derive(Clone, Debug, Default, serde::Deserialize)]
pub struct NewTodo {
    pub title: String,
    /// `task` or `skill-improvement`.
    pub kind: String,
    /// `ai` when Claude noticed it, `dev` when Joe asked for it.
    pub origin: String,
    /// One plain sentence naming the outcome.
    pub summary: String,
    /// A local day, `YYYY-MM-DD`, only when the dev named one.
    #[serde(default)]
    pub due: Option<String>,
    /// `Why`, `Goal`, `Context`, `Approach`, `Acceptance`, ... in order.
    #[serde(default)]
    pub sections: Vec<Section>,
    /// Why a flagged duplicate is not one. Required to file past a duplicate hit.
    #[serde(default)]
    pub duplicate_checked: Option<String>,
}

#[derive(Clone, Debug, serde::Serialize)]
pub struct Filed {
    pub id: String,
    pub path: String,
}

fn slug_of(title: &str) -> String {
    let words: Vec<String> = title
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(SLUG_WORDS)
        .map(str::to_ascii_lowercase)
        .collect();
    let mut slug = words.join("-");
    slug.truncate(SLUG_MAX);
    slug.trim_end_matches('-').to_string()
}

fn one_line(label: &str, v: &str) -> Result<String, String> {
    let v = v.trim();
    if v.is_empty() {
        return Err(format!("{label} is required"));
    }
    if v.contains('\n') {
        return Err(format!("{label} must be one line"));
    }
    Ok(v.to_string())
}

fn render(todo: &NewTodo, due: Option<&str>) -> Result<String, String> {
    let title = one_line("title", &todo.title)?;
    let summary = one_line("summary", &todo.summary)?;
    if !KINDS.contains(&todo.kind.as_str()) {
        return Err(format!("kind must be one of {}", KINDS.join(", ")));
    }
    if !ORIGINS.contains(&todo.origin.as_str()) {
        return Err(format!("origin must be one of {}: ai when Claude noticed it, dev when Joe asked for it", ORIGINS.join(", ")));
    }
    let has_goal = todo.sections.iter().any(|s| s.heading.trim().eq_ignore_ascii_case("goal") && !s.body.trim().is_empty());
    if !has_goal {
        return Err("a Goal section is required: one or two sentences naming the outcome".into());
    }
    // The contract's first line: it tells a chat that opens the file to claim before running it.
    let mut out = String::from("<!-- Claim before executing: .claude/todos/.claims/ per refs/ai-todos-format.md -->\n");
    if let Some(reason) = todo.duplicate_checked.as_deref().map(str::trim).filter(|r| !r.is_empty()) {
        out.push_str(&format!("<!-- duplicate-checked: {} -->\n", reason.replace("-->", "")));
    }
    out.push_str(&format!("# {title}\n\n**Type:** {}\n**Origin:** {}\n**Summary:** {summary}\n", todo.kind, todo.origin));
    if let Some(d) = due {
        out.push_str(&format!("**Due:** {d}\n"));
    }
    for s in todo.sections.iter().filter(|s| !s.body.trim().is_empty()) {
        // A heading is one line: a newline in it would start a heading of the model's choosing.
        let heading = s.heading.split_whitespace().collect::<Vec<_>>().join(" ");
        out.push_str(&format!("\n## {heading}\n\n{}\n", s.body.trim()));
    }
    Ok(out)
}

pub fn file_todo(store: &FileStore, label: &str, todo: &NewTodo, owner: &Owner, env: &Env) -> Result<Filed, String> {
    let due = match todo.due.as_deref().map(str::trim).filter(|d| !d.is_empty()) {
        Some(d) => Some(valid_due(d).ok_or_else(|| format!("due '{d}' is not a day: use YYYY-MM-DD"))?),
        None => None,
    };
    let content = render(todo, due.as_deref())?;
    guard::check_em_dash(&content)?;
    if todo.duplicate_checked.as_deref().is_none_or(|r| r.trim().is_empty()) {
        let hits = guard::find_duplicates(store, &content, "");
        if !hits.is_empty() {
            let list: Vec<String> = hits.iter().take(5).map(|h| format!("{} (shares: {})", h.file, h.shares.join(", "))).collect();
            return Err(format!(
                "possible duplicate of {}. Read the hit in full and fold in, drop as stale or drop as declined instead of filing. If it is genuinely distinct, file again with duplicate_checked set to the reason.",
                list.join("; ")
            ));
        }
    }

    let key = ids::reserve(store, label, owner, env)?;
    let result = (|| {
        if let Some(other) = guard::id_collision(store, &key, true) {
            return Err(format!("id {} is already held by {}", key.canonical(), other.display()));
        }
        let name = match slug_of(&todo.title) {
            s if s.is_empty() => format!("{}.md", key.canonical()),
            s => format!("{}-{s}.md", key.canonical()),
        };
        let path = store.dir().join(&name);
        let mut f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|e| format!("could not create {}: {e}", path.display()))?;
        f.write_all(content.as_bytes()).map_err(|e| format!("could not write {}: {e}", path.display()))?;
        Ok(Filed { id: key.canonical(), path: path.to_string_lossy().into_owned() })
    })();
    ids::drop_marker(store, &key);
    result
}
