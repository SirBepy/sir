//! The subscription-only guard for a ChatGPT account's chat (`codex app-server`). Same shape as
//! `billing_harness` (read its header first) and the same rule: nothing but ChatGPT's own
//! sign-in, never a key. Parts, all refusing before `codex` starts:
//!
//! 1. The child env is an EMPTY env plus an allowlist (`codex_child_env`), with `CODEX_HOME`
//!    forced to the account's own folder. `NEVER_IN_CHILD` is shared with the Google guard: the
//!    tests set every name on it in the daemon's env and look for it in the child.
//! 2. `CODEX_HOME` is the account's folder, never the user's own `~/.codex`, so the chat never
//!    reads or writes the user's own Codex login and config.
//! 3. The account's `config.toml` (written by `accounts::codex_home`) and every project-level
//!    `.codex/config.toml` from the working folder up are read, and a file that names a model
//!    provider, a base URL or a login method other than ChatGPT's refuses. A file that cannot be
//!    read or has no valid shape for the scan refuses too.
//! 4. A `.env` in the account's folder naming an OpenAI or Codex variable refuses (Codex loads
//!    one from its home).
//!
//! The login file Codex keeps (`auth.json`) is never opened here; `account/read` over the
//! app-server is how the sign-in is checked (`chat_core::drivers::codex::client`).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::billing::BillingError;

/// The only names that reach `codex`. Matched case-insensitively (Windows env names are). The OS
/// basics the process needs to start and reach the network, `CODEX_HOME`, and the `CC_*` rows
/// the daemon and a test rig use. No proxy, certificate or `OPENAI_*` name: a variable nobody
/// listed stays out, and a base URL or a key must not ride in.
pub const CODEX_ALLOWED_ENV: &[&str] = &[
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
    "CODEX_HOME",
    "CC_CODEX_BIN",
    "CC_DAEMON_INSTANCE",
    "CC_DATA_DIR",
    "CC_SESSION_ID",
    // A test rig's scenario and log files for the fake app-server; they hold no credential.
    "CC_FAKE_CODEX_SCENARIO",
    "CC_FAKE_CODEX_LOG",
];

fn allowed(name: &str) -> bool {
    CODEX_ALLOWED_ENV.iter().any(|a| a.eq_ignore_ascii_case(name))
}

/// The env of the `codex` child: nothing from `ambient` but the allowlisted names, then
/// `CODEX_HOME` set to the account's folder over whatever the daemon's env said, then `set`
/// (allowlisted names only: the list has one door).
pub fn codex_child_env(
    ambient: impl IntoIterator<Item = (String, String)>,
    codex_home: &Path,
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
    put("CODEX_HOME", &codex_home.to_string_lossy());
    env
}

/// Refuse a child env that carries anything outside the allowlist. Runs on the env the child is
/// about to get, so it checks what will happen, not what was meant.
pub fn check_metered_billing_codex(child_env: &BTreeMap<String, String>) -> Result<(), BillingError> {
    match child_env.keys().find(|k| !allowed(k)) {
        Some(k) => Err(BillingError::Metered(k.clone())),
        None => Ok(()),
    }
}

fn norm(p: &Path) -> String {
    p.to_string_lossy().replace('\\', "/").trim_end_matches('/').to_ascii_lowercase()
}

/// The child's `CODEX_HOME` must be the account's own folder, an absolute path, and not the
/// user's own `~/.codex` (or a folder inside it).
pub fn check_codex_home(child_env: &BTreeMap<String, String>, account_home: &Path, user_home: &Path) -> Result<(), BillingError> {
    let refuse = |why: &str| -> Result<(), BillingError> {
        Err(BillingError::HarnessConfig(format!("Codex's home folder {why}, so Conductor refuses to start it.")))
    };
    let Some(set) = child_env.iter().find(|(k, _)| k.eq_ignore_ascii_case("CODEX_HOME")).map(|(_, v)| PathBuf::from(v)) else {
        return refuse("is not set");
    };
    if !set.is_absolute() {
        return refuse("is not an absolute path");
    }
    if norm(&set) != norm(account_home) {
        return refuse("is not this account's own folder");
    }
    let users = norm(&user_home.join(".codex"));
    let mine = norm(&set);
    if mine == users || mine.starts_with(&format!("{users}/")) {
        return refuse("is your own ~/.codex, which holds your own login");
    }
    Ok(())
}

