use super::{SlashEntry, SlashSource};

pub fn all() -> Vec<SlashEntry> {
    vec![
        e("help",        None, "Show supported commands"),
        e("clear",       None, "End current session, start a fresh one"),
        e("config",      None, "Open settings"),
        e("permissions", None, "Open permissions settings"),
        e("exit",        None, "Close this session"),
        e("cost",        None, "Show running session cost"),
        // Claude Code's own commands: the CLI answers them, so a Google chat
        // lists them dimmed instead of sending text agy would read as a prompt.
        only("claude", "security-review", "Review the pending changes for security issues"),
        only("claude", "ultrareview",     "Deep multi-agent review of the current branch"),
    ]
}

fn e(name: &str, args: Option<&str>, desc: &str) -> SlashEntry {
    SlashEntry {
        name: name.to_string(),
        args: args.map(str::to_string),
        description: desc.to_string(),
        source: SlashSource::Builtin,
        path: None,
        menu_hidden: false,
        scope_key: None,
        off_here: false,
        provider: None,
    }
}

fn only(provider: &str, name: &str, desc: &str) -> SlashEntry {
    SlashEntry { provider: Some(provider.to_string()), ..e(name, None, desc) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_commands_are_marked_claude_and_the_shared_ones_have_no_provider() {
        let all = all();
        let provider = |n: &str| all.iter().find(|e| e.name == n).map(|e| e.provider.clone());
        assert_eq!(provider("security-review"), Some(Some("claude".to_string())));
        assert_eq!(provider("ultrareview"), Some(Some("claude".to_string())));
        assert_eq!(provider("help"), Some(None));
    }
}
