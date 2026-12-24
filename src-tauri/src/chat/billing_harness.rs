//! The subscription-only guard for a Google account's chat (`agy`, opened by the
//! in-process ACP driver, `chat_core::drivers::acp`). Three parts, all refusing before `agy` starts:
//!
//! 1. The child env is built from an EMPTY env plus an allowlist, never from the
//!    daemon's env minus a deny list: a deny list stops at the names someone
//!    thought of, and Google's CLIs read dozens of key, project and endpoint
//!    variables. `check_metered_billing_harness` then refuses any variable
//!    outside the allowlist, so a later edit that lets one through fails here.
//! 2. `agy`'s own settings files are read, and a chat refuses when they route to
//!    a metered provider: `modelProvider`, ADC (`userSettings.enableAdc`), a
//!    `gcp.project`, or any `selectedType` but the plan's `oauth-personal`.
//! 3. The same files under the child's own home and the working folder, and the
//!    `.env` files a Gemini-CLI-style tool loads, refuse when they name a Google
//!    key, project or endpoint variable.
//!
//! No metered exception exists for this kind; the Claude guards in `billing.rs`
//! are untouched. The login and token files `agy` keeps are never read.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::billing::BillingError;

/// The only names that reach `agy`. Matched case-insensitively (Windows env names are).
/// Beyond the OS basics the process needs to start and reach the network, the
/// `CC_*` rows are what the shim and its MCP child read.
pub const ALLOWED_ENV: &[&str] = &[
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "SYSTEMDRIVE",
    "WINDIR",
    "COMSPEC",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "APPDATA",
    "LOCALAPPDATA",
    "PROGRAMDATA",
    "TEMP",
    "TMP",
    "HOME",
    "CLAUDE_CONFIG_DIR",
    "CC_AGY_BIN",
    "CC_DAEMON_INSTANCE",
    "CC_DATA_DIR",
    "CC_SESSION_ID",
    // A test rig's scenario file for the fake agent; holds no credential.
    "CC_FAKE_ACP_SCENARIO",
    AUTO_UPDATE_OFF.0,
];

/// Set on every child, whatever the daemon's env says: an unattended update would change the agent mid-chat.
const AUTO_UPDATE_OFF: (&str, &str) = ("AGY_CLI_DISABLE_AUTO_UPDATE", "true");

/// Variables that must never reach the child. Not what keeps them out (the allowlist
/// does that): this is the list the tests set in the daemon's env and look for.
pub const NEVER_IN_CHILD: &[&str] = &[
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GOOGLE_GENAI_USE_VERTEXAI",
    "GOOGLE_CLOUD_PROJECT",
    "GOOGLE_CLOUD_LOCATION",
    "GOOGLE_CLOUD_QUOTA_PROJECT",
    "GCLOUD_PROJECT",
    "CLOUDSDK_CORE_PROJECT",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "GOOGLE_GEMINI_BASE_URL",
    "AGY_ADC_AUTH",
    "AGY_ACP_CCPA_PROJECT",
    "AGY_ACP_ENABLE_OAUTH",
    "OPENAI_API_KEY",
    // What reroutes or re-bills a Codex chat (`billing_codex`); the Google guard keeps these out too.
    "OPENAI_BASE_URL",
    "OPENAI_ORG_ID",
    "OPENAI_ORGANIZATION",
    "OPENAI_PROJECT",
    "AZURE_OPENAI_API_KEY",
    "CODEX_API_KEY",
    "ACCESS_TOKEN",
    "CODEX_ACCESS_TOKEN",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_BEARER_TOKEN_BEDROCK",
];

fn allowed(name: &str) -> bool {
    ALLOWED_ENV.iter().any(|a| a.eq_ignore_ascii_case(name))
}

