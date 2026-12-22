//! The tokens that let one hub text fit every machine and provider (design.md section 2).
//! A hub never holds `~/.claude` or `C:\Users\<name>\...`; it holds these, and each chat
//! resolves them for its own machine and provider.

use super::entry::CLAUDE;

#[derive(Clone, Debug)]
pub struct Tokens {
    /// The hub folder, forward slashes (Git Bash, Python and cmd all take them).
    pub hub: String,
    /// The target provider's skills folder.
    pub skills: String,
    /// `python` on Windows, `python3` elsewhere.
    pub py: &'static str,
    /// The provider the text is for: `{{skill:x}}` renders differently for Claude.
    pub provider: &'static str,
}

impl Tokens {
    pub fn new(hub: &str, skills: &str, provider: &'static str) -> Tokens {
        Tokens { hub: slashes(hub), skills: slashes(skills), py: if cfg!(windows) { "python" } else { "python3" }, provider }
    }

    /// `{{HUB}}`, `{{PY}}`, `{{SKILLS}}` and `{{skill:<name>}}` replaced; any other text, a
    /// `{{` that names no token included, is left exactly as it is.
    pub fn resolve(&self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(start) = rest.find("{{") {
            out.push_str(&rest[..start]);
            let after = &rest[start + 2..];
            let Some(end) = after.find("}}") else {
                out.push_str(&rest[start..]);
                return out;
            };
            let name = &after[..end];
            match self.token(name) {
                Some(v) => out.push_str(&v),
                None => out.push_str(&rest[start..start + 2 + end + 2]),
            }
            rest = &after[end + 2..];
        }
        out.push_str(rest);
        out
    }

    fn token(&self, name: &str) -> Option<String> {
        match name {
            "HUB" => Some(self.hub.clone()),
            "SKILLS" => Some(self.skills.clone()),
            "PY" => Some(self.py.to_string()),
            _ => name.strip_prefix("skill:").map(|skill| {
                if self.provider == CLAUDE {
                    format!("/{skill}")
                } else {
                    format!("the {skill} skill (read {}/{skill}/SKILL.md)", self.skills)
                }
            }),
        }
    }
}

pub fn slashes(p: &str) -> String {
    p.replace('\\', "/")
}