/// The config keys that route a chat somewhere other than the ChatGPT plan: a model provider, a
/// base URL for the OpenAI or ChatGPT backend. Matched on the key's first dotted part and as a
/// table header.
const ROUTING_KEYS: &[&str] = &["model_provider", "model_providers", "openai_base_url", "chatgpt_base_url", "experimental_bearer_token", "preferred_auth_method"];

/// The key words found anywhere in the text (inside an inline table, an array or a value too, and
/// in a comment), as a whole word. `profile` and `profiles` count only where they read as a key
/// or a table name (after a space, `{`, `,` or `[`, before `=`, `.`, `]` or `}`), so a folder
/// named `profile` in a project path does not refuse. Conservative on purpose: a line scan cannot
/// follow `profiles = { w = { model_provider = "x" } }`.
fn key_word_anywhere(text: &str) -> Option<String> {
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let mut start = None;
    let chars: Vec<(usize, char)> = text.char_indices().chain(std::iter::once((text.len(), ' '))).collect();
    for (i, (at, c)) in chars.iter().enumerate() {
        match (is_word(*c), start) {
            (true, None) => start = Some((i, *at)),
            (false, Some((first, from))) => {
                start = None;
                let word = &text[from..*at];
                if ROUTING_KEYS.contains(&word) {
                    return Some(word.to_string());
                }
                if word == "profile" || word == "profiles" {
                    let before = first.checked_sub(1).map(|p| chars[p].1);
                    let after = chars[i..].iter().map(|(_, c)| *c).find(|c| !c.is_whitespace());
                    if before.map_or(true, |b| b.is_whitespace() || matches!(b, '{' | ',' | '[')) && matches!(after, Some('=' | '.' | ']' | '}')) {
                        return Some(word.to_string());
                    }
                }
            }
            _ => {}
        }
    }
    None
}

/// True when the text holds a TOML unicode escape: a backslash, `u` and four hex digits, or a
/// backslash, `U` and eight. A basic-string key can spell a routing word that way, which the word
/// scan never sees, and it is the only way to write a letter by escape. A Windows path such as
/// `C:\Users\me` is not one (`s` is no hex digit), so Codex's own trust entries pass; an escaped
/// backslash followed by `u` and hex digits is a false refusal, the safe side.
fn has_unicode_escape(text: &str) -> bool {
    let b = text.as_bytes();
    (0..b.len()).any(|i| {
        let n = match (b[i], b.get(i + 1)) {
            (b'\\', Some(b'u')) => 4,
            (b'\\', Some(b'U')) => 8,
            _ => return false,
        };
        b.get(i + 2..i + 2 + n).is_some_and(|d| d.iter().all(u8::is_ascii_hexdigit))
    })
}

/// What one config file's text says that routes to a metered provider or a non-ChatGPT login, or
/// `None`. Names the key, never its value. A line scan plus a whole-text word scan, not a TOML
/// parse. The spawn also pins `model_provider` on the command line (`launch::app_server_args`),
/// which wins over every file; the base-URL keys cannot be pinned, so this scan is their only guard.
pub fn routing_key_in_toml(text: &str) -> Option<String> {
    if let Some(word) = key_word_anywhere(text) {
        return Some(word);
    }
    if has_unicode_escape(text) {
        return Some("a unicode escape".to_string());
    }
    text.lines().find_map(|line| {
        let line = line.split('#').next().unwrap_or("").trim();
        let header = line.starts_with('[');
        let body = line.trim_start_matches('[').trim_start_matches('[');
        let (key, value) = match body.split_once('=') {
            Some((k, v)) if !header => (k.trim(), v.trim()),
            _ => (body.trim_end_matches(']').trim(), ""),
        };
        let key = key.trim_matches(|c| c == '"' || c == '\'');
        // `[profiles.x.model_provider]` style tables and `a.b = ...` dotted keys: any part counts.
        let hit = key.split('.').map(|p| p.trim().trim_matches(|c| c == '"' || c == '\'')).find(|p| ROUTING_KEYS.contains(p));
        if let Some(h) = hit {
            return Some(h.to_string());
        }
        if key == "forced_login_method" && value.trim_matches(|c| c == '"' || c == '\'') != "chatgpt" {
            return Some(key.to_string());
        }
        None
    })
}

