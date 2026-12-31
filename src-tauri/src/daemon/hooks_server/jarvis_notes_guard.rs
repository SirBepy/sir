//! The PreToolUse gate that keeps Jarvis's own tools off its memory file (`jarvis-home/notes.md`).
//!
//! Jarvis changes that file only through the `jarvis_note` tool, where a change or a removal waits
//! for Joe's Approve (`methods::jarvis_notes`). The file sits in Jarvis's own working folder, so
//! without this gate an `Edit`, a `Write` or a shell redirect would skip the card. Called by
//! `subchat_write_guard::decide` for a session carrying the Jarvis flag; the hook is registered
//! for it in `claude_config::write_hook_settings`.
//!
//! The file tools are judged by the path they name. A shell line is judged by its text (it names
//! the file and uses something that writes), so this is a guard and not a sandbox: a command that
//! builds the name at run time gets past it, like the push guard's known gaps.

use crate::daemon::methods::jarvis_notes::FILE;
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

pub(super) const REFUSAL: &str = "Jarvis's notes file is changed only through the jarvis_note tool: an add saves at once, and a change or a removal becomes a card Joe approves. Editing the file directly skips that card, so this call is refused. This is a guard on the path and command text, not a sandbox.";

/// The file tools, with the input key each names its target by.
const FILE_TOOLS: [(&str, &str); 4] = [("Edit", "file_path"), ("Write", "file_path"), ("MultiEdit", "file_path"), ("NotebookEdit", "notebook_path")];
const SHELL_TOOLS: [&str; 3] = ["Bash", "PowerShell", "Monitor"];
/// Commands that write, move, copy over or delete a file. One of these handed the notes file is
/// refused; a plain `cat notes.md` is not.
const WRITING_WORDS: [&str; 32] = [
    "tee", "set-content", "add-content", "out-file", "clear-content", "remove-item", "rm", "del", "erase", "mv", "move", "move-item", "ren", "rename",
    "rename-item", "cp", "copy", "copy-item", "truncate", "vim", "dd", "rmdir", "sc", "ac", "ni", "ri", "mi", "ci", "cpi", "rni", "shred", "unlink",
];
/// Words that only run the command after them.
const WRAPPERS: [&str; 12] = ["sudo", "env", "time", "nohup", "xargs", "then", "do", "else", "command", "call", "start", "exec"];
/// Programs that run script text (a language, or a shell given `-c` / `/c`): a line that runs one and
/// names the notes file is refused, since the write is inside the script text.
const SCRIPT_RUNNERS: [&str; 15] = ["python", "python3", "py", "perl", "ruby", "node", "deno", "bun", "powershell", "pwsh", "bash", "sh", "zsh", "cmd", "wsl"];

/// `Some(refusal)` when `tool` would write Jarvis's notes file in `home` (Jarvis's folder).
pub(super) fn refusal(home: &Path, tool: &str, input: &Value) -> Option<&'static str> {
    if let Some((_, key)) = FILE_TOOLS.iter().find(|(t, _)| *t == tool) {
        let target = input.get(*key).and_then(Value::as_str)?;
        return is_notes_file(home, target).then_some(REFUSAL);
    }
    if SHELL_TOOLS.contains(&tool) {
        let command = input.get("command").and_then(Value::as_str)?;
        return shell_writes_notes(home, command).then_some(REFUSAL);
    }
    None
}

/// Whether `target` names the notes file (or the temp file the daemon writes beside it) in `home`.
/// A relative path is read against `home`, Jarvis's working folder. A name is compared without case
/// (Windows and macOS folders are), after `.` and `..` are folded away, and a link to the file is
/// followed when the file exists.
fn is_notes_file(home: &Path, target: &str) -> bool {
    let joined = if Path::new(target).is_absolute() { PathBuf::from(target) } else { home.join(target) };
    let (clean, home_clean) = (fold(&joined), fold(home));
    if is_notes_name(&clean) && clean.parent().is_some_and(|p| same(p, &home_clean)) {
        return true;
    }
    // A link (or a short name) that resolves to the real file.
    let (Ok(real), Ok(notes)) = (std::fs::canonicalize(&joined), std::fs::canonicalize(home.join(FILE))) else { return false };
    real == notes
}

fn is_notes_name(p: &Path) -> bool {
    let name = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    // Win32 drops trailing dots and spaces from a name and reads `name:stream` as a stream of
    // the file, so `notes.md.`, `notes.md ` and `notes.md::$DATA` all reach the same file.
    let name = name.split(':').next().unwrap_or_default().trim_end_matches(['.', ' ']).to_string();
    name == FILE || name == format!("{FILE}.tmp")
}

fn same(a: &Path, b: &Path) -> bool {
    a.to_string_lossy().to_lowercase() == b.to_string_lossy().to_lowercase()
}

