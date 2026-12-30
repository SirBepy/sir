//! Round H1, the hub: tokens, the file store, the capability match, the importer and the
//! Claude writer's replay. Every fixture is a temp folder; nothing reads Joe's real `~/.claude`.
//! Declared in `mod.rs`.

use std::path::Path;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::claude_writer::{flatten, render_hooks};
use super::entry::{ANTIGRAVITY, CLAUDE};
use super::import::{import_settings, Sources};
use super::store::{rename_retrying, sha256_hex, HubConfig, Script};
use super::{open_or_import, Block, FileStore, HookEntry, HooksState, HubChange, HubStore, Need, Os, Provides, Tokens, Unsupported};

fn fwd(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/")
}

/// A machine: a settings folder with a `hooks/` folder in it, a home, and a hub.
struct Fixture {
    cfg: TempDir,
    home: TempDir,
    hub: TempDir,
}

impl Fixture {
    fn new() -> Fixture {
        let f = Fixture { cfg: tempfile::tempdir().unwrap(), home: tempfile::tempdir().unwrap(), hub: tempfile::tempdir().unwrap() };
        std::fs::create_dir_all(f.hooks()).unwrap();
        f
    }

    fn hooks(&self) -> std::path::PathBuf {
        self.cfg.path().join("hooks")
    }

    fn file(&self, rel: &str, bytes: &[u8]) {
        let p = self.hooks().join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, bytes).unwrap();
    }

    fn sources(&self) -> Sources<'_> {
        Sources { dir: self.cfg.path(), home: self.home.path() }
    }

    fn store(&self) -> FileStore {
        FileStore::new(self.hub.path())
    }

    fn tokens(&self) -> Tokens {
        Tokens::new(&self.store().hub_ref(), "/skills", CLAUDE)
    }
}

fn settings(hooks: &[(&str, Option<&str>, &str, u64)]) -> Value {
    let mut events = serde_json::Map::new();
    for (event, matcher, command, timeout) in hooks {
        let mut group = json!({"hooks": [{"type": "command", "command": command, "timeout": timeout}]});
        if let Some(m) = matcher {
            group["matcher"] = json!(m);
        }
        events.entry(event.to_string()).or_insert_with(|| json!([])).as_array_mut().unwrap().push(group);
    }
    json!({"hooks": events})
}

fn entry(id: &str) -> HookEntry {
    HookEntry {
        id: id.into(),
        event: "PreToolUse".into(),
        matcher: None,
        command: "true".into(),
        timeout_s: 5,
        os: vec![],
        needs: vec![],
        unsupported: Unsupported::Warn,
        remedy: None,
        applies_to: vec![],
        exclude: vec![],
        degraded: None,
    }
}

// ---- tokens ------------------------------------------------------------------------------------

#[test]
fn tokens_resolve_the_hub_python_skills_and_a_skill_per_provider_and_leave_the_rest() {
    let claude = Tokens::new("C:\\hub", "C:\\s", CLAUDE);
    assert_eq!(claude.resolve("{{PY}} \"{{HUB}}/hooks/scripts/a.py\" {{SKILLS}}/x"), format!("{} \"C:/hub/hooks/scripts/a.py\" C:/s/x", claude.py));
    assert_eq!(claude.resolve("use {{skill:commit}}"), "use /commit");
    let other = Tokens::new("/h", "/s", ANTIGRAVITY);
    assert_eq!(other.resolve("use {{skill:commit}}"), "use the commit skill (read /s/commit/SKILL.md)");
    assert_eq!(other.resolve("{{nope}} {{ and {{HUB"), "{{nope}} {{ and {{HUB", "an unknown or unclosed token is left exactly as written");
    assert_eq!(other.resolve("no tokens, C:\\a\\b"), "no tokens, C:\\a\\b", "backslashes outside a token are never touched");
}

// ---- the store ---------------------------------------------------------------------------------