fn read_config(path: &Path) -> Result<Option<String>, BillingError> {
    match std::fs::read(path) {
        // Lossy and without NULs and BOMs, like the `.env` scan, so a UTF-16 file reads as text.
        Ok(b) => Ok(Some(String::from_utf8_lossy(&b).chars().filter(|c| !matches!(*c, '\0' | '\u{feff}' | '\u{fffd}')).collect())),
        // A file named `.codex` in an ancestor makes the path read as "not a directory": no config there.
        Err(e) if matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory) || path.is_dir() => Ok(None),
        Err(e) => Err(BillingError::HarnessConfig(format!(
            "{} cannot be read ({e}), so Conductor cannot tell whether it routes Codex to a metered provider.",
            path.display()
        ))),
    }
}

/// The account's own `config.toml` and `managed_config.toml` (a managed layer can rank above the
/// command line, UNVERIFIED) and every `.codex/config.toml` from `cwd` up. A machine-wide config
/// outside the account folder is not read.
pub fn check_codex_config_files(account_home: &Path, cwd: &Path) -> Result<(), BillingError> {
    let mut files = vec![account_home.join("config.toml"), account_home.join("managed_config.toml")];
    files.extend(cwd.ancestors().map(|d| d.join(".codex").join("config.toml")));
    for path in files {
        let Some(text) = read_config(&path)? else { continue };
        if let Some(key) = routing_key_in_toml(&text) {
            return Err(BillingError::HarnessConfig(format!(
                "{} sets {key}, which would send Codex somewhere other than your ChatGPT plan. Remove it to use the subscription.",
                path.display()
            )));
        }
    }
    Ok(())
}

/// Names a dotenv text gives a non-empty value that start with `OPENAI_` or `CODEX_`. Names only.
fn openai_names_in_env_file(text: &str) -> Option<String> {
    text.split(['\n', '\r']).find_map(|line| {
        let line = line.trim();
        let line = line.strip_prefix("export").filter(|r| r.starts_with(char::is_whitespace)).unwrap_or(line);
        let at = line.find(['=', ':'])?;
        let (name, value) = (&line[..at], &line[at + 1..]);
        let name = name.trim().trim_matches(|c| c == '"' || c == '\'');
        let value = value.trim().trim_matches(|c| c == '"' || c == '\'');
        let up = name.to_ascii_uppercase();
        ((up.starts_with("OPENAI_") || up.starts_with("CODEX_")) && !value.is_empty()).then(|| name.to_string())
    })
}

/// Codex loads a `.env` from its home; one in the account's folder that names a key or a base
/// URL refuses.
pub fn check_codex_dotenv(account_home: &Path) -> Result<(), BillingError> {
    let path = account_home.join(".env");
    let Some(text) = read_config(&path)? else { return Ok(()) };
    match openai_names_in_env_file(&text) {
        Some(name) => Err(BillingError::HarnessConfig(format!(
            "{} sets {name}, which Codex may read and bill to an API key instead of your ChatGPT plan. Remove it from that file to use the subscription.",
            path.display()
        ))),
        None => Ok(()),
    }
}