/// The env of the `agy` child: nothing from `ambient` but the allowlisted names,
/// then `set` (the shim's own values) on top, then the auto-update switch.
/// A name outside the allowlist in `set` is dropped too: the list has one door.
pub fn harness_child_env(
    ambient: impl IntoIterator<Item = (String, String)>,
    set: &[(&str, &str)],
) -> BTreeMap<String, String> {
    let mut env: BTreeMap<String, String> = BTreeMap::new();
    let mut put = |k: &str, v: &str| {
        // Case-insensitive replace so `Path` and `PATH` never both ride along.
        env.retain(|have, _| !have.eq_ignore_ascii_case(k));
        env.insert(k.to_string(), v.to_string());
    };
    for (k, v) in ambient {
        if allowed(&k) {
            put(&k, &v);
        }
    }
    for (k, v) in set {
        if allowed(k) {
            put(k, v);
        }
    }
    put(AUTO_UPDATE_OFF.0, AUTO_UPDATE_OFF.1);
    env
}

/// Refuse a child env that carries anything outside the allowlist. Runs on the
/// env the child is about to get, so it checks what will happen, not what was meant.
pub fn check_metered_billing_harness(child_env: &BTreeMap<String, String>) -> Result<(), BillingError> {
    match child_env.keys().find(|k| !allowed(k)) {
        Some(k) => Err(BillingError::Metered(k.clone())),
        None => Ok(()),
    }
}

/// `agy`'s settings files: the CLI's own and the older Gemini CLI one it still honours.
pub fn agy_settings_paths(home: &Path) -> [PathBuf; 2] {
    [home.join(".gemini").join("antigravity-cli").join("settings.json"), home.join(".gemini").join("settings.json")]
}

/// The one `security.auth.selectedType` that is the Google plan's own login. Every other
/// value (an API key, Vertex, ADC, Cloud Shell, one nobody listed yet) is refused: an
/// allowlist, because the set of metered values is not ours to enumerate.
const PLAN_AUTH_TYPE: &str = "oauth-personal";

/// An env name Google's CLIs read for a key, a project, an endpoint or a login mode.
fn is_google_env_name(name: &str) -> bool {
    let n = name.to_ascii_uppercase();
    ["GEMINI_", "GOOGLE_", "AGY_", "GCLOUD_", "CLOUDSDK_"].iter().any(|p| n.starts_with(p))
}

fn truthy(v: &Value) -> bool {
    match v {
        Value::Bool(b) => *b,
        Value::String(s) => !matches!(s.trim().to_ascii_lowercase().as_str(), "" | "false" | "0" | "no" | "off"),
        Value::Number(n) => n.as_f64().is_some_and(|f| f != 0.0),
        // A project given as an object or list is still a project.
        Value::Object(o) => !o.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Null => false,
    }
}

/// What one parsed settings file says that routes to a metered provider, or `None`.
/// Names the key, never its value.
fn metered_route(v: &Value) -> Option<&'static str> {
    if v.get("modelProvider").is_some_and(|m| !m.is_null()) {
        return Some("modelProvider");
    }
    if v.pointer("/userSettings/enableAdc").is_some_and(truthy) {
        return Some("userSettings.enableAdc");
    }
    if v.pointer("/gcp/project").is_some_and(truthy) {
        return Some("gcp.project");
    }
    for (pointer, name) in [("/security/auth/selectedType", "security.auth.selectedType"), ("/selectedAuthType", "selectedAuthType")] {
        if v.pointer(pointer).is_some_and(|t| !t.is_null() && t.as_str() != Some(PLAN_AUTH_TYPE)) {
            return Some(name);
        }
    }
    None
}