/// `.` and `..` folded away, and both slash kinds read as one.
fn fold(p: &Path) -> PathBuf {
    let text = p.to_string_lossy().replace('\\', "/");
    let mut out = PathBuf::new();
    for c in Path::new(&text).components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// A command is refused when it redirects into the notes file, when a command that writes (`rm`,
/// `mv`, `tee`, `Set-Content`, `sed -i`...) is handed it, or when a script interpreter's line names
/// it. Only a word in command position counts, so `grep move notes.md` is a read.
fn shell_writes_notes(home: &Path, command: &str) -> bool {
    let is_target = |tok: &str| {
        let t = tok.trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | '(' | ')' | '{' | '}' | '&' | '|'));
        // `dd of=notes.md` and PowerShell's `-Path:notes.md` name the file inside one token.
        let t = t.strip_prefix("of=").or_else(|| if t.starts_with('-') { t.split_once(':').map(|(_, v)| v) } else { None }).unwrap_or(t);
        !t.is_empty() && is_notes_file(home, t.trim_matches(|c: char| matches!(c, '"' | '\'')))
    };
    // Redirect targets, written with or without a space (`>> notes.md`, `>notes.md`, `>| notes.md`); `2>&1` names no file.
    let spaced = command.replace("2>&1", " ").replace("1>&2", " ").replace(">&", ">").replace(">|", ">").replace(">>", " > ").replace('>', " > ");
    let words: Vec<&str> = spaced.split_whitespace().collect();
    if words.windows(2).any(|w| w[0] == ">" && is_target(w[1])) {
        return true;
    }
    for segment in command.split(['\n', ';', '|', '&']) {
        let mut toks: Vec<&str> = segment.split_whitespace().collect();
        // Words that only run the next command (`sudo rm`, `FOO=1 rm`, `then rm`) are skipped.
        while toks.first().is_some_and(|t| WRAPPERS.contains(&command_name(t).as_str()) || (t.contains('=') && !t.starts_with('-'))) {
            toks.remove(0);
        }
        let Some(first) = toks.first() else { continue };
        let first = command_name(first);
        let names_it = toks.iter().skip(1).any(|t| is_target(t));
        if SCRIPT_RUNNERS.contains(&first.as_str()) && names_in_script(segment) {
            return true;
        }
        if !names_it {
            continue;
        }
        if WRITING_WORDS.contains(&first.as_str()) {
            // A copy only writes its last argument: `cp notes.md backup.md` reads the notes file.
            if ["cp", "copy", "copy-item", "cpi"].contains(&first.as_str()) {
                if toks.iter().skip(1).rfind(|t| !t.starts_with('-')).is_some_and(|t| is_target(t)) {
                    return true;
                }
                continue;
            }
            return true;
        }
        // `sed -i` and `awk -i inplace` edit in place (also in a flag bundle like `-ni`); without it they only read.
        if ["sed", "gsed", "awk", "gawk"].contains(&first.as_str())
            && toks.iter().any(|t| t.starts_with("--in-place") || (t.starts_with('-') && !t.starts_with("--") && t.contains('i')))
        {
            return true;
        }
    }
    false
}

/// A command's own name: no folder, no `.exe`, lower case.
fn command_name(tok: &str) -> String {
    let t = tok.trim_matches(|c: char| matches!(c, '"' | '\'' | '(' | '{')).rsplit(['/', '\\']).next().unwrap_or_default().to_lowercase();
    t.strip_suffix(".exe").map(str::to_string).unwrap_or(t)
}