#[test]
fn the_store_round_trips_hooks_scripts_and_the_import_base_and_the_revision_follows_them() {
    let f = Fixture::new();
    let store = f.store();
    assert_eq!(store.load().hooks_state, HooksState::Missing);
    let r0 = store.revision();
    let mut e = entry("a");
    e.needs = vec![Need::ClaudeHome, Need::AgentTool];
    e.os = vec![Os::Windows];
    e.applies_to = vec![CLAUDE.into()];
    let change = HubChange {
        hooks: Some(vec![e]),
        scripts: vec![Script { rel: "sub/a.py".into(), bytes: vec![0, 159, 255, 10] }],
        base: Some([("a.py".to_string(), "abc".to_string())].into()),
        ..HubChange::default()
    };
    store.save(&change).unwrap();
    let hub = store.load();
    assert_eq!(hub.hooks_state, HooksState::Present);
    assert_eq!((hub.hooks[0].needs.clone(), hub.hooks[0].os.clone(), hub.hooks[0].applies_to.clone()), (vec![Need::ClaudeHome, Need::AgentTool], vec![Os::Windows], vec![CLAUDE.to_string()]));
    assert_eq!(hub.base["a.py"], "abc");
    assert_eq!(std::fs::read(f.hub.path().join("hooks/scripts/sub/a.py")).unwrap(), vec![0, 159, 255, 10], "bytes are stored as they are");
    assert_ne!(store.revision(), r0);
    assert_eq!(store.load().config.version, 1, "a first save writes hub.json");
    assert_eq!(store.revision(), store.revision(), "the revision is stable while nothing changes");
}

#[test]
fn every_field_of_a_stored_hub_has_a_default_so_an_older_file_still_loads() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.hub.path().join("hooks")).unwrap();
    std::fs::write(f.hub.path().join("hub.json"), "{}").unwrap();
    std::fs::write(f.hub.path().join("hooks/hooks.json"), r#"{"hooks":[{"id":"x","event":"Stop","command":"true"}]}"#).unwrap();
    let hub = f.store().load();
    assert_eq!(hub.hooks_state, HooksState::Present);
    let e = &hub.hooks[0];
    assert_eq!((e.timeout_s, e.unsupported, e.needs.len(), e.applies_to.len(), e.os.len()), (60, Unsupported::Warn, 0, 0, 0));
    let _ = HubConfig::default();
}

#[test]
fn an_unreadable_hook_list_is_kept_as_bad_and_never_read_as_an_empty_list() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.hub.path().join("hooks")).unwrap();
    let path = f.hub.path().join("hooks/hooks.json");
    std::fs::write(&path, "{ not json").unwrap();
    let hub = f.store().load();
    assert_eq!(hub.hooks_state, HooksState::Unreadable, "not Missing and not Present: nothing may treat it as an empty list");
    assert_eq!(std::fs::read_to_string(f.hub.path().join("hooks/hooks.json.bad")).unwrap(), "{ not json");
    std::fs::write(&path, "{ not json, a different break").unwrap();
    let _ = f.store().load();
    assert!(f.hub.path().join("hooks/hooks.json.bad.1").is_file(), "an earlier .bad copy is never overwritten");
    assert_eq!(std::fs::read_to_string(f.hub.path().join("hooks/hooks.json.bad")).unwrap(), "{ not json");
}

#[test]
fn the_store_refuses_a_path_that_leaves_the_hub() {
    let f = Fixture::new();
    for rel in ["../x.py", "/abs.py", "a/../../b", ""] {
        let change = HubChange { scripts: vec![Script { rel: rel.into(), bytes: vec![] }], ..HubChange::default() };
        assert!(f.store().save(&change).is_err(), "{rel:?}");
    }
    let change = HubChange { generated: vec![("../NOT.md".into(), String::new())], ..HubChange::default() };
    assert!(f.store().save(&change).is_err());
    assert!(!f.hub.path().parent().unwrap().join("x.py").exists());
}

// ---- the capability match ----------------------------------------------------------------------

#[test]
fn an_entry_runs_when_its_needs_are_a_subset_of_what_the_chat_provides() {
    let with_home = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(with_home.path().join(".claude")).unwrap();
    let without = tempfile::tempdir().unwrap();
    let harness = Provides::harness(with_home.path());
    let bare = Provides::harness(without.path());

    let mut e = entry("g");
    assert!(e.runs_on(&harness) && e.runs_on(&bare), "a hook with no needs runs everywhere");
    e.needs = vec![Need::ClaudeHome];
    assert!(e.runs_on(&harness) && !e.runs_on(&bare));
    assert_eq!(e.blocks(&bare), vec![Block::Need(Need::ClaudeHome)]);
    e.needs = vec![Need::ClaudeHome, Need::AgentTool];
    assert_eq!(e.blocks(&harness), vec![Block::Need(Need::AgentTool)], "one unmet need is enough");
    assert!(e.runs_on(&Provides::claude()));
}

