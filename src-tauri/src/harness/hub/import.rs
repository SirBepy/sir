//! The hook importer (design.md section 8): reads the `hooks` key of a Claude `settings.json`
//! and the hooks folder it points at, and produces a [`HubChange`]. Read-only on the sources.
//!
//! Scripts are copied byte-for-byte and never rewritten (44 of Joe's hooks hardcode `~/.claude`,
//! and a rewritten guard is a guard nobody tested). Only the COMMAND text is rewritten, from
//! an absolute path into Joe's hooks folder to `{{HUB}}/hooks/scripts/...`, so one entry fits
//! every machine.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::Value;

use super::builtin;
use super::catalog::classify;
use super::dispatcher;
use super::entry::{HookEntry, Need, Os, Unsupported, CLAUDE};
use super::store::{sha256_hex, HubChange, HubConfig, Script};
use super::tokens::slashes;

/// Claude's default for a command hook that names no timeout.
const DEFAULT_TIMEOUT_S: u64 = 60;
const SCRIPT_EXTENSIONS: [&str; 3] = ["py", "sh", "ps1"];
/// A hooks folder bigger than this is refused past the cap and listed (design.md section 5).
const SIZE_CAP: u64 = 25 * 1024 * 1024;
const SKIP_DIRS: [&str; 3] = ["__pycache__", "node_modules", ".git"];
const SKIP_EXTENSIONS: [&str; 6] = ["pyc", "pyo", "pem", "key", "p12", "pfx"];

/// Where a settings file and its hooks came from.
pub struct Sources<'a> {
    /// The folder that holds `settings.json`; its `hooks/` is a hooks folder too.
    pub dir: &'a Path,
    pub home: &'a Path,
}

/// What an import found, for the report Joe reads.
#[derive(Debug, Default)]
pub struct ImportReport {
    pub hooks: usize,
    pub files_copied: usize,
    pub bytes_copied: u64,
    /// Hooks the catalog does not know: Claude only until widened.
    pub unreviewed: Vec<String>,
    /// Commands that name a path the importer left as written (not in a hooks folder it could read).
    pub left_as_written: Vec<String>,
    /// Files not copied, with the reason.
    pub skipped: Vec<String>,
}

pub struct Import {
    pub change: HubChange,
    pub report: ImportReport,
}

/// Every command hook of `settings`, in file order, as hub entries with the scripts they run.
pub fn import_settings(settings: &Value, src: &Sources) -> Import {
    let mut report = ImportReport::default();
    let mut hooks_dirs: BTreeSet<PathBuf> = BTreeSet::new();
    let mut entries = Vec::new();
    if let Some(events) = settings.get("hooks").and_then(Value::as_object) {
        for (event, groups) in events {
            for group in groups.as_array().into_iter().flatten() {
                let matcher = group.get("matcher").and_then(Value::as_str).map(str::to_string).filter(|m| !m.is_empty());
                for hook in group.get("hooks").and_then(Value::as_array).into_iter().flatten() {
                    if hook.get("type").and_then(Value::as_str) != Some("command") {
                        continue;
                    }
                    let Some(command) = hook.get("command").and_then(Value::as_str) else { continue };
                    let timeout_s = hook.get("timeout").and_then(Value::as_u64).unwrap_or(DEFAULT_TIMEOUT_S);
                    let (rewritten, dirs) = rewrite_command(command, src);
                    if rewritten == command && script_path(command).is_some() {
                        report.left_as_written.push(command.to_string());
                    }
                    match expand_dispatcher(command, &rewritten, &dirs) {
                        // Each guard is the entry settings.json listed before the dispatcher: its
                        // own matcher, the dispatcher's timeout. The dispatcher group's matcher is
                        // only a prefilter, the union of its guards' matchers, which dispatch.py
                        // checks again one by one, so a guard's own matcher alone decides.
                        Some(guards) => {
                            for g in guards {
                                let command = format!("{{{{PY}}}} \"{{{{HUB}}}}/hooks/scripts/{}\"", g.file);
                                entries.push(entry_of(event, g.matcher, &g.file, &command, timeout_s, &mut report));
                            }
                        }
                        None => entries.push(entry_of(event, matcher.clone(), command, &rewritten, timeout_s, &mut report)),
                    }
                    hooks_dirs.extend(dirs);
                }
            }
        }
    }
    report.hooks = entries.len();

    let mut scripts = Vec::new();
    let mut base = BTreeMap::new();
    let mut total = 0u64;
    for dir in &hooks_dirs {
        copy_tree(dir, dir, &mut scripts, &mut base, &mut total, &mut report);
    }
    report.files_copied = scripts.len();
    report.bytes_copied = total;

    // The shim's own `no-push`, which Claude's list does not carry.
    let (entry, script) = builtin::no_push();
    entries.push(entry);
    scripts.retain(|s| s.rel != script.rel);
    scripts.push(script);

    let config = HubConfig { providers: vec![CLAUDE.to_string(), super::entry::ANTIGRAVITY.to_string()], imported_from: slashes(&src.dir.to_string_lossy()), ..HubConfig::default() };
    Import { change: HubChange { config: Some(config), hooks: Some(entries), scripts, base: Some(base), generated: Vec::new() }, report }
}