/// Check the settings files' text. `files` holds each file's path and its text, or
/// `None` when the file does not exist (fine: `agy` then has no override). A file
/// that is not valid JSON refuses: the guard cannot know what `agy` would read from it.
pub fn check_agy_settings(files: &[(PathBuf, Option<String>)]) -> Result<(), BillingError> {
    for (path, text) in files {
        let Some(text) = text else { continue };
        let value: Value = serde_json::from_str(text).map_err(|_| {
            BillingError::HarnessConfig(format!(
                "Antigravity's settings file {} is not valid JSON, so Conductor cannot tell whether it routes to a metered provider. Fix or remove it.",
                path.display()
            ))
        })?;
        if let Some(key) = metered_route(&value) {
            return Err(BillingError::HarnessConfig(format!(
                "Antigravity's settings file {} sets {key}, which would bill a Google API or Cloud project instead of your Google plan. Remove it to use the subscription.",
                path.display()
            )));
        }
    }
    Ok(())
}

/// The guard before a spawn: reads both settings files under `home`.
pub fn check_agy_settings_in(home: &Path) -> Result<(), BillingError> {
    read_and_check(&agy_settings_paths(home))
}

fn read_and_check(paths: &[PathBuf]) -> Result<(), BillingError> {
    let mut files = Vec::new();
    for path in paths.iter().cloned() {
        let text = match std::fs::read_to_string(&path) {
            Ok(t) => Some(t),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => {
                return Err(BillingError::HarnessConfig(format!(
                    "Antigravity's settings file {} cannot be read ({e}), so Conductor cannot tell whether it routes to a metered provider.",
                    path.display()
                )))
            }
        };
        files.push((path, text));
    }
    check_agy_settings(&files)
}

/// The Gemini CLI lineage `agy` descends from also reads a workspace `.gemini/settings.json`
/// and `.env` files (the working folder and every parent, `.gemini/.env`, `~/.env`). Whether
/// `agy` does is UNVERIFIED (S1g checks it live), so a file that would route to a key,
/// project or endpoint refuses rather than being trusted to be ignored.
pub fn check_workspace(cwd: &Path, home: &Path) -> Result<(), BillingError> {
    read_and_check(&[
        cwd.join(".gemini").join("antigravity-cli").join("settings.json"),
        cwd.join(".gemini").join("settings.json"),
    ])?;
    let mut env_files: Vec<PathBuf> = Vec::new();
    for dir in cwd.ancestors().chain(std::iter::once(home)) {
        env_files.push(dir.join(".env"));
        env_files.push(dir.join(".gemini").join(".env"));
    }
    for path in env_files {
        // Only a missing file or a folder named `.env` names nothing; a file that exists but
        // cannot be read refuses, like a settings file does.
        let bytes = match std::fs::read(&path) {
            Ok(b) => b,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound || path.is_dir() => continue,
            Err(e) => {
                return Err(BillingError::HarnessConfig(format!(
                    "{} cannot be read ({e}), so Conductor cannot tell whether it names a Google API key or Cloud project.",
                    path.display()
                )))
            }
        };
        // Lossy, and without NULs, BOMs and the replacement marks a UTF-16 BOM decodes to, so a
        // UTF-16 file saved by a Windows editor reads as text.
        let text: String = String::from_utf8_lossy(&bytes).chars().filter(|c| !matches!(*c, '\0' | '\u{feff}' | '\u{fffd}')).collect();
        if let Some(name) = google_names_in_env_file(&text) {
            return Err(BillingError::HarnessConfig(format!(
                "{} sets {name}, which Antigravity may read and bill to a Google API key or Cloud project instead of your Google plan. Remove it from that file to use the subscription.",
                path.display()
            )));
        }
    }
    Ok(())
}

/// The first Google env name a dotenv text gives a non-empty value. Names only, never the value.
fn google_names_in_env_file(text: &str) -> Option<String> {
    // A bare CR splits a line too (old Mac editors, and dotenv readers split on it).
    text.split(['\n', '\r']).find_map(|line| {
        let line = line.trim();
        let line = line.strip_prefix("export").filter(|r| r.starts_with(char::is_whitespace)).unwrap_or(line);
        // `NAME=value`, and the `NAME: value` form some dotenv readers accept.
        let at = line.find(['=', ':'])?;
        let (name, value) = (&line[..at], &line[at + 1..]);
        let name = name.trim().trim_matches(|c| c == '"' || c == '\'');
        let value = value.trim().trim_matches(|c| c == '"' || c == '\'');
        (is_google_env_name(name) && !value.is_empty()).then(|| name.to_string())
    })
}