#[test]
fn applies_to_and_exclude_and_os_limit_an_entry_whatever_its_needs_say() {
    let home = tempfile::tempdir().unwrap();
    let harness = Provides::harness(home.path());
    let mut e = entry("g");
    e.applies_to = vec![CLAUDE.into()];
    assert_eq!(e.blocks(&harness), vec![Block::NotForProvider]);
    assert!(e.runs_on(&Provides::claude()));
    e.applies_to = vec![ANTIGRAVITY.into()];
    assert!(e.runs_on(&harness) && !e.runs_on(&Provides::claude()));
    e.applies_to.clear();
    e.exclude = vec![ANTIGRAVITY.into()];
    assert_eq!(e.blocks(&harness), vec![Block::NotForProvider]);
    assert!(e.runs_on(&Provides::claude()));
    e.exclude.clear();
    e.os = vec![if cfg!(windows) { Os::Posix } else { Os::Windows }];
    assert_eq!(e.blocks(&harness), vec![Block::Os], "an entry for the other OS does not run here");
    e.os = vec![Os::current()];
    assert!(e.runs_on(&harness));
}

// ---- the importer ------------------------------------------------------------------------------

#[test]
fn the_importer_rewrites_the_command_and_copies_the_hooks_folder_byte_for_byte() {
    let f = Fixture::new();
    // Bytes that a text rewrite would corrupt: a CRLF file, a non UTF-8 byte, a literal ~/.claude.
    let guard: &[u8] = b"#!/usr/bin/env python\r\nHOME = '~/.claude'\r\n\xff\xfe";
    f.file("em-dash-guard.py", guard);
    f.file("_hooklib.py", b"import json\n");
    f.file("secret-patterns.txt", b"AKIA\n");
    f.file("sub/inner.py", b"x = 1\n");
    f.file("__pycache__/em-dash-guard.cpython-313.pyc", b"\x00\x01");
    f.file("old.pyc", b"\x00");
    f.file(".push-ok", b"state");
    f.file("credentials.json", b"{}");
    let dir = f.hooks();
    let native = dir.join("em-dash-guard.py").to_string_lossy().into_owned();
    let slash = fwd(&dir.join("sub/inner.py"));
    let s = settings(&[
        ("PreToolUse", Some("Write|Edit"), &format!("python \"{native}\""), 10),
        ("Stop", None, &format!("python3 \"{slash}\" --flag"), 20),
    ]);
    let out = import_settings(&s, &f.sources());
    let hooks = out.change.hooks.as_ref().unwrap();
    let hooks: Vec<&HookEntry> = ["em-dash-guard", "inner"].iter().map(|id| hooks.iter().find(|e| e.id == *id).unwrap()).collect();
    assert_eq!(hooks[0].command, "{{PY}} \"{{HUB}}/hooks/scripts/em-dash-guard.py\"", "the path is a token and the interpreter is {{{{PY}}}}");
    assert_eq!(hooks[1].command, "{{PY}} \"{{HUB}}/hooks/scripts/sub/inner.py\" --flag", "a forward slash path and a nested script too");
    assert_eq!((hooks[0].id.as_str(), hooks[0].matcher.as_deref(), hooks[0].timeout_s), ("em-dash-guard", Some("Write|Edit"), 10));

    let copied: Vec<&str> = out.change.scripts.iter().map(|s| s.rel.as_str()).collect();
    assert_eq!(copied, vec!["_hooklib.py", "em-dash-guard.py", "secret-patterns.txt", "sub/inner.py", "no-push.py"], "helpers travel, state, caches, compiled and credential files do not");
    let script = out.change.scripts.iter().find(|s| s.rel == "em-dash-guard.py").unwrap();
    assert_eq!(script.bytes, guard, "the script is not rewritten");
    let base = out.change.base.as_ref().unwrap();
    assert_eq!(base["em-dash-guard.py"], sha256_hex(guard));
    assert!(!base.contains_key("old.pyc") && !base.contains_key(".push-ok"));
    assert!(out.report.skipped.iter().any(|s| s.contains("credentials.json")) && out.report.skipped.iter().any(|s| s.contains("old.pyc")), "{:?}", out.report.skipped);
    assert_eq!((out.report.hooks, out.report.files_copied), (2, 4));
}