/// Whether script text names the notes file itself: `notes.md` standing alone or after Jarvis's
/// folder, not `docs/notes.md` or `my_notes.md`.
fn names_in_script(text: &str) -> bool {
    let lower = text.to_lowercase().replace('\\', "/");
    lower.match_indices(FILE).any(|(at, _)| {
        let before = &lower[..at];
        let before = before.strip_suffix("./").unwrap_or(before);
        before.chars().next_back().is_none_or(|c| c.is_whitespace() || matches!(c, '"' | '\'' | '(' | '=' | ',')) || before.ends_with("jarvis-home/")
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn home() -> PathBuf {
        PathBuf::from(if cfg!(windows) { "C:/Users/j/AppData/Roaming/app/jarvis-home" } else { "/home/j/app/jarvis-home" })
    }

    fn file_call(tool: &str, key: &str, path: &str) -> Option<&'static str> {
        refusal(&home(), tool, &json!({ key: path }))
    }

    #[test]
    fn every_file_tool_is_refused_on_the_notes_file_by_any_spelling_of_its_path() {
        let h = home();
        let abs = h.join("notes.md").to_string_lossy().to_string();
        let spellings = [
            abs.clone(),
            abs.replace('/', "\\"),
            abs.to_uppercase(),
            "notes.md".to_string(),
            "./notes.md".to_string(),
            "sub/../notes.md".to_string(),
            "Notes.MD".to_string(),
            h.join("elsewhere").join("..").join("notes.md").to_string_lossy().to_string(),
            h.join("notes.md.tmp").to_string_lossy().to_string(),
            // Win32 spellings of the same file: a trailing dot or space, and a data stream.
            "notes.md.".to_string(),
            "notes.md ".to_string(),
            "notes.md::$DATA".to_string(),
        ];
        for tool in ["Edit", "Write", "MultiEdit"] {
            for s in &spellings {
                assert_eq!(file_call(tool, "file_path", s), Some(REFUSAL), "{tool} {s}");
            }
        }
        assert_eq!(file_call("NotebookEdit", "notebook_path", &abs), Some(REFUSAL));
    }

    #[test]
    fn other_files_other_notes_files_and_reading_are_not_touched() {
        let h = home();
        let other = h.parent().unwrap().join("notes.md").to_string_lossy().to_string();
        for p in [h.join("CLAUDE.md").to_string_lossy().to_string(), other, "notes.md.bak".to_string(), "sub/notes.md".to_string(), "C:/proj/notes.md".to_string()] {
            assert_eq!(file_call("Edit", "file_path", &p), None, "{p}");
        }
        let abs = h.join("notes.md").to_string_lossy().to_string();
        for tool in ["Read", "Grep", "Glob", "mcp__cc_conductor__jarvis_note"] {
            assert_eq!(refusal(&h, tool, &json!({"file_path": abs, "path": abs})), None, "{tool}");
        }
        assert_eq!(refusal(&h, "Edit", &json!({})), None, "no path to judge");
    }

    #[test]
    fn a_shell_line_that_writes_the_notes_file_is_refused_and_a_read_is_not() {
        let h = home();
        let run = |tool: &str, cmd: &str| refusal(&h, tool, &json!({"command": cmd}));
        for cmd in [
            "echo hi >> notes.md",
            "echo hi > ./Notes.md",
            "sed -i 's/a/b/' notes.md",
            "Set-Content -Path notes.md -Value x",
            "Add-Content notes.md x",
            "'x' | Out-File notes.md",
            "rm notes.md",
            "Remove-Item notes.md",
            "mv other.md notes.md",
            "python -c \"open('notes.md','w').write('x')\"",
            "cd jarvis-home && cat x | tee notes.md",
            "echo hi>notes.md",
            "echo hi 1>>\"notes.md\"",
            "cat notes.md | sed -i s/a/b/ notes.md",
            "DEL NOTES.MD",
            "sudo rm notes.md",
            "FOO=1 rm notes.md",
            "if true; then rm notes.md; fi",
            "xargs rm notes.md",
            "bash -c \"rm notes.md\"",
            "cmd /c del notes.md",
            "sc notes.md x",
            "Set-Content -Path:notes.md x",
            "sed -ni p notes.md",
            "echo x >| notes.md",
            "echo x >& notes.md",
            "dd if=a of=notes.md",
            "cp other.md notes.md",
            "python tool.py jarvis-home/notes.md",
        ] {
            for tool in ["Bash", "PowerShell"] {
                assert_eq!(run(tool, cmd), Some(REFUSAL), "{tool} {cmd}");
            }
        }
        for cmd in [
            "cat notes.md",
            "cat notes.md 2>&1",
            "cat notes.md 2>/dev/null",
            "Get-Content notes.md",
            "grep -n fact notes.md",
            "grep -n move notes.md",
            "grep -w rm notes.md",
            "sed -n 1,5p notes.md",
            "cat notes.md | node script.js",
            "ls",
            "echo hi > other.md",
            "echo a>b > docs/notes.md",
            "rm docs/notes.md",
            "rm C:/proj/notes.md",
            "mv notes.md.bak old.md",
            "cp notes.md backup.md",
            "python tool.py docs/notes.md",
            "node a.js my_notes.md",
            "sudo cat notes.md",
        ] {
            assert_eq!(run("Bash", cmd), None, "{cmd}");
        }
        assert_eq!(refusal(&h, "Bash", &json!({})), None);
    }

    #[test]
    fn a_link_to_the_notes_file_is_followed() {
        let dir = tempfile::tempdir().unwrap();
        let notes = dir.path().join("notes.md");
        std::fs::write(&notes, "x").unwrap();
        let link = dir.path().join("alias.md");
        #[cfg(unix)]
        let made = std::os::unix::fs::symlink(&notes, &link).is_ok();
        #[cfg(windows)]
        let made = std::os::windows::fs::symlink_file(&notes, &link).is_ok();
        if !made {
            // Creating a link needs a privilege some Windows accounts lack.
            return;
        }
        assert_eq!(refusal(dir.path(), "Write", &json!({"file_path": link.to_string_lossy()})), Some(REFUSAL));
    }
}