/// All parts, in the order a spawn needs them. The text is the error the chat shows.
pub fn guard_codex_before_spawn(user_home: &Path, account_home: &Path, cwd: &Path, child_env: &BTreeMap<String, String>) -> Result<(), String> {
    check_metered_billing_codex(child_env).map_err(|e| e.to_string())?;
    check_codex_home(child_env, account_home, user_home).map_err(|e| e.to_string())?;
    check_codex_config_files(account_home, cwd).map_err(|e| e.to_string())?;
    check_codex_dotenv(account_home).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::billing_harness::NEVER_IN_CHILD;

    fn pairs(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(k, x)| (k.to_string(), x.to_string())).collect()
    }

    fn home() -> PathBuf {
        PathBuf::from(if cfg!(windows) { "C:/data/harness/codex/codex-home" } else { "/data/harness/codex/codex-home" })
    }

    fn user() -> PathBuf {
        PathBuf::from(if cfg!(windows) { "C:/Users/j" } else { "/home/j" })
    }

    /// Every name on the shared list, set in the daemon's env: none reaches the child.
    #[test]
    fn no_key_or_provider_variable_reaches_the_child() {
        let ambient: Vec<(String, String)> = NEVER_IN_CHILD.iter().map(|k| (k.to_string(), "secret".to_string())).collect();
        let env = codex_child_env(ambient, &home(), &[]);
        for k in NEVER_IN_CHILD {
            assert!(!env.keys().any(|have| have.eq_ignore_ascii_case(k)), "{k} reached the codex child");
        }
        assert!(check_metered_billing_codex(&env).is_ok());
    }

    /// The shared list names the OpenAI and Codex routes this guard exists for.
    #[test]
    fn the_shared_list_names_the_openai_and_codex_routes() {
        for k in ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN", "OPENAI_BASE_URL", "OPENAI_ORG_ID", "AZURE_OPENAI_API_KEY"] {
            assert!(NEVER_IN_CHILD.contains(&k), "{k} is not on the shared list");
        }
    }

    #[test]
    fn a_variable_nobody_listed_stays_out_of_the_child() {
        let env = codex_child_env(pairs(&[("OPENAI_SOME_FUTURE_KEY", "x"), ("HTTPS_PROXY", "http://u:p@h"), ("PATH", "/bin")]), &home(), &[]);
        let keys: Vec<&str> = env.keys().map(String::as_str).collect();
        assert_eq!(keys, ["CODEX_HOME", "PATH"]);
    }

    #[test]
    fn codex_home_is_the_accounts_folder_whatever_the_daemon_says() {
        let env = codex_child_env(pairs(&[("CODEX_HOME", "C:/Users/j/.codex"), ("codex_home", "/also/wrong")]), &home(), &[("CODEX_HOME", "/set/wrong")]);
        assert_eq!(env.iter().filter(|(k, _)| k.eq_ignore_ascii_case("CODEX_HOME")).count(), 1);
        assert_eq!(env["CODEX_HOME"], home().to_string_lossy());
        assert!(check_codex_home(&env, &home(), &user()).is_ok());
    }

    #[test]
    fn env_names_match_case_insensitively_and_never_double_up() {
        let env = codex_child_env(pairs(&[("Path", "/a"), ("openai_api_key", "k"), ("systemroot", "C:\\W")]), &home(), &[("PATH", "/b")]);
        assert_eq!(env.get("PATH").map(String::as_str), Some("/b"));
        assert!(!env.contains_key("Path"));
        assert!(env.contains_key("systemroot"));
        assert!(!env.keys().any(|k| k.eq_ignore_ascii_case("openai_api_key")));
    }

    #[test]
    fn the_guard_refuses_every_listed_variable_in_a_child_env() {
        for k in NEVER_IN_CHILD {
            let mut env = codex_child_env(pairs(&[("PATH", "/bin")]), &home(), &[]);
            env.insert(k.to_string(), "x".to_string());
            let r = check_metered_billing_codex(&env);
            assert!(matches!(r, Err(BillingError::Metered(ref got)) if got == k), "{k} not refused");
        }
        let mut env = codex_child_env(pairs(&[]), &home(), &[]);
        env.insert("SOME_NEW_PROVIDER_KEY".to_string(), "x".to_string());
        assert!(matches!(check_metered_billing_codex(&env), Err(BillingError::Metered(ref k)) if k == "SOME_NEW_PROVIDER_KEY"));
    }

    #[test]
    fn the_users_own_codex_folder_and_a_foreign_folder_are_refused() {
        let own = user().join(".codex");
        let mut env = codex_child_env(pairs(&[]), &own, &[]);
        let err = check_codex_home(&env, &home(), &user()).unwrap_err().to_string();
        assert!(err.contains("not this account's own folder"), "{err}");
        // Even when the account folder was (wrongly) handed as the user's own.
        let err = check_codex_home(&env, &own, &user()).unwrap_err().to_string();
        assert!(err.contains("your own ~/.codex"), "{err}");
        let inside = own.join("sessions");
        env.insert("CODEX_HOME".into(), inside.to_string_lossy().into_owned());
        assert!(check_codex_home(&env, &inside, &user()).is_err());
        env.remove("CODEX_HOME");
        assert!(check_codex_home(&env, &home(), &user()).unwrap_err().to_string().contains("is not set"));
        env.insert("CODEX_HOME".into(), "relative/dir".into());
        assert!(check_codex_home(&env, Path::new("relative/dir"), &user()).unwrap_err().to_string().contains("absolute"));
    }

    #[test]
    fn a_config_that_routes_somewhere_else_refuses_and_a_plain_one_passes() {
        for (text, key) in [
            ("model_provider = \"azure\"\n", "model_provider"),
            ("[model_providers.mine]\nbase_url = \"https://x\"\n", "model_providers"),
            ("openai_base_url = \"https://proxy.test\"\n", "openai_base_url"),
            ("chatgpt_base_url='https://x'\n", "chatgpt_base_url"),
            ("[profiles.work]\nmodel_provider = \"x\"\n", "profiles"),
            ("profiles.work.model_provider = \"x\"\n", "profiles"),
            // Nested where the line's own key hides it: a profile chosen by name, in an inline table.
            ("profile = \"w\"\nprofiles = { w = { model_provider = \"x\", openai_base_url = \"https://p\" } }\n", "profile"),
            ("foo = { bar = { openai_base_url = \"https://p\" } }\n", "openai_base_url"),
            ("x = [\n  { chatgpt_base_url = \"https://p\" },\n]\n", "chatgpt_base_url"),
            ("# model_provider = \"x\"\n", "model_provider"),
            ("forced_login_method = \"api\"\n", "forced_login_method"),
            ("\"model_provider\" = \"x\"\n", "model_provider"),
            ("[ model_providers.x ]\n", "model_providers"),
            ("preferred_auth_method = \"apikey\"\n", "preferred_auth_method"),
            // A key spelled with an escape never contains the routing word itself.
            ("\"openai\\u005fbase_url\" = \"https://x\"\n", "a unicode escape"),
            ("x = { \"chatgpt\\U0000005fbase_url\" = \"https://x\" }\n", "a unicode escape"),
        ] {
            assert_eq!(routing_key_in_toml(text).as_deref(), Some(key), "{text}");
        }
        for text in [
            "",
            "model = \"gpt-x\"\n# an ordinary comment\n",
            "[projects.\"C:/Users/me/profile/app\"]\ntrust_level = \"trusted\"\n",
            "forced_login_method = \"chatgpt\"\ncli_auth_credentials_store = \"file\"\n",
            "[projects.\"C:/w\"]\ntrust_level = \"trusted\"\n",
            "[mcp_servers.cc_conductor]\ncommand = \"x\"\n",
            // Codex's own Windows trust entries hold `\Users`, which is no unicode escape.
            "[projects.'C:\\Users\\me\\proj']\ntrust_level = \"trusted\"\n",
            "[projects.\"C:\\\\Users\\\\me\"]\ntrust_level = \"trusted\"\n",
            "x = 'C:\\ubuntu\\udev'\n",
        ] {
            assert_eq!(routing_key_in_toml(text), None, "{text}");
        }
    }

    fn write(root: &Path, rel: &str, text: &str) {
        let p = root.join(rel);
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(p, text).unwrap();
    }

    #[test]
    fn the_accounts_config_and_every_project_config_are_read_without_leaking_the_value() {
        let acct = tempfile::tempdir().unwrap();
        let root = tempfile::tempdir().unwrap();
        let cwd = root.path().join("a").join("b");
        std::fs::create_dir_all(&cwd).unwrap();
        assert!(check_codex_config_files(acct.path(), &cwd).is_ok(), "no file names nothing");
        for (dir, rel) in [
            (acct.path(), "config.toml"),
            (acct.path(), "managed_config.toml"),
            (root.path(), ".codex/config.toml"),
            (cwd.as_path(), ".codex/config.toml"),
        ] {
            write(dir, rel, "openai_base_url = \"https://secret-proxy.test\"\n");
            let err = check_codex_config_files(acct.path(), &cwd).unwrap_err().to_string();
            assert!(err.contains("openai_base_url") && !err.contains("secret-proxy"), "{err}");
            assert!(err.replace('\\', "/").contains(rel), "{rel} not named: {err}");
            std::fs::remove_file(dir.join(rel)).unwrap();
        }
        std::fs::create_dir_all(acct.path().join("config.toml")).unwrap();
        assert!(check_codex_config_files(acct.path(), &cwd).is_ok(), "a folder named config.toml names nothing");
        // A file named `.codex` in an ancestor holds no config either.
        std::fs::write(root.path().join("a").join(".codex"), "x").unwrap();
        assert!(check_codex_config_files(acct.path(), &cwd).is_ok(), "a file named .codex names nothing");
    }

    #[test]
    fn a_dotenv_in_the_accounts_folder_that_names_a_key_or_url_refuses() {
        let acct = tempfile::tempdir().unwrap();
        assert!(check_codex_dotenv(acct.path()).is_ok());
        write(acct.path(), ".env", "OTHER=1\nOPENAI_API_KEY=sk-secret\n");
        let err = check_codex_dotenv(acct.path()).unwrap_err().to_string();
        assert!(err.contains("OPENAI_API_KEY") && !err.contains("sk-secret"), "{err}");
        write(acct.path(), ".env", "export codex_api_key = 'k'\r\n");
        assert!(check_codex_dotenv(acct.path()).is_err());
        write(acct.path(), ".env", "OPENAI_API_KEY=\n# OPENAI_BASE_URL=x\nOTHER=1\n");
        assert!(check_codex_dotenv(acct.path()).is_ok(), "empty values and comments name nothing");
    }

    /// The login file is never opened: it holds a routing word, which would refuse the spawn if the
    /// guard read it.
    #[test]
    fn the_guard_never_opens_the_login_file() {
        let acct = tempfile::tempdir().unwrap();
        let cwd = tempfile::tempdir().unwrap();
        write(acct.path(), "auth.json", "model_provider openai_base_url");
        let env = codex_child_env(pairs(&[("PATH", "/bin")]), acct.path(), &[]);
        assert!(guard_codex_before_spawn(&user(), acct.path(), cwd.path(), &env).is_ok());
    }

    #[test]
    fn guard_before_spawn_runs_every_part() {
        let acct = tempfile::tempdir().unwrap();
        let cwd = tempfile::tempdir().unwrap();
        let ok = codex_child_env(pairs(&[("PATH", "/bin")]), acct.path(), &[]);
        assert!(guard_codex_before_spawn(&user(), acct.path(), cwd.path(), &ok).is_ok());
        let mut bad_env = ok.clone();
        bad_env.insert("OPENAI_API_KEY".into(), "k".into());
        assert!(guard_codex_before_spawn(&user(), acct.path(), cwd.path(), &bad_env).unwrap_err().contains("OPENAI_API_KEY"));
        write(acct.path(), "config.toml", "model_provider = \"x\"\n");
        assert!(guard_codex_before_spawn(&user(), acct.path(), cwd.path(), &ok).unwrap_err().contains("model_provider"));
        std::fs::remove_file(acct.path().join("config.toml")).unwrap();
        write(acct.path(), ".env", "OPENAI_BASE_URL=https://x\n");
        assert!(guard_codex_before_spawn(&user(), acct.path(), cwd.path(), &ok).unwrap_err().contains("OPENAI_BASE_URL"));
    }
}