fn entry_of(event: &str, matcher: Option<String>, original: &str, command: &str, timeout_s: u64, report: &mut ImportReport) -> HookEntry {
    let stem = stem_of(original);
    let class = classify(&stem, event);
    let reviewed = class.is_some();
    if !reviewed {
        report.unreviewed.push(format!("{stem} ({event})"));
    }
    let lower = original.to_ascii_lowercase();
    let os = if lower.contains(".ps1") || lower.contains("powershell") { vec![Os::Windows] } else { Vec::new() };
    HookEntry {
        id: stem,
        event: event.to_string(),
        matcher,
        command: command.to_string(),
        timeout_s,
        os,
        needs: class.as_ref().map_or_else(Vec::new, |c| c.needs.to_vec()),
        unsupported: class.as_ref().map_or(Unsupported::Skip, |c| c.unsupported),
        remedy: class.as_ref().and_then(|c| c.remedy).map(str::to_string),
        applies_to: if reviewed { Vec::new() } else { vec![CLAUDE.to_string()] },
        exclude: Vec::new(),
        degraded: class.as_ref().and_then(|c| c.degraded).map(str::to_string),
    }
}

/// `python "C:\...\.claude\hooks\x.py"` becomes `{{PY}} "{{HUB}}/hooks/scripts/x.py"`. Returns the
/// hooks folders the command named, when they exist and are Claude's own.
fn rewrite_command(command: &str, src: &Sources) -> (String, Vec<PathBuf>) {
    let mut dirs = Vec::new();
    let out = HOOKS_PATH
        .replace_all(command, |c: &Captures| {
            let root = expand(&c["root"], src.home);
            if is_claude_hooks_dir(&root, src) {
                dirs.push(root);
                let path = format!("{{{{HUB}}}}/hooks/scripts/{}", slashes(&c["rest"]));
                // The hub folder may hold a space: a path Joe wrote unquoted (his own had none) is quoted.
                let start = c.get(0).map_or(0, |m| m.start());
                if command[..start].ends_with(['"', '\'']) { path } else { format!("\"{path}\"") }
            } else {
                c[0].to_string()
            }
        })
        .into_owned();
    let out = match out.split_once(' ') {
        Some((first, rest)) if matches!(first, "python" | "python3" | "py") => format!("{{{{PY}}}} {rest}"),
        _ => out,
    };
    // Only a launcher in a hooks folder the hub copies is unwrapped, so its script is there too.
    let out = if dirs.is_empty() { out } else { dispatcher::unwrap_run_sh(&out).unwrap_or(out) };
    (out, dirs)
}

/// The guards a `hooks/dispatch.py <event>` command runs, read from the copy of `dispatch.py` in
/// the hooks folder the command named. `None` for any other command, or a dispatcher whose table
/// cannot be read, which then stays one entry.
fn expand_dispatcher(original: &str, rewritten: &str, dirs: &[PathBuf]) -> Option<Vec<dispatcher::Guard>> {
    let event = dispatcher::dispatched_event(original)?;
    // Unwrapped by `rewrite_command`, so the script is `dispatch.py` straight under the hooks folder.
    if !rewritten.contains("{{HUB}}/hooks/scripts/dispatch.py\"") {
        return None;
    }
    let text = dirs.iter().find_map(|d| std::fs::read_to_string(d.join("dispatch.py")).ok())?;
    dispatcher::guards(&text, event)
}

/// An absolute (or `~`, `$HOME`, `%USERPROFILE%`) path up to a `hooks` folder, and the rest of that token.
static HOOKS_PATH: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)(?P<root>(?:~|\$\{?HOME\}?|%USERPROFILE%|[A-Za-z]:|/)[^"'\s]*?[\\/]hooks[\\/])(?P<rest>[^"'\s]*)"#).expect("static regex")
});

fn expand(root: &str, home: &Path) -> PathBuf {
    let h = home.to_string_lossy();
    // Only a leading token is the home folder: a `~` inside a path is a real character (a Windows 8.3 short name such as
    // `RUNNER~1`, which the CI temp folder has), and a replace over the whole string would corrupt it.
    for token in ["$HOME", "${HOME}", "%USERPROFILE%", "~"] {
        if let Some(rest) = root.strip_prefix(token) {
            return PathBuf::from(format!("{h}{rest}"));
        }
    }
    PathBuf::from(root)
}

