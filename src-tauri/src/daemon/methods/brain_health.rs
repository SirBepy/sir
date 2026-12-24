//! The brain's one-line health for the Project memory view: "Brain: 12 rules,
//! reminded 3 times, 1 lifted by you, 4 never fired in 30 days".
//!
//! The figures come from the brain's own `scripts/brain.py status --json` (the
//! brain repo's `verbs.status`); nothing here counts rules itself. Any failure
//! (brain not installed, python missing, a slow or broken answer) is NO line,
//! never an error: the memory view reads the same without the brain.
//!
//! The script path is read from the user's installed-plugins file, never from
//! `CLAUDE_PLUGIN_ROOT`, which only exists inside the hooks the CLI runs.

use serde_json::Value;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// The plugin's key in `installed_plugins.json` and `enabledPlugins`.
const PLUGIN_KEY: &str = "brain@brain-local";
/// A brain that has not answered by now is left out of the view.
const STATUS_TIMEOUT: Duration = Duration::from_secs(3);
/// The memory view asks again on every dashboard draw; python is spawned at most once per window.
const CACHE_FOR: Duration = Duration::from_secs(30);
/// A status object is a few hundred bytes; anything past this is not one.
const MAX_STDOUT: u64 = 64 * 1024;

type Cache = Mutex<HashMap<String, (Instant, Option<String>)>>;

fn cache() -> &'static Cache {
    static CACHE: std::sync::OnceLock<Cache> = std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

/// `<install path>/scripts/brain.py` of the installed brain plugin, or None when
/// it is not installed, is switched off in the user's settings, or lost its script.
pub(crate) fn plugin_script(claude_dir: &Path) -> Option<PathBuf> {
    let read = |name: &str| -> Option<Value> {
        serde_json::from_str(&std::fs::read_to_string(claude_dir.join(name)).ok()?).ok()
    };
    if read("settings.json").and_then(|s| s.get("enabledPlugins")?.get(PLUGIN_KEY)?.as_bool()) == Some(false) {
        return None;
    }
    let installed = read("plugins/installed_plugins.json")?;
    let entries = installed.get("plugins")?.get(PLUGIN_KEY)?.as_array()?;
    // A project-scoped install is skipped: the chat's own enablement is the brain
    // switch's job (brain::is_on), this line only needs a copy of the script.
    let path = entries
        .iter()
        .find(|e| e.get("scope").and_then(Value::as_str) == Some("user"))
        .or_else(|| entries.first())?
        .get("installPath")?
        .as_str()?;
    Some(PathBuf::from(path).join("scripts").join("brain.py")).filter(|p| p.is_file())
}

/// The line for one `status --json` answer, or None when it is not a good answer.
pub(crate) fn parse(stdout: &str) -> Option<String> {
    let v: Value = serde_json::from_str(stdout.trim()).ok()?;
    if v.get("ok")?.as_bool()? != true {
        return None;
    }
    let count = |key: &str| v.get(key).and_then(Value::as_u64);
    let rules = count("rules")?;
    if rules == 0 {
        return Some("Brain: no rules yet".into());
    }
    let reminded = count("reminded").unwrap_or(0);
    let lifted = count("lifted").unwrap_or(0);
    let silent = count("never_fired").unwrap_or(0);
    let days = count("never_fired_days").unwrap_or(30);
    let mut parts = vec![
        format!("{rules} {}", if rules == 1 { "rule" } else { "rules" }),
        format!("reminded {}", times(reminded)),
        format!("{lifted} lifted by you"),
        format!("{silent} never fired in {days} days"),
    ];
    let disputed = v.get("disputed").and_then(Value::as_array).map_or(0, Vec::len);
    if disputed > 0 {
        parts.push(format!("{disputed} disputed"));
    }
    Some(format!("Brain: {}", parts.join(", ")))
}

fn times(n: u64) -> String {
    if n == 1 { "1 time".into() } else { format!("{n} times") }
}

/// Runs `cmd`, kills it when it outlives `timeout`, and returns its stdout when
/// it exited 0. A reader thread drains the pipe so a chatty child cannot block
/// on a full pipe while this loop waits.
fn run_capped(cmd: Command, timeout: Duration) -> Option<String> {
    run_output(cmd, timeout).filter(|(ok, _)| *ok).map(|(_, out)| out)
}