#[test]
fn a_home_relative_command_is_found_through_the_home_folder() {
    let f = Fixture::new();
    let claude = f.home.path().join(".claude");
    std::fs::create_dir_all(claude.join("hooks")).unwrap();
    std::fs::write(claude.join("hooks/x.sh"), "echo hi").unwrap();
    let elsewhere = tempfile::tempdir().unwrap();
    let s = settings(&[("SessionStart", None, "bash ~/.claude/hooks/x.sh", 5), ("SessionStart", None, "bash $HOME/.claude/hooks/x.sh", 5)]);
    let out = import_settings(&s, &Sources { dir: elsewhere.path(), home: f.home.path() });
    let hooks = out.change.hooks.unwrap();
    // Written unquoted, so quoted in the hub: a space in the hub folder must not split the path.
    assert_eq!(hooks[0].command, "bash \"{{HUB}}/hooks/scripts/x.sh\"");
    assert_eq!(hooks[1].command, "bash \"{{HUB}}/hooks/scripts/x.sh\"");
    assert!(out.change.scripts.iter().any(|s| s.rel == "x.sh"));
}

#[test]
fn a_tilde_inside_the_settings_path_is_not_read_as_the_home_token() {
    // A Windows 8.3 short name (`RUNNER~1`, the CI temp folder) holds a real `~`.
    let cfg = tempfile::Builder::new().prefix("SHORT~1-").tempdir().unwrap();
    let hooks = cfg.path().join("hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    std::fs::write(hooks.join("x.py"), "pass").unwrap();
    let home = tempfile::tempdir().unwrap();
    let command = format!("python \"{}\"", fwd(&hooks.join("x.py")));
    let out = import_settings(&settings(&[("PreToolUse", None, &command, 5)]), &Sources { dir: cfg.path(), home: home.path() });
    assert_eq!(out.change.hooks.unwrap()[0].command, "{{PY}} \"{{HUB}}/hooks/scripts/x.py\"");
    assert!(out.change.scripts.iter().any(|s| s.rel == "x.py"));
}

#[test]
fn a_command_outside_a_claude_hooks_folder_is_left_as_written_and_listed() {
    let f = Fixture::new();
    let other = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(other.path().join("hooks")).unwrap();
    std::fs::write(other.path().join("hooks/theirs.py"), "x").unwrap();
    let theirs = format!("python \"{}\"", fwd(&other.path().join("hooks/theirs.py")));
    let s = settings(&[("PreToolUse", None, &theirs, 5), ("PreToolUse", None, "echo not a script", 5)]);
    let out = import_settings(&s, &f.sources());
    let hooks = out.change.hooks.as_ref().unwrap();
    assert_eq!(hooks[0].command, theirs.replacen("python", "{{PY}}", 1), "only the interpreter is a token: a folder that is not Claude's is not imported");
    assert!(!out.change.scripts.iter().any(|s| s.rel == "theirs.py"));
    assert_eq!(out.report.left_as_written.len(), 0, "an interpreter rewrite is a change: only an untouched script path is listed");
}

#[test]
fn a_hook_nobody_reviewed_is_limited_to_claude_and_a_powershell_hook_to_windows() {
    let f = Fixture::new();
    f.file("brand-new-guard.py", b"");
    f.file("aiusage-hook.ps1", b"");
    f.file("commit-guard.py", b"");
    let d = f.hooks();
    let s = settings(&[
        ("PreToolUse", None, &format!("python \"{}\"", fwd(&d.join("brand-new-guard.py"))), 5),
        ("Notification", None, &format!("powershell -File \"{}\"", fwd(&d.join("aiusage-hook.ps1"))), 5),
        ("PreToolUse", None, &format!("python \"{}\"", fwd(&d.join("commit-guard.py"))), 5),
    ]);
    let out = import_settings(&s, &f.sources());
    let hooks = out.change.hooks.unwrap();
    let by = |id: &str| hooks.iter().find(|e| e.id == id).unwrap_or_else(|| panic!("no entry {id}"));
    assert_eq!((by("brand-new-guard").applies_to.clone(), by("brand-new-guard").unsupported), (vec![CLAUDE.to_string()], Unsupported::Skip));
    assert_eq!(by("aiusage-hook").os, vec![Os::Windows]);
    assert!(by("commit-guard").applies_to.is_empty() && by("commit-guard").remedy.is_some(), "a reviewed hook is for every provider and carries its remedy");
    assert_eq!(out.report.unreviewed, vec!["brand-new-guard (PreToolUse)".to_string()]);
    assert!(hooks.iter().any(|e| e.id == "no-push" && e.applies_to == vec![ANTIGRAVITY.to_string(), "codex".to_string()]), "no-push never reaches a Claude chat");
}

/// Joe's settings since 2026-12-26: every hook through `run.sh`, the Python guards of three events
/// behind one `dispatch.py <event>` each. Read as written, every entry was one unknown `run`
/// script, Claude only, so a Google or Codex chat enforced none of his guards (pc-2066).
#[test]
fn joes_run_sh_dispatcher_settings_import_as_named_classified_guards() {
    let f = Fixture::new();
    let hooks = f.home.path().join(".claude/hooks");
    std::fs::create_dir_all(&hooks).unwrap();
    let dispatch = r#"GUARDS = {
    "PreToolUse": [
        ("Bash|PowerShell", "shell-content-write-guard.py"),
        ("^(AskUserQuestion|([A-Za-z0-9_]+__)?(send_message|ask_user_question))$",
         "em-dash-guard.py"),
        ("Write", "brand-new-guard.py"),
    ],
    "Stop": [
        (None, "em-dash-guard.py"),
    ],
}
"#;
    for (name, body) in [("run.sh", "#!/usr/bin/env bash"), ("dispatch.py", dispatch), ("shell-content-write-guard.py", ""), ("em-dash-guard.py", ""), ("brand-new-guard.py", ""), ("precompact-backup.py", "")] {
        std::fs::write(hooks.join(name), body).unwrap();
    }
    let run = |rest: &str| format!("bash \"$HOME/.claude/hooks/run.sh\" {rest}");
    let elsewhere = tempfile::tempdir().unwrap();
    let s = settings(&[
        ("PreToolUse", Some("Bash|PowerShell|Write|.*send_message.*"), &run("hooks/dispatch.py PreToolUse"), 30),
        ("Stop", None, &run("hooks/dispatch.py Stop"), 40),
        ("PreCompact", None, &run("hooks/precompact-backup.py"), 5),
    ]);
    let out = import_settings(&s, &Sources { dir: elsewhere.path(), home: f.home.path() });
    let got = out.change.hooks.unwrap();
    let row = |e: &HookEntry| (e.id.clone(), e.event.clone(), e.matcher.clone(), e.command.clone(), e.timeout_s);
    let py = |n: &str| format!("{{{{PY}}}} \"{{{{HUB}}}}/hooks/scripts/{n}\"");
    assert_eq!(
        got.iter().filter(|e| e.id != "no-push").map(row).collect::<Vec<_>>(),
        vec![
            // Events in key order: the settings object is a sorted map.
            ("precompact-backup".into(), "PreCompact".into(), None, py("precompact-backup.py"), 5),
            ("shell-content-write-guard".into(), "PreToolUse".into(), Some("Bash|PowerShell".into()), py("shell-content-write-guard.py"), 30),
            ("em-dash-guard".into(), "PreToolUse".into(), Some("^(AskUserQuestion|([A-Za-z0-9_]+__)?(send_message|ask_user_question))$".into()), py("em-dash-guard.py"), 30),
            ("brand-new-guard".into(), "PreToolUse".into(), Some("Write".into()), py("brand-new-guard.py"), 30),
            ("em-dash-guard".into(), "Stop".into(), None, py("em-dash-guard.py"), 40),
        ],
        "each guard on its own matcher, run straight (run.sh in the hub would look in the wrong folder)"
    );
    let by = |id: &str, event: &str| got.iter().find(|e| e.id == id && e.event == event).unwrap();
    assert!(by("shell-content-write-guard", "PreToolUse").applies_to.is_empty() && by("em-dash-guard", "Stop").remedy.is_some(), "a reviewed guard runs for every provider");
    assert_eq!(by("brand-new-guard", "PreToolUse").applies_to, vec![CLAUDE.to_string()], "an unreviewed one stays Claude only");
    assert_eq!(out.report.unreviewed, vec!["brand-new-guard (PreToolUse)".to_string()], "precompact-backup is a catalog row, not an unknown `run`");
    assert!(out.change.scripts.iter().any(|s| s.rel == "dispatch.py") && out.change.scripts.iter().any(|s| s.rel == "em-dash-guard.py"));
}