/// Only Claude's own hooks folders are imported: the settings folder's, or one under a `.claude*` dir.
fn is_claude_hooks_dir(dir: &Path, src: &Sources) -> bool {
    if !dir.is_dir() {
        return false;
    }
    let same = |a: &Path, b: &Path| a.canonicalize().ok().zip(b.canonicalize().ok()).is_some_and(|(x, y)| x == y);
    if same(dir, &src.dir.join("hooks")) {
        return true;
    }
    dir.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()).is_some_and(|n| n.starts_with(".claude"))
}

fn copy_tree(root: &Path, dir: &Path, out: &mut Vec<Script>, base: &mut BTreeMap<String, String>, total: &mut u64, report: &mut ImportReport) {
    let Ok(read) = std::fs::read_dir(dir) else { return };
    let mut items: Vec<_> = read.flatten().collect();
    items.sort_by_key(|e| e.file_name());
    for item in items {
        let path = item.path();
        let name = item.file_name().to_string_lossy().into_owned();
        let rel = slashes(&path.strip_prefix(root).unwrap_or(&path).to_string_lossy());
        // Dot entries are state (`.push-ok`, session markers, caches), never scripts.
        if name.starts_with('.') || SKIP_DIRS.contains(&name.as_str()) {
            continue;
        }
        let Ok(kind) = item.file_type() else { continue };
        // A link could point at a key file elsewhere, and `fs::read` follows it.
        if kind.is_symlink() {
            report.skipped.push(format!("{rel}: a symbolic link"));
            continue;
        }
        if kind.is_dir() {
            copy_tree(root, &path, out, base, total, report);
            continue;
        }
        let ext = path.extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase).unwrap_or_default();
        if SKIP_EXTENSIONS.contains(&ext.as_str()) || name.to_ascii_lowercase().contains("credential") {
            report.skipped.push(format!("{rel}: compiled or credential-like file"));
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            report.skipped.push(format!("{rel}: unreadable"));
            continue;
        };
        if *total + bytes.len() as u64 > SIZE_CAP {
            report.skipped.push(format!("{rel}: over the {} MB import cap", SIZE_CAP / (1024 * 1024)));
            continue;
        }
        *total += bytes.len() as u64;
        base.insert(rel.clone(), sha256_hex(&bytes));
        out.push(Script { rel, bytes });
    }
}

/// The script's file stem; `daemon-curl` for a call to the daemon's own hook route;
/// else the command's first word. The `run.sh` launcher is not the script: the one it runs is.
pub fn stem_of(command: &str) -> String {
    if command.contains("curl") && command.contains("/hooks/") {
        return "daemon-curl".to_string();
    }
    let mut scripts = script_paths(command).peekable();
    let first = scripts.peek().cloned();
    let script = scripts.find(|p| p.file_name().and_then(|n| n.to_str()) != Some("run.sh")).or(first);
    match script {
        Some(p) => p.file_stem().and_then(|s| s.to_str()).unwrap_or("hook").to_string(),
        None => command.split_whitespace().next().unwrap_or("hook").to_string(),
    }
}

/// The script file a command runs: the first whitespace-separated token, quotes
/// removed, that ends in a script extension.
pub fn script_path(command: &str) -> Option<PathBuf> {
    script_paths(command).next()
}

/// Every token of `command`, quotes removed, that ends in a script extension, in order.
fn script_paths(command: &str) -> impl Iterator<Item = PathBuf> + '_ {
    // A quoted path may hold spaces, so split on quotes first and then on spaces.
    let tokens = command.split('"').enumerate().flat_map(|(i, part)| {
        if i % 2 == 1 {
            vec![part.to_string()]
        } else {
            part.split_whitespace().map(str::to_string).collect()
        }
    });
    tokens.filter_map(|token| {
        let token = token.trim_matches('\'').to_string();
        let ext = Path::new(&token).extension().and_then(|e| e.to_str()).map(str::to_ascii_lowercase);
        ext.as_deref().is_some_and(|e| SCRIPT_EXTENSIONS.contains(&e)).then(|| PathBuf::from(token))
    })
}

/// Adds `ScriptMissing` to an entry whose resolved command names a script that is not a file here.
pub fn with_script_check(mut e: HookEntry, resolved: &str) -> HookEntry {
    if script_path(resolved).is_some_and(|p| !p.is_file()) && !e.needs.contains(&Need::ScriptMissing) {
        e.needs.push(Need::ScriptMissing);
    }
    e
}