/// The home `agy` will use: the child's own `USERPROFILE`/`HOME`, which node-style
/// `os.homedir()` reads, so a home handed to the child is the one that gets checked.
fn child_home(child_env: &BTreeMap<String, String>) -> Option<PathBuf> {
    ["USERPROFILE", "HOME"]
        .iter()
        .find_map(|k| child_env.iter().find(|(have, v)| have.eq_ignore_ascii_case(k) && !v.is_empty()).map(|(_, v)| PathBuf::from(v)))
}

/// All parts, in the order a spawn needs them: the env, then the settings under the OS home and
/// under the child's home when it differs, then the workspace. The text is the error the chat shows.
pub fn guard_before_spawn(home: &Path, cwd: &Path, child_env: &BTreeMap<String, String>) -> Result<(), String> {
    check_metered_billing_harness(child_env).map_err(|e| e.to_string())?;
    check_agy_settings_in(home).map_err(|e| e.to_string())?;
    if let Some(h) = child_home(child_env).filter(|h| h != home) {
        check_agy_settings_in(&h).map_err(|e| e.to_string())?;
        check_workspace(cwd, &h).map_err(|e| e.to_string())?;
    }
    check_workspace(cwd, home).map_err(|e| e.to_string())
}

/// The `agy` command: `args` after the program, an EMPTY env, then exactly `child_env`.
/// One function so a test can run the real thing and look at what the child sees.
pub fn agent_command(bin: &std::ffi::OsStr, args: &[&str], child_env: &BTreeMap<String, String>) -> std::process::Command {
    let mut cmd = std::process::Command::new(bin);
    cmd.args(args).env_clear().envs(child_env);
    cmd
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pairs(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(k, x)| (k.to_string(), x.to_string())).collect()
    }

    /// Every variable the child must never get, set in the daemon's env: none reaches it.
    #[test]
    fn no_google_openai_or_anthropic_credential_reaches_the_child() {
        let ambient: Vec<(String, String)> = NEVER_IN_CHILD.iter().map(|k| (k.to_string(), "secret".to_string())).collect();
        let env = harness_child_env(ambient, &[]);
        for k in NEVER_IN_CHILD {
            assert!(!env.keys().any(|have| have.eq_ignore_ascii_case(k)), "{k} reached the agy child");
        }
        assert!(check_metered_billing_harness(&env).is_ok());
    }

    /// The list is an allowlist: a name nobody thought of stays out too.
    #[test]
    fn a_variable_nobody_listed_stays_out_of_the_child() {
        let env = harness_child_env(pairs(&[("GOOGLE_SOME_FUTURE_KEY", "x"), ("MY_TOKEN", "y"), ("PATH", "/bin")]), &[]);
        assert_eq!(env.keys().map(String::as_str).collect::<Vec<_>>(), ["AGY_CLI_DISABLE_AUTO_UPDATE", "PATH"]);
    }

    #[test]
    fn the_child_keeps_the_os_basics_and_the_cc_vars_the_shim_reads() {
        let ambient = pairs(&[
            ("PATH", "/bin"),
            ("SYSTEMROOT", "C:\\Windows"),
            ("USERPROFILE", "C:\\Users\\j"),
            ("APPDATA", "a"),
            ("LOCALAPPDATA", "l"),
            ("TEMP", "t"),
            ("TMP", "t"),
            ("HOME", "/home/j"),
            ("CC_DAEMON_INSTANCE", "dev"),
            ("CC_DATA_DIR", "/d"),
            ("CC_AGY_BIN", "/x/agy"),
            ("CLAUDE_CONFIG_DIR", "/c"),
            ("CC_SESSION_ID", "s1"),
        ]);
        let env = harness_child_env(ambient.clone(), &[]);
        for (k, v) in &ambient {
            assert_eq!(env.get(k), Some(v), "{k} must reach the child");
        }
    }

    #[test]
    fn env_names_match_case_insensitively_and_never_double_up() {
        let env = harness_child_env(pairs(&[("Path", "/a"), ("gemini_api_key", "k"), ("systemroot", "C:\\W")]), &[("PATH", "/b")]);
        assert_eq!(env.get("PATH").map(String::as_str), Some("/b"));
        assert!(!env.contains_key("Path"));
        assert!(env.contains_key("systemroot"), "a lower-case allowlisted name is kept");
        assert!(!env.keys().any(|k| k.eq_ignore_ascii_case("gemini_api_key")));
    }

    #[test]
    fn the_auto_update_switch_is_set_even_when_the_daemon_says_otherwise() {
        let env = harness_child_env(pairs(&[("AGY_CLI_DISABLE_AUTO_UPDATE", "false")]), &[]);
        assert_eq!(env.get("AGY_CLI_DISABLE_AUTO_UPDATE").map(String::as_str), Some("true"));
    }

    #[test]
    fn values_the_shim_sets_ride_along_only_when_allowlisted() {
        let env = harness_child_env(pairs(&[]), &[("CLAUDE_CONFIG_DIR", "/acct"), ("CC_SESSION_ID", "s9"), ("GEMINI_API_KEY", "k")]);
        assert_eq!(env.get("CLAUDE_CONFIG_DIR").map(String::as_str), Some("/acct"));
        assert_eq!(env.get("CC_SESSION_ID").map(String::as_str), Some("s9"));
        assert!(!env.contains_key("GEMINI_API_KEY"));
    }

    #[test]
    fn the_guard_refuses_every_listed_variable_in_a_child_env() {
        for k in NEVER_IN_CHILD {
            let mut env = harness_child_env(pairs(&[("PATH", "/bin")]), &[]);
            env.insert(k.to_string(), "x".to_string());
            let r = check_metered_billing_harness(&env);
            assert!(matches!(r, Err(BillingError::Metered(ref got)) if got == k), "{k} not refused");
        }
    }

    #[test]
    fn the_guard_refuses_a_name_that_was_never_listed_either() {
        let mut env = harness_child_env(pairs(&[]), &[]);
        env.insert("SOME_NEW_PROVIDER_KEY".to_string(), "x".to_string());
        assert!(matches!(check_metered_billing_harness(&env), Err(BillingError::Metered(ref k)) if k == "SOME_NEW_PROVIDER_KEY"));
    }

    fn file(text: &str) -> Vec<(PathBuf, Option<String>)> {
        vec![(PathBuf::from("/h/.gemini/settings.json"), Some(text.to_string()))]
    }

    fn refused_for(text: &str, key: &str) {
        match check_agy_settings(&file(text)) {
            Err(BillingError::HarnessConfig(m)) => assert!(m.contains(key), "{m}"),
            other => panic!("{text} should refuse on {key}, got {other:?}"),
        }
    }

    #[test]
    fn a_settings_file_that_routes_to_a_metered_provider_refuses() {
        refused_for(r#"{"modelProvider":{"type":"vertex"}}"#, "modelProvider");
        refused_for(r#"{"modelProvider":"gemini-api"}"#, "modelProvider");
        refused_for(r#"{"userSettings":{"enableAdc":true}}"#, "userSettings.enableAdc");
        refused_for(r#"{"userSettings":{"enableAdc":"true"}}"#, "userSettings.enableAdc");
        refused_for(r#"{"gcp":{"project":"my-proj"}}"#, "gcp.project");
        for t in ["gemini-api-key", "vertex-ai", "compute-default-credentials", "agent-platform"] {
            refused_for(&format!(r#"{{"security":{{"auth":{{"selectedType":"{t}"}}}}}}"#), "security.auth.selectedType");
        }
    }

    #[test]
    fn a_settings_file_with_the_plan_login_or_plain_preferences_passes() {
        for t in [
            r#"{"colorScheme":"dark","model":"x","trustedWorkspaces":["/w"]}"#,
            r#"{"security":{"auth":{"selectedType":"oauth-personal"}},"hooks":{}}"#,
            r#"{"userSettings":{"enableAdc":false},"gcp":{"project":""},"modelProvider":null}"#,
            "{}",
        ] {
            assert!(check_agy_settings(&file(t)).is_ok(), "{t}");
        }
    }

    #[test]
    fn a_file_that_is_missing_passes_and_one_that_is_not_json_refuses() {
        assert!(check_agy_settings(&[(PathBuf::from("/h/a.json"), None)]).is_ok());
        assert!(matches!(check_agy_settings(&file("{ not json")), Err(BillingError::HarnessConfig(_))));
    }

    #[test]
    fn the_refusal_names_the_file_and_the_key_but_never_the_value() {
        let Err(BillingError::HarnessConfig(m)) = check_agy_settings(&file(r#"{"gcp":{"project":"super-secret-proj"}}"#)) else {
            panic!("should refuse")
        };
        assert!(m.contains("settings.json") && m.contains("gcp.project"));
        assert!(!m.contains("super-secret-proj"));
    }

    #[test]
    fn both_settings_files_under_home_are_read() {
        let dir = tempfile::tempdir().unwrap();
        assert!(check_agy_settings_in(dir.path()).is_ok(), "neither file exists");
        for (i, rel) in [".gemini/antigravity-cli/settings.json", ".gemini/settings.json"].iter().enumerate() {
            let home = tempfile::tempdir().unwrap();
            let p = home.path().join(rel);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, r#"{"gcp":{"project":"p"}}"#).unwrap();
            assert!(check_agy_settings_in(home.path()).is_err(), "file {i} ({rel}) was not read");
        }
    }

    #[test]
    fn guard_before_spawn_runs_every_part() {
        let home = tempfile::tempdir().unwrap();
        let cwd = tempfile::tempdir().unwrap();
        let ok = harness_child_env(pairs(&[("PATH", "/bin")]), &[]);
        assert!(guard_before_spawn(home.path(), cwd.path(), &ok).is_ok());
        let mut bad_env = ok.clone();
        bad_env.insert("GEMINI_API_KEY".into(), "k".into());
        assert!(guard_before_spawn(home.path(), cwd.path(), &bad_env).unwrap_err().contains("GEMINI_API_KEY"));
        let p = home.path().join(".gemini/settings.json");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, r#"{"modelProvider":{"a":1}}"#).unwrap();
        assert!(guard_before_spawn(home.path(), cwd.path(), &ok).unwrap_err().contains("modelProvider"));
    }

    /// Only the plan login passes: a value nobody listed (an API key, Vertex, ADC, one added
    /// next year) refuses, for the new and the legacy key alike.
    #[test]
    fn only_the_plan_login_selected_type_passes() {
        for t in ["gemini-api-key", "vertex-ai", "compute-default-credentials", "cloud-shell", "some-future-type", ""] {
            refused_for(&format!(r#"{{"security":{{"auth":{{"selectedType":"{t}"}}}}}}"#), "security.auth.selectedType");
            refused_for(&format!(r#"{{"selectedAuthType":"{t}"}}"#), "selectedAuthType");
        }
        refused_for(r#"{"security":{"auth":{"selectedType":7}}}"#, "security.auth.selectedType");
        assert!(check_agy_settings(&file(r#"{"selectedAuthType":"oauth-personal"}"#)).is_ok());
        assert!(check_agy_settings(&file(r#"{"security":{"auth":{"selectedType":null}}}"#)).is_ok());
    }

    fn write(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn a_workspace_settings_file_that_routes_to_a_metered_provider_refuses() {
        let home = tempfile::tempdir().unwrap();
        for rel in [".gemini/settings.json", ".gemini/antigravity-cli/settings.json"] {
            let cwd = tempfile::tempdir().unwrap();
            write(cwd.path(), rel, r#"{"gcp":{"project":"p"}}"#);
            let err = check_workspace(cwd.path(), home.path()).unwrap_err().to_string();
            assert!(err.contains("gcp.project"), "{rel}: {err}");
        }
        let clean = tempfile::tempdir().unwrap();
        write(clean.path(), ".gemini/settings.json", r#"{"model":"x"}"#);
        assert!(check_workspace(clean.path(), home.path()).is_ok());
    }

    /// A parent folder's `.env` counts, and so do `.gemini/.env` and the one in home.
    #[test]
    fn a_dotenv_file_that_names_a_google_key_or_project_refuses_without_leaking_the_value() {
        let home = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().join("a").join("b");
        std::fs::create_dir_all(&cwd).unwrap();
        for (dir, rel, line) in [
            (root.path(), ".env", "GEMINI_API_KEY=sk-secret-1"),
            (root.path(), ".gemini/.env", "export GOOGLE_CLOUD_PROJECT=\"proj-secret\""),
            (home.path(), ".env", "AGY_ACP_CCPA_PROJECT = proj-secret"),
            (home.path(), ".gemini/.env", "GOOGLE_GENAI_USE_VERTEXAI=true"),
        ] {
            write(dir, rel, &format!("# comment\nOTHER=1\n{line}\n"));
            let err = check_workspace(&cwd, home.path()).unwrap_err().to_string();
            assert!(!err.contains("secret") && !err.contains("true"), "the value leaked: {err}");
            assert!(err.replace('\\', "/").contains(rel), "{rel} not named: {err}");
            std::fs::remove_file(dir.join(rel)).unwrap();
        }
        write(root.path(), ".env", "GEMINI_API_KEY=\nOTHER=1\n# GOOGLE_API_KEY=x\n");
        assert!(check_workspace(&cwd, home.path()).is_ok(), "empty values and comments name nothing");
    }

    /// The forms a Windows editor or a shell user writes that a plain `NAME=value` match misses.
    #[test]
    fn odd_dotenv_spellings_are_still_caught() {
        let home = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let utf16: Vec<u8> = "GEMINI_API_KEY=k\r\n".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        let cases: [(&str, Vec<u8>); 7] = [
            ("quoted name", b"\"GEMINI_API_KEY\"=k\n".to_vec()),
            ("bare cr", b"A=1\rGEMINI_API_KEY=k\r".to_vec()),
            ("colon form", b"GEMINI_API_KEY: k\n".to_vec()),
            ("bom", b"\xEF\xBB\xBFGEMINI_API_KEY=k\n".to_vec()),
            ("export tab", b"export\tGEMINI_API_KEY=k\n".to_vec()),
            ("utf16", [vec![0xFF, 0xFE], utf16].concat()),
            ("lower case", b"google_api_key = 'k'\r\n".to_vec()),
        ];
        for (what, bytes) in cases {
            std::fs::write(root.path().join(".env"), bytes).unwrap();
            assert!(check_workspace(root.path(), home.path()).is_err(), "{what} passed");
        }
        std::fs::remove_file(root.path().join(".env")).unwrap();
        // A folder named `.env` names nothing.
        std::fs::create_dir(root.path().join(".env")).unwrap();
        assert!(check_workspace(root.path(), home.path()).is_ok());
    }

    #[test]
    fn a_project_given_as_an_object_or_list_still_refuses() {
        refused_for(r#"{"gcp":{"project":{"id":"x"}}}"#, "gcp.project");
        refused_for(r#"{"userSettings":{"enableAdc":["x"]}}"#, "userSettings.enableAdc");
        assert!(check_agy_settings(&file(r#"{"gcp":{"project":{}},"userSettings":{"enableAdc":[]}}"#)).is_ok());
    }

    #[test]
    fn a_dotenv_under_the_childs_own_home_is_checked_too() {
        let os_home = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let cwd = tempfile::tempdir().unwrap();
        write(other.path(), ".gemini/.env", "GEMINI_API_KEY=k\n");
        let env = harness_child_env(pairs(&[("HOME", other.path().to_str().unwrap()), ("PATH", "/bin")]), &[]);
        assert!(guard_before_spawn(os_home.path(), cwd.path(), &env).unwrap_err().contains(".env"));
    }

    #[test]
    fn a_home_handed_to_the_child_is_checked_too() {
        let os_home = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let cwd = tempfile::tempdir().unwrap();
        write(other.path(), ".gemini/settings.json", r#"{"modelProvider":{"a":1}}"#);
        let env = harness_child_env(pairs(&[("USERPROFILE", other.path().to_str().unwrap()), ("PATH", "/bin")]), &[]);
        assert!(guard_before_spawn(os_home.path(), cwd.path(), &env).unwrap_err().contains("modelProvider"));
    }

    /// The real command, not a copy of its logic: run this test binary as the child with a
    /// credential in the parent's env and read back what the child sees.
    #[test]
    fn the_spawned_child_starts_from_an_empty_env() {
        const DUMP: &str = "CC_TEST_DUMP_CHILD_ENV";
        if std::env::var_os(DUMP).is_some() {
            let mut keys: Vec<String> = std::env::vars().map(|(k, _)| k).collect();
            keys.sort();
            println!("ENVKEYS:{}", keys.join(","));
            return;
        }
        let exe = std::env::current_exe().unwrap();
        let ambient = pairs(&[("PATH", &std::env::var("PATH").unwrap_or_default()), ("GEMINI_API_KEY", "sk-leak"), ("GOOGLE_CLOUD_PROJECT", "p")]);
        let mut child_env = harness_child_env(ambient, &[]);
        // The dump switch and the SYSTEMROOT a Windows exe needs to start are test-only additions.
        child_env.insert(DUMP.to_string(), "1".to_string());
        if let Ok(sr) = std::env::var("SYSTEMROOT") {
            child_env.insert("SYSTEMROOT".to_string(), sr);
        }
        // No variable is set in this process: the test's own env already holds names outside the
        // allowlist (USERNAME, OS, CARGO_*, ...), and a child that inherited the parent shows them.
        let me = "chat::billing_harness::tests::the_spawned_child_starts_from_an_empty_env";
        let out = agent_command(exe.as_os_str(), &[me, "--exact", "--nocapture"], &child_env)
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        // Anywhere in a line: with one test thread libtest prints "test <name> ... " before the output.
        let keys = text.lines().find_map(|l| l.split_once("ENVKEYS:").map(|(_, rest)| rest)).unwrap_or_else(|| panic!("child printed no env: {text}"));
        let keys: Vec<&str> = keys.split(',').collect();
        for k in NEVER_IN_CHILD {
            assert!(!keys.iter().any(|have| have.eq_ignore_ascii_case(k)), "{k} reached the child: {keys:?}");
        }
        assert!(keys.contains(&"AGY_CLI_DISABLE_AUTO_UPDATE"), "{keys:?}");
        // `__CF_USER_TEXT_ENCODING` is added by macOS to every process, not by us.
        assert!(
            keys.iter().all(|k| allowed(k) || *k == DUMP || k.starts_with("__CF")),
            "something outside the allowlist reached the child: {keys:?}"
        );
        assert!(std::env::vars().any(|(k, _)| !allowed(&k)), "the test process has no non-allowlisted variable, so this proves nothing");
    }
}