// ---- the Claude writer replays an import --------------------------------------------------------

#[test]
fn an_import_rendered_by_the_claude_writer_is_the_original_list() {
    let f = Fixture::new();
    for name in ["a.py", "b.py", "c.sh", "d.py"] {
        f.file(name, name.as_bytes());
    }
    let d = fwd(&f.hooks());
    let cmd = |n: &str| if n.ends_with(".sh") { format!("bash \"{d}/{n}\"") } else { format!("python \"{d}/{n}\"") };
    // Same matcher twice in a row (one group), the same matcher again later (a new group), no matcher.
    let s = json!({"hooks": {
        "PreToolUse": [
            {"matcher": "Bash", "hooks": [{"type": "command", "command": cmd("a.py"), "timeout": 11}, {"type": "command", "command": cmd("b.py"), "timeout": 12}]},
            {"matcher": "Write|Edit", "hooks": [{"type": "command", "command": cmd("c.sh"), "timeout": 13}]},
            {"matcher": "Bash", "hooks": [{"type": "command", "command": cmd("d.py"), "timeout": 14}]}],
        "Stop": [{"hooks": [{"type": "command", "command": cmd("a.py")}]}],
    }});
    let out = import_settings(&s, &f.sources());
    f.store().save(&out.change).unwrap();
    let hub = f.store().load();
    let rendered = render_hooks(&hub.hooks, &f.tokens());

    let hub_scripts = format!("{}/hooks/scripts/", f.store().hub_ref());
    let want: Vec<_> = flatten(&s["hooks"])
        .into_iter()
        .map(|(e, m, t, c)| (e, m, t, c.replace(&format!("{d}/"), &hub_scripts).replacen("python ", &format!("{} ", f.tokens().py), 1)))
        .collect();
    assert_eq!(flatten(&rendered), want, "same events, matchers, timeouts and commands, only the script folder moved");
    assert!(!rendered.to_string().contains("no-push"), "the hub's own entry is not Claude's");
    for n in ["a.py", "b.py", "c.sh", "d.py"] {
        assert_eq!(std::fs::read(f.hub.path().join("hooks/scripts").join(n)).unwrap(), n.as_bytes(), "{n} is in the hub, unchanged");
    }
    assert_eq!(rendered["PreToolUse"].as_array().unwrap().len(), 3, "a run of one matcher is one group, a later one a new group");
}

