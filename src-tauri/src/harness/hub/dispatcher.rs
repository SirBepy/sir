//! Joe's hook launchers, read so the hub holds his guards one by one. `~/.claude` routes every
//! hook through `hooks/run.sh <path from ~/.claude>` (2026-12-24, so macOS finds `python3`) and,
//! since 2026-12-26, runs the Python guards of PreToolUse, PostToolUse and Stop through ONE
//! `hooks/dispatch.py <event>` entry whose `GUARDS` table names each guard and its matcher. Read
//! whole, that entry is one unknown script: the catalog classifies by guard stem, so a Google or
//! Codex chat ran none of them (pc-2066). The importer unwraps `run.sh` and expands the
//! dispatcher into the entries settings.json used to list.

use std::path::Path;
use std::sync::LazyLock;

use regex::Regex;

/// The launcher, as the importer has rewritten it: `bash "{{HUB}}/hooks/scripts/run.sh" hooks/<rest>`.
/// Only a path under `hooks/` is in the folder the hub copies; any other stays as written.
static RUN_SH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"^bash\s+"\{\{HUB\}\}/hooks/scripts/run\.sh"\s+hooks/(?P<rest>[^"'\s]+)(?P<args>.*)$"#).expect("static regex")
});

/// `bash "{{HUB}}/hooks/scripts/run.sh" hooks/x.py --a` as the call run.sh would make,
/// `{{PY}} "{{HUB}}/hooks/scripts/x.py" --a`. run.sh finds the script from its own folder's parent,
/// which in the hub is `hooks/`, not the `~/.claude` it was written for, so left wrapped it exits 0
/// on a missing file and the guard never runs. `None` for any other command or an extension run.sh
/// does not run.
pub fn unwrap_run_sh(command: &str) -> Option<String> {
    let c = RUN_SH.captures(command.trim())?;
    let (rest, args) = (&c["rest"], &c["args"]);
    // `hooks/../x.py` would name a file outside the hub's scripts folder.
    if rest.split(['/', '\\']).any(|seg| seg == "..") {
        return None;
    }
    let path = format!("\"{{{{HUB}}}}/hooks/scripts/{rest}\"");
    let ext = Path::new(rest).extension()?.to_str()?.to_ascii_lowercase();
    let call = match ext.as_str() {
        "py" => format!("{{{{PY}}}} {path}"),
        "sh" => format!("bash {path}"),
        "mjs" => format!("node {path}"),
        "ps1" => format!("powershell -NoProfile -ExecutionPolicy Bypass -File {path}"),
        _ => return None,
    };
    Some(format!("{call}{args}"))
}

/// One guard the dispatcher runs on an event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Guard {
    /// The guard's own matcher as `GUARDS` writes it; `None` matches every call.
    pub matcher: Option<String>,
    /// The guard's file, relative to the hooks folder (`em-dash-guard.py`).
    pub file: String,
}

/// The event a command dispatches, when it is `.../dispatch.py <event>`.
pub fn dispatched_event(command: &str) -> Option<&str> {
    let at = command.find("dispatch.py")? + "dispatch.py".len();
    let rest = command[at..].trim_start_matches(['"', '\'']);
    rest.split_whitespace().next()
}

/// The guards `dispatch.py`'s `GUARDS` table lists for `event`, in its order. `None` when the
/// table or the event is not found, names no guard, or holds a `.py` name no row parsed, so the
/// caller keeps the dispatcher whole (one unreviewed, Claude-only entry) rather than dropping a
/// guard without a word.
pub fn guards(dispatch_py: &str, event: &str) -> Option<Vec<Guard>> {
    let table = &dispatch_py[dispatch_py.find("GUARDS = {")?..];
    // The table ends at the first line that is only its closing brace.
    let table = &table[..table.find("\n}").unwrap_or(table.len())];
    // A commented-out row is not a guard. No matcher in the table holds a `#`.
    let table: String = table.lines().map(|l| l.split('#').next().unwrap_or("")).collect::<Vec<_>>().join("\n");
    let table = table.as_str();
    let headers: Vec<_> = EVENT.captures_iter(table).collect();
    let i = headers.iter().position(|h| &h["event"] == event)?;
    let start = headers[i].get(0)?.end();
    let end = headers.get(i + 1).and_then(|h| h.get(0)).map_or(table.len(), |m| m.start());
    let rows = &table[start..end];
    let out: Vec<Guard> = ROW
        .captures_iter(rows)
        .map(|r| Guard {
            matcher: (&r["matcher"] != "None").then(|| {
                // Adjacent string literals are one string to Python.
                STRING.captures_iter(&r["matcher"]).map(|s| s["s"].replace("\\\\", "\\")).collect::<String>()
            }),
            file: r["file"].to_string(),
        })
        .collect();
    // Every guard file the event names must be in a parsed row: a row this reader cannot parse
    // (a matcher built with `+`, a three-part tuple, a single-quoted name) would otherwise vanish
    // from the hub. Counted in either quote style, since Python takes both and `ROW` only one.
    let named = NAMED_PY.find_iter(rows).count();
    (!out.is_empty() && out.len() == named).then_some(out)
}

static NAMED_PY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"["'][^"'\s]+\.py["']"#).expect("static regex"));
static EVENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""(?P<event>\w+)"\s*:\s*\["#).expect("static regex"));
static ROW: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"\(\s*(?P<matcher>None|(?:"(?:[^"\\]|\\.)*"\s*)+),\s*"(?P<file>[\w.-]+\.py)"\s*,?\s*\)"#).expect("static regex")
});
static STRING: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#""(?P<s>(?:[^"\\]|\\.)*)""#).expect("static regex"));

