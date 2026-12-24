//! The todo workflow's prompts, shipped in the binary so a chat in any project
//! gets the same behaviour with no files in a user's home folder (pc-1810).
//!
//! Two tiers keep the per-turn cost down. [`ALWAYS_ON`] is a short block appended
//! to every Claude chat's system prompt. The long workflows and the file format
//! are read on demand: a chat calls `list_todos` with `guide` set to one of
//! [`GUIDES`], so a turn that never touches todos pays nothing for them. Every
//! text names only the app's own tools (`daemon::todos::tools`).

/// Appended to every Claude chat's system prompt (`lifecycle::spawn`).
pub(crate) const ALWAYS_ON: &str = include_str!("always_on.md");

/// `(guide name, text)`, in the order the tool schema lists them.
pub(crate) const GUIDES: [(&str, &str); 5] = [
    ("finish", include_str!("finish.md")),
    ("cleanup", include_str!("cleanup.md")),
    ("create", include_str!("create.md")),
    ("pickup", include_str!("pickup.md")),
    ("format", include_str!("format.md")),
];

/// The long prompt called `name`, or `None` for a name that is not one.
pub(crate) fn guide(name: &str) -> Option<&'static str> {
    GUIDES.iter().find(|(n, _)| n.eq_ignore_ascii_case(name.trim())).map(|(_, t)| *t)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::todos::tools::TOOLS;

    fn all_texts() -> Vec<(&'static str, &'static str)> {
        let mut v = vec![("always_on", ALWAYS_ON)];
        v.extend(GUIDES);
        v
    }

    /// The block rides every turn of every chat, so its size is a budget, set
    /// from the measured text (about 1.3 KB) plus room for a rule or two.
    #[test]
    fn the_always_on_block_stays_inside_its_budget() {
        assert!(ALWAYS_ON.len() < 2_200, "{} bytes of todo prompt on every turn", ALWAYS_ON.len());
    }

    #[test]
    fn no_shipped_text_leans_on_a_global_file_a_script_or_a_skill_the_app_does_not_ship() {
        for (name, text) in all_texts() {
            for banned in ["~/.claude", ".claude\\", ".ps1", ".py", "claim-todo", "complete-todo", "reserve-todo", "AskUserQuestion", "/commit", "/pickup", "/finish-todos", "/cleanup-todos", "/create-todo", "/handoff", "/code-check", "/test", "-RepoRoot", "refs/"] {
                assert!(!text.contains(banned), "{name} names {banned}");
            }
            assert!(!text.contains('\u{2014}'), "{name} carries an em dash");
        }
    }

    #[test]
    fn the_always_on_block_names_all_five_tools_and_every_guide() {
        for t in TOOLS {
            assert!(ALWAYS_ON.contains(&format!("`{t}`")), "always-on lacks {t}");
        }
        for (name, _) in GUIDES {
            assert!(ALWAYS_ON.contains(&format!("`{name}`")), "always-on does not point at guide {name}");
        }
    }

    /// Any backticked snake_case word that looks like a todo tool must be a real one.
    #[test]
    fn every_todo_tool_a_text_names_exists() {
        const SUFFIXES: [&str; 2] = ["_todo", "_todos"];
        for (name, text) in all_texts() {
            for tok in text.split('`').skip(1).step_by(2) {
                if SUFFIXES.iter().any(|s| tok.ends_with(s)) && tok.chars().all(|c| c.is_ascii_lowercase() || c == '_') {
                    assert!(TOOLS.contains(&tok), "{name} names a tool {tok} that does not exist");
                }
            }
        }
    }

    #[test]
    fn the_format_guide_carries_every_header_rule_of_a_todo_file() {
        let f = guide("format").unwrap();
        for needle in ["**Type:**", "**Origin:**", "**Summary:**", "**Due:**", "skill-improvement", "UNVERIFIED", "Completed", "Advanced but not finished", "four hours"] {
            assert!(f.contains(needle), "format guide lacks {needle}");
        }
    }

    #[test]
    fn a_guide_is_found_by_name_and_an_unknown_one_is_not() {
        assert!(guide(" Finish ").unwrap().starts_with("# Finishing"));
        assert!(guide("nope").is_none());
        assert_eq!(GUIDES.len(), 5);
    }
}