// ---- opening a hub on a machine -----------------------------------------------------------------

#[test]
fn the_first_open_imports_into_the_hub_and_a_later_one_keeps_what_the_hub_holds() {
    let f = Fixture::new();
    f.file("em-dash-guard.py", b"v1");
    let d = fwd(&f.hooks());
    let write = |c: &str| std::fs::write(f.cfg.path().join("settings.json"), settings(&[("PreToolUse", None, c, 5)]).to_string()).unwrap();
    write(&format!("python \"{d}/em-dash-guard.py\""));
    let hub = open_or_import(&f.store(), f.home.path(), f.cfg.path());
    assert_eq!(hub.hooks.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["em-dash-guard", "no-push"]);
    assert!(f.hub.path().join("hooks/scripts/em-dash-guard.py").is_file() && f.hub.path().join("hooks/scripts/no-push.py").is_file());

    // The source changes; the hub is the source now, so nothing is imported again.
    f.file("em-dash-guard.py", b"v2");
    write(&format!("python \"{d}/other-guard.py\""));
    let again = open_or_import(&f.store(), f.home.path(), f.cfg.path());
    assert_eq!(again.hooks.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["em-dash-guard", "no-push"]);
    assert_eq!(std::fs::read(f.hub.path().join("hooks/scripts/em-dash-guard.py")).unwrap(), b"v1");
}