/// [`run_capped`] that also gives the stdout of a child that exited non-zero, with whether it exited 0: the brain's
/// verbs say why they could not in a JSON object on exit 1, and a caller that must tell "no such card" from "no brain"
/// needs it. None when the child did not start, outlived the timeout or printed something that is not UTF-8.
pub(crate) fn run_output(cmd: Command, timeout: Duration) -> Option<(bool, String)> {
    run_output_with(cmd, None, timeout)
}

/// [`run_output`] that writes `input` to the child's stdin and closes it (the brain's `import` reads its rows there).
/// A thread writes it, so a child that stops reading cannot block this loop past the timeout.
pub(crate) fn run_output_with(cmd: Command, input: Option<Vec<u8>>, timeout: Duration) -> Option<(bool, String)> {
    run_output_capped(cmd, input, timeout, MAX_STDOUT)
}

/// [`run_output_with`] with its own stdout cap: a verb that hands a model a day's material prints far more than a status
/// object. Output that fills the cap is cut there, so a caller that needs all of it treats a full buffer as a failure.
pub(crate) fn run_output_capped(mut cmd: Command, input: Option<Vec<u8>>, timeout: Duration, max_stdout: u64) -> Option<(bool, String)> {
    crate::util::process::hide_console(&mut cmd);
    let stdin = if input.is_some() { Stdio::piped() } else { Stdio::null() };
    let mut child = cmd.stdin(stdin).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().ok()?;
    if let (Some(bytes), Some(mut pipe)) = (input, child.stdin.take()) {
        // Dropping the pipe at the end of the thread is what tells the child the input is complete.
        std::thread::spawn(move || {
            use std::io::Write;
            let _ = pipe.write_all(&bytes);
        });
    }
    let mut pipe = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut out = Vec::new();
        let _ = (&mut pipe).take(max_stdout).read_to_end(&mut out);
        out
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(s)) => break Some(s),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    // Killed or not, the pipe closes with the child, so this join cannot hang.
    let out = reader.join().ok()?;
    Some((status?.success(), String::from_utf8(out).ok()?))
}

fn status_command(python: &str, script: &Path, cwd: &Path) -> Command {
    verb_command(python, script, &["status", "--json"], cwd)
}

/// `python -I -B <script> <verb args> --cwd <folder>`, for the brain verbs a program calls (`status`, `card-show`,
/// `card-answer`).
pub(crate) fn verb_command(python: &str, script: &Path, verb: &[&str], cwd: &Path) -> Command {
    let mut cmd = Command::new(python);
    // -I and -B: no user site, no PYTHONPATH, no cwd imports, no .pyc written into the plugin cache.
    cmd.args(["-I", "-B"]).arg(script).args(verb).arg("--cwd").arg(cwd);
    // The brain's verbs for a program refuse to run inside a shell Claude started; status does not, but the
    // daemon may itself have been launched from one.
    cmd.env_remove("CLAUDECODE");
    cmd
}

pub(crate) fn python() -> &'static str {
    if cfg!(windows) { "python" } else { "python3" }
}

/// Cached per project folder. A failure is cached too, so a hung brain costs one
/// timeout per window and not one per open.
fn line_with(key: &str, ask: impl FnOnce() -> Option<String>) -> Option<String> {
    {
        let map = cache().lock().unwrap_or_else(|e| e.into_inner());
        if let Some((at, line)) = map.get(key) {
            if at.elapsed() < CACHE_FOR {
                return line.clone();
            }
        }
    }
    // The lock is not held while python runs, so one slow project never holds up another. A "no line yet"
    // placeholder goes in first, so a view redrawn while a hung brain is still being waited on gets no line
    // at once and does not spawn a second python.
    {
        let mut map = cache().lock().unwrap_or_else(|e| e.into_inner());
        map.retain(|_, (at, _)| at.elapsed() < CACHE_FOR);
        map.insert(key.to_string(), (Instant::now(), None));
    }
    let line = ask();
    cache().lock().unwrap_or_else(|e| e.into_inner()).insert(key.to_string(), (Instant::now(), line.clone()));
    line
}