#[cfg(test)]
mod tests {
    use super::*;

    /// The shape of Joe's `~/.claude/hooks/dispatch.py` table on 2026-12-26: a regex, a name list,
    /// a matcher split over two string literals, a comment, and `None` for Stop.
    const DISPATCH_PY: &str = r#"
GUARDS = {
    "PreToolUse": [
        ("^mcp__shortcut__stories-(update|add-task"
         "|upload-file)$", "shortcut-mutation-guard.py"),
        ("Bash|PowerShell", "shell-content-write-guard.py"),
        ("^(AskUserQuestion|([A-Za-z0-9_]+__)?(send_message|ask_user_question))$",
         "em-dash-guard.py"),
    ],
    "PostToolUse": [
        ("Edit|Write|MultiEdit|NotebookEdit", "testing-floor-flag.py"),
    ],
    # Stop payloads carry no tool_name: None matches every call.
    "Stop": [
        (None, "em-dash-guard.py"),
        (None, "send-message-stop-guard.py"),
    ],
}

_NAME_LIST_RE = re.compile(r"[A-Za-z0-9_|]+")
"#;

    #[test]
    fn the_guards_of_each_event_are_read_with_their_own_matchers() {
        let pre = guards(DISPATCH_PY, "PreToolUse").unwrap();
        assert_eq!(pre.iter().map(|g| g.file.as_str()).collect::<Vec<_>>(), ["shortcut-mutation-guard.py", "shell-content-write-guard.py", "em-dash-guard.py"]);
        assert_eq!(pre[0].matcher.as_deref(), Some("^mcp__shortcut__stories-(update|add-task|upload-file)$"), "split literals join");
        assert_eq!(pre[1].matcher.as_deref(), Some("Bash|PowerShell"));
        let stop = guards(DISPATCH_PY, "Stop").unwrap();
        assert_eq!(stop, vec![Guard { matcher: None, file: "em-dash-guard.py".into() }, Guard { matcher: None, file: "send-message-stop-guard.py".into() }]);
        assert_eq!(guards(DISPATCH_PY, "PostToolUse").unwrap().len(), 1);
        assert_eq!(guards(DISPATCH_PY, "SessionStart"), None, "an event the table lacks");
        assert_eq!(guards("print('no table')", "Stop"), None);
    }

    #[test]
    fn a_commented_row_is_skipped_and_an_unparsed_row_keeps_the_dispatcher_whole() {
        let commented = "GUARDS = {\n    \"Stop\": [\n        # (None, \"old-guard.py\"),\n        (None, \"em-dash-guard.py\"),\n    ],\n}\n";
        assert_eq!(guards(commented, "Stop"), Some(vec![Guard { matcher: None, file: "em-dash-guard.py".into() }]));
        let built = "GUARDS = {\n    \"PreToolUse\": [\n        (\"Bash\", \"a-guard.py\"),\n        (\"Bash|\" + EXTRA, \"b-guard.py\"),\n    ],\n}\n";
        assert_eq!(guards(built, "PreToolUse"), None, "b-guard's row does not parse, so no guard list stands in for the dispatcher");
        let mixed = "GUARDS = {\n    \"PreToolUse\": [\n        (\"Bash\", \"a-guard.py\"),\n        ('Bash', 'b-guard.py'),\n    ],\n}\n";
        assert_eq!(guards(mixed, "PreToolUse"), None, "a single-quoted name counts too, so b-guard never drops silently");
        let nested = "GUARDS = {\n    \"PreToolUse\": [\n        (\"Bash\", \"a-guard.py\"),\n        (\"Bash\", \"sub/b.py\"),\n    ],\n}\n";
        assert_eq!(guards(nested, "PreToolUse"), None, "a name with a folder in it counts too, so sub/b.py never drops silently");
    }

    #[test]
    fn a_run_sh_path_that_climbs_out_of_hooks_is_left_as_written() {
        let w = |rest: &str| format!("bash \"{{{{HUB}}}}/hooks/scripts/run.sh\" {rest}");
        assert_eq!(unwrap_run_sh(&w("hooks/../x.py")), None);
        assert_eq!(unwrap_run_sh(&w("hooks/a/../../x.py")), None);
        assert_eq!(unwrap_run_sh(&w("hooks/a..b.py")).as_deref(), Some("{{PY}} \"{{HUB}}/hooks/scripts/a..b.py\""), "dots inside a name are fine");
    }

    #[test]
    fn run_sh_is_unwrapped_into_the_call_it_makes() {
        let w = |rest: &str| format!("bash \"{{{{HUB}}}}/hooks/scripts/run.sh\" {rest}");
        assert_eq!(unwrap_run_sh(&w("hooks/x.py")).as_deref(), Some("{{PY}} \"{{HUB}}/hooks/scripts/x.py\""));
        assert_eq!(unwrap_run_sh(&w("hooks/dispatch.py Stop")).as_deref(), Some("{{PY}} \"{{HUB}}/hooks/scripts/dispatch.py\" Stop"));
        assert_eq!(unwrap_run_sh(&w("hooks/gh-account-switch.sh")).as_deref(), Some("bash \"{{HUB}}/hooks/scripts/gh-account-switch.sh\""));
        assert_eq!(unwrap_run_sh(&w("aiusage-hook.ps1 notify")), None, "a script outside hooks/ is not in the hub");
        assert_eq!(unwrap_run_sh("{{PY}} \"{{HUB}}/hooks/scripts/x.py\""), None);
        assert_eq!(dispatched_event("bash \"$HOME/.claude/hooks/run.sh\" hooks/dispatch.py PreToolUse"), Some("PreToolUse"));
        assert_eq!(dispatched_event("python x.py"), None);
    }
}