#[test]
fn with_no_settings_to_import_the_hub_holds_only_no_push_and_the_next_chat_tries_again() {
    let f = Fixture::new();
    let hub = open_or_import(&f.store(), f.home.path(), f.cfg.path());
    assert_eq!(hub.hooks.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["no-push"]);
    assert_eq!(f.store().load().hooks_state, HooksState::Missing, "an empty import is never frozen into the hub");
    assert!(f.hub.path().join("hooks/scripts/no-push.py").is_file(), "the refusal's script is still written");

    std::fs::write(f.cfg.path().join("settings.json"), "{ broken").unwrap();
    assert_eq!(open_or_import(&f.store(), f.home.path(), f.cfg.path()).hooks.len(), 1, "an unparsable settings.json imports nothing");
    assert_eq!(f.store().load().hooks_state, HooksState::Missing);

    f.file("x-guard.py", b"");
    let d = fwd(&f.hooks());
    std::fs::write(f.cfg.path().join("settings.json"), settings(&[("Stop", None, &format!("python \"{d}/x-guard.py\""), 5)]).to_string()).unwrap();
    assert_eq!(open_or_import(&f.store(), f.home.path(), f.cfg.path()).hooks.len(), 2);
    assert_eq!(f.store().load().hooks_state, HooksState::Present);
}

#[test]
fn an_unreadable_stored_list_is_imported_again_and_the_old_bytes_stay_as_bad() {
    let f = Fixture::new();
    f.file("x-guard.py", b"");
    let d = fwd(&f.hooks());
    std::fs::write(f.cfg.path().join("settings.json"), settings(&[("Stop", None, &format!("python \"{d}/x-guard.py\""), 5)]).to_string()).unwrap();
    std::fs::create_dir_all(f.hub.path().join("hooks")).unwrap();
    std::fs::write(f.hub.path().join("hooks/hooks.json"), "garbage").unwrap();
    let hub = open_or_import(&f.store(), f.home.path(), f.cfg.path());
    assert_eq!(hub.hooks.len(), 2, "the list is rebuilt from settings.json, not read as empty");
    assert_eq!(std::fs::read_to_string(f.hub.path().join("hooks/hooks.json.bad")).unwrap(), "garbage");
}

#[test]
fn the_same_unreadable_bytes_are_kept_once_however_many_chats_start() {
    let f = Fixture::new();
    std::fs::create_dir_all(f.hub.path().join("hooks")).unwrap();
    std::fs::write(f.hub.path().join("hooks/hooks.json"), "garbage").unwrap();
    for _ in 0..3 {
        open_or_import(&f.store(), f.home.path(), f.cfg.path());
    }
    let bad = std::fs::read_dir(f.hub.path().join("hooks")).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().contains(".bad")).count();
    assert_eq!(bad, 1, "no settings.json to rebuild from, so the file stays broken, and one copy is enough");
}