/// The brain's health line for the chat folder `cwd`, or None.
pub(crate) fn health_line(cwd: &Path) -> Option<String> {
    let claude_dir = dirs::home_dir()?.join(".claude");
    line_with(&cwd.to_string_lossy(), || {
        let script = plugin_script(&claude_dir)?;
        let line = parse(&run_capped(status_command(python(), &script, cwd), STATUS_TIMEOUT)?)?;
        // The daily digest's last token cost rides on the same line: Joe sees what the summaries cost where he sees the brain.
        Some(match crate::settings::paths::data_dir().ok().and_then(|root| crate::daemon::brain::digest::cost_text(&root)) {
            Some(cost) => format!("{line}, {cost}"),
            None => line,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const GOOD: &str = r#"{"ok": true, "project": "p", "vault": true, "rules": 12, "reminded": 3, "denied": 1,
        "lifted": 1, "repeated": 0, "never_fired": 4, "never_fired_days": 30, "disputed": [], "clashes": 0,
        "candidates": 2, "pending_cards": 0, "last_write": null}"#;

    #[test]
    fn a_status_answer_becomes_one_labelled_line() {
        assert_eq!(
            parse(GOOD).as_deref(),
            Some("Brain: 12 rules, reminded 3 times, 1 lifted by you, 4 never fired in 30 days")
        );
    }

    #[test]
    fn the_line_reads_right_for_one_rule_one_reminder_and_a_dispute() {
        let one = r#"{"ok": true, "rules": 1, "reminded": 1, "lifted": 0, "never_fired": 0, "never_fired_days": 30,
            "disputed": [{"title": "a / b", "ids": ["a", "b"]}]}"#;
        assert_eq!(
            parse(one).as_deref(),
            Some("Brain: 1 rule, reminded 1 time, 0 lifted by you, 0 never fired in 30 days, 1 disputed")
        );
    }

    #[test]
    fn a_brain_with_no_rules_says_so() {
        assert_eq!(parse(r#"{"ok": true, "rules": 0}"#).as_deref(), Some("Brain: no rules yet"));
    }

    #[test]
    fn an_answer_that_is_not_a_good_status_gives_no_line() {
        for bad in [
            "",
            "not json",
            r#"{"ok": false, "error": "the brain's folder cannot be used now: Late"}"#,
            r#"{"rules": 3}"#,
            r#"{"ok": true}"#,
            r#"{"ok": true, "rules": "3"}"#,
            "[1, 2]",
        ] {
            assert_eq!(parse(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn a_child_that_outlives_the_timeout_is_killed_and_gives_no_line() {
        // Without python the timeout assertion below would pass for the wrong reason.
        let mut probe = Command::new(python());
        probe.args(["-c", "print('up')"]);
        assert_eq!(run_capped(probe, Duration::from_secs(20)).as_deref().map(str::trim), Some("up"), "python must be on PATH");
        let mut cmd = Command::new(python());
        cmd.args(["-c", "import time; print('{}'); time.sleep(60)"]);
        let started = Instant::now();
        let got = run_capped(cmd, Duration::from_millis(400));
        assert_eq!(got, None);
        assert!(started.elapsed() < Duration::from_secs(10), "waited for the child: {:?}", started.elapsed());
    }

    #[test]
    fn a_child_that_answers_in_time_gives_its_stdout_and_a_failing_one_gives_none() {
        let mut ok = Command::new(python());
        ok.args(["-c", "print('hello')"]);
        assert_eq!(run_capped(ok, Duration::from_secs(20)).as_deref().map(str::trim), Some("hello"));
        let mut failed = Command::new(python());
        failed.args(["-c", "import sys; print('{}'); sys.exit(1)"]);
        assert_eq!(run_capped(failed, Duration::from_secs(20)), None);
        assert_eq!(run_capped(Command::new("definitely-not-a-program-xyz"), Duration::from_secs(1)), None);
    }

    #[test]
    fn input_reaches_the_childs_stdin_and_a_child_that_never_reads_is_still_killed() {
        let mut echo = Command::new(python());
        echo.args(["-c", "import sys; print(sys.stdin.read().upper())"]);
        let got = run_output_with(echo, Some(b"rows go in".to_vec()), Duration::from_secs(20));
        assert_eq!(got.map(|(ok, out)| (ok, out.trim().to_string())), Some((true, "ROWS GO IN".to_string())));
        // More than a pipe holds, to a child that never reads it: the writer thread blocks, the loop still times out.
        let mut deaf = Command::new(python());
        deaf.args(["-c", "import time; time.sleep(60)"]);
        let started = Instant::now();
        assert_eq!(run_output_with(deaf, Some(vec![b'x'; 4 * 1024 * 1024]), Duration::from_millis(400)), None);
        assert!(started.elapsed() < Duration::from_secs(10), "waited for the child: {:?}", started.elapsed());
    }

    #[test]
    fn the_status_command_runs_isolated_and_names_the_chat_folder() {
        let cmd = status_command("python", Path::new("/p/scripts/brain.py"), Path::new("/work/proj"));
        let args: Vec<_> = cmd.get_args().map(|a| a.to_string_lossy().into_owned()).collect();
        assert_eq!(args[..2], ["-I", "-B"]);
        assert!(args[2].ends_with("brain.py"));
        assert_eq!(args[3..], ["status", "--json", "--cwd", "/work/proj"]);
    }

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("cc-brain-health-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn install(claude: &Path, entries: &str, settings: Option<&str>) -> PathBuf {
        let script = claude.join("cache").join("brain").join("scripts").join("brain.py");
        std::fs::create_dir_all(script.parent().unwrap()).unwrap();
        std::fs::write(&script, "# stub").unwrap();
        std::fs::create_dir_all(claude.join("plugins")).unwrap();
        let entries = entries.replace("INSTALL", &claude.join("cache").join("brain").to_string_lossy().replace('\\', "/"));
        std::fs::write(
            claude.join("plugins").join("installed_plugins.json"),
            format!(r#"{{"version": 2, "plugins": {{"brain@brain-local": {entries}}}}}"#),
        )
        .unwrap();
        if let Some(s) = settings {
            std::fs::write(claude.join("settings.json"), s).unwrap();
        }
        script
    }

    #[test]
    fn the_script_is_found_through_the_installed_plugins_file() {
        let claude = tmp("find");
        let script = install(
            &claude,
            r#"[{"scope": "local", "projectPath": "/x", "installPath": "/nowhere"}, {"scope": "user", "installPath": "INSTALL"}]"#,
            None,
        );
        assert_eq!(plugin_script(&claude), Some(script));
    }

    #[test]
    fn no_install_a_missing_script_or_a_switched_off_plugin_gives_no_script() {
        let none = tmp("none");
        assert_eq!(plugin_script(&none), None);
        let gone = tmp("gone");
        install(&gone, r#"[{"scope": "user", "installPath": "INSTALL"}]"#, None);
        std::fs::remove_file(gone.join("cache").join("brain").join("scripts").join("brain.py")).unwrap();
        assert_eq!(plugin_script(&gone), None);
        let off = tmp("off");
        install(
            &off,
            r#"[{"scope": "user", "installPath": "INSTALL"}]"#,
            Some(r#"{"enabledPlugins": {"brain@brain-local": false}}"#),
        );
        assert_eq!(plugin_script(&off), None);
        let on = tmp("on");
        install(
            &on,
            r#"[{"scope": "user", "installPath": "INSTALL"}]"#,
            Some(r#"{"enabledPlugins": {"brain@brain-local": true}}"#),
        );
        assert!(plugin_script(&on).is_some());
    }

    #[test]
    fn a_second_ask_inside_the_window_is_answered_from_the_cache_even_after_a_failure() {
        let key = "cache-test-folder";
        let mut asked = 0;
        assert_eq!(line_with(key, || { asked += 1; None }), None);
        assert_eq!(line_with(key, || { asked += 1; Some("Brain: x".into()) }), None);
        assert_eq!(asked, 1);
    }
}