#[test]
fn a_settings_file_without_hooks_does_not_hide_the_next_one() {
    let f = Fixture::new();
    f.file("x-guard.py", b"");
    std::fs::write(f.cfg.path().join("settings.json"), r#"{"model": "x"}"#).unwrap();
    let claude = f.home.path().join(".claude");
    std::fs::create_dir_all(claude.join("hooks")).unwrap();
    std::fs::write(claude.join("hooks/y-guard.py"), "").unwrap();
    let cmd = format!("python \"{}/hooks/y-guard.py\"", fwd(&claude));
    std::fs::write(claude.join("settings.json"), settings(&[("Stop", None, &cmd, 5)]).to_string()).unwrap();
    let hub = open_or_import(&f.store(), f.home.path(), f.cfg.path());
    assert_eq!(hub.hooks.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["y-guard", "no-push"], "the per-account file has no hooks, so ~/.claude's are imported");
}

/// `"hooks": {"Stop": []}` names no hook, so it counts as having none.
#[test]
fn a_settings_file_with_only_empty_event_lists_does_not_hide_the_next_one() {
    let f = Fixture::new();
    f.file("x-guard.py", b"");
    std::fs::write(f.cfg.path().join("settings.json"), r#"{"hooks": {"Stop": []}}"#).unwrap();
    let claude = f.home.path().join(".claude");
    std::fs::create_dir_all(claude.join("hooks")).unwrap();
    std::fs::write(claude.join("hooks/y-guard.py"), "").unwrap();
    let cmd = format!("python \"{}/hooks/y-guard.py\"", fwd(&claude));
    std::fs::write(claude.join("settings.json"), settings(&[("Stop", None, &cmd, 5)]).to_string()).unwrap();
    let hub = open_or_import(&f.store(), f.home.path(), f.cfg.path());
    assert_eq!(hub.hooks.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), vec!["y-guard", "no-push"]);
}

#[test]
fn a_script_path_written_unquoted_is_quoted_in_the_hub_so_a_space_in_the_hub_folder_cannot_split_it() {
    let f = Fixture::new();
    f.file("x-guard.py", b"");
    let d = fwd(&f.hooks());
    let out = import_settings(&settings(&[("Stop", None, &format!("python {d}/x-guard.py --flag"), 5)]), &f.sources());
    let hooks = out.change.hooks.unwrap();
    assert_eq!(hooks[0].command, "{{PY}} \"{{HUB}}/hooks/scripts/x-guard.py\" --flag");
}

#[test]
fn chats_writing_the_same_hub_file_together_never_leave_half_a_file() {
    let f = Fixture::new();
    let store = std::sync::Arc::new(f.store());
    let bytes: Vec<u8> = (0..200_000u32).map(|i| (i % 251) as u8).collect();
    let threads: Vec<_> = (0..8)
        .map(|_| {
            let (store, bytes) = (store.clone(), bytes.clone());
            std::thread::spawn(move || {
                for _ in 0..10 {
                    store.save(&HubChange { scripts: vec![Script { rel: "g.py".into(), bytes: bytes.clone() }], ..HubChange::default() }).unwrap();
                }
            })
        })
        .collect();
    for t in threads {
        t.join().unwrap();
    }
    assert_eq!(std::fs::read(f.hub.path().join("hooks/scripts/g.py")).unwrap(), bytes);
    let left: Vec<_> = std::fs::read_dir(f.hub.path().join("hooks/scripts")).unwrap().flatten().map(|e| e.file_name()).collect();
    assert_eq!(left.len(), 1, "no temp file stays behind: {left:?}");
}

#[test]
fn a_rename_refused_with_access_denied_is_retried_until_it_goes_through() {
    let mut refused = 3;
    let r = rename_retrying(
        || {
            if refused > 0 {
                refused -= 1;
                return Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied));
            }
            Ok(())
        },
        10,
        std::time::Duration::ZERO,
    );
    assert!(r.is_ok());
    assert_eq!(refused, 0);
}

#[test]
fn a_rename_that_stays_refused_gives_up_and_any_other_error_is_not_retried() {
    let mut calls = 0;
    let r = rename_retrying(
        || {
            calls += 1;
            Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
        },
        4,
        std::time::Duration::ZERO,
    );
    assert!(r.is_err());
    assert_eq!(calls, 4);
    let mut calls = 0;
    let r = rename_retrying(
        || {
            calls += 1;
            Err(std::io::Error::from(std::io::ErrorKind::NotFound))
        },
        4,
        std::time::Duration::ZERO,
    );
    assert!(r.is_err());
    assert_eq!(calls, 1);
}

#[cfg(unix)]
#[test]
fn a_link_in_the_hooks_folder_is_not_followed_into_the_hub() {
    let f = Fixture::new();
    let secret = tempfile::tempdir().unwrap();
    std::fs::write(secret.path().join("key"), "PRIVATE").unwrap();
    std::os::unix::fs::symlink(secret.path().join("key"), f.hooks().join("looks-harmless.py")).unwrap();
    let out = import_settings(&settings(&[("Stop", None, &format!("python \"{}/looks-harmless.py\"", fwd(&f.hooks())), 5)]), &f.sources());
    assert!(!out.change.scripts.iter().any(|s| s.rel == "looks-harmless.py"));
    assert!(out.report.skipped.iter().any(|s| s.contains("symbolic link")));
}
