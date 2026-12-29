//! The Codex launch path: the argv, the `codex.cmd` shell line, the guarded command, and (on
//! Windows) a real batch shim run through `cmd.exe` and ended as a tree.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use super::launch::{app_server_args, guarded_command, guarded_login_command, is_cmd_script, launch_command, login_args, windows_shell_line};
use crate::chat::billing_harness::NEVER_IN_CHILD;

#[test]
fn the_argv_pins_the_store_and_the_provider_then_the_subcommand_and_the_login_method_in_plain_words() {
    assert_eq!(
        app_server_args(),
        ["-c", "cli_auth_credentials_store=file", "-c", "model_provider=openai", "app-server", "--forced-login-method", "chatgpt"]
    );
}

#[test]
fn a_batch_script_is_told_from_a_program() {
    for (p, want) in [("C:/n/codex.cmd", true), ("C:/n/CODEX.CMD", true), ("x.bat", true), ("C:/n/codex.exe", false), ("/usr/bin/codex", false)] {
        assert_eq!(is_cmd_script(Path::new(p)), want, "{p}");
    }
}

/// The wrapped form `cmd /s` strips one pair of quotes from, so a path with spaces survives.
#[test]
fn the_windows_shell_line_wraps_the_whole_line_in_one_more_pair_of_quotes() {
    let line = windows_shell_line(Path::new("C:\\Program Files\\nvm\\v22\\codex.cmd"), &app_server_args()).unwrap();
    assert_eq!(
        line,
        "\"\"C:\\Program Files\\nvm\\v22\\codex.cmd\" -c cli_auth_credentials_store=file -c model_provider=openai app-server --forced-login-method chatgpt\""
    );
}

#[test]
fn the_windows_shell_line_refuses_what_cmd_would_expand_or_split() {
    let ok = ["app-server".to_string()];
    for bad in ["C:\\a\"b\\codex.cmd", "C:\\%PATH%\\codex.cmd", "C:\\a\nb\\codex.cmd", "C:\\a!b\\codex.cmd"] {
        assert!(windows_shell_line(Path::new(bad), &ok).is_err(), "{bad:?}");
    }
    for bad in ["a b", "a&b", "a|b", "a\"b", "a^b", "%X%", "a>b", ""] {
        assert!(windows_shell_line(Path::new("C:\\n\\codex.cmd"), &[bad.to_string()]).is_err(), "{bad:?}");
    }
}

fn ambient_with_every_secret() -> Vec<(String, String)> {
    let mut v: Vec<(String, String)> = NEVER_IN_CHILD.iter().map(|k| (k.to_string(), "sk-leak".to_string())).collect();
    v.push(("PATH".into(), std::env::var("PATH").unwrap_or_default()));
    v.push(("CODEX_HOME".into(), "C:/Users/j/.codex".into()));
    v
}

/// The command a spawn would run: the account's folder as `CODEX_HOME`, no name outside the
/// allowlist, the fixed argv, the working folder.
#[test]
fn the_guarded_command_carries_only_the_allowlisted_env_and_the_accounts_own_codex_home() {
    let acct = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let bin = Path::new("/opt/codex/codex");
    let cmd = guarded_command(bin, acct.path(), cwd.path(), ambient_with_every_secret()).unwrap();
    let std = cmd.as_std();
    assert_eq!(std.get_program(), bin.as_os_str());
    assert_eq!(std.get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>(), app_server_args());
    assert_eq!(std.get_current_dir(), Some(cwd.path()));
    let envs: BTreeMap<String, String> =
        std.get_envs().filter_map(|(k, v)| v.map(|v| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))).collect();
    for k in NEVER_IN_CHILD {
        assert!(!envs.keys().any(|have| have.eq_ignore_ascii_case(k)), "{k} reached the command");
    }
    assert_eq!(envs["CODEX_HOME"], acct.path().join("codex-home").to_string_lossy());
    assert!(acct.path().join("codex-home").join("config.toml").is_file());
    assert!(crate::chat::billing::check_metered_billing_codex(&envs).is_ok());
}

/// The sign-in is the plain `codex login` under the account's own `CODEX_HOME` and the same
/// allowlisted env, so the login lands in the account's folder and never in the user's `~/.codex`.
#[test]
fn the_login_command_is_codex_login_under_the_accounts_own_codex_home() {
    assert_eq!(login_args(), ["login"]);
    let acct = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let cmd = guarded_login_command(Path::new("/opt/codex/codex"), acct.path(), cwd.path(), ambient_with_every_secret()).unwrap();
    let std = cmd.as_std();
    assert_eq!(std.get_args().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>(), ["login"]);
    let envs: BTreeMap<String, String> =
        std.get_envs().filter_map(|(k, v)| v.map(|v| (k.to_string_lossy().into_owned(), v.to_string_lossy().into_owned()))).collect();
    assert_eq!(envs["CODEX_HOME"], acct.path().join("codex-home").to_string_lossy());
    for k in NEVER_IN_CHILD {
        assert!(!envs.keys().any(|have| have.eq_ignore_ascii_case(k)), "{k} reached the login");
    }
}

/// A refusal builds no command at all.
#[test]
fn a_project_config_that_routes_elsewhere_refuses_before_any_command_exists() {
    let acct = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(cwd.path().join(".codex")).unwrap();
    std::fs::write(cwd.path().join(".codex").join("config.toml"), "model_provider = \"mine\"\n").unwrap();
    let err = guarded_command(Path::new("/opt/codex/codex"), acct.path(), cwd.path(), Vec::<(String, String)>::new()).unwrap_err();
    assert!(err.contains("model_provider"), "{err}");
}

#[test]
fn an_env_file_in_the_accounts_folder_that_names_a_key_refuses() {
    let acct = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let home = acct.path().join("codex-home");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::write(home.join(".env"), "OPENAI_API_KEY=sk-x\n").unwrap();
    let err = guarded_command(Path::new("/opt/codex/codex"), acct.path(), cwd.path(), Vec::<(String, String)>::new()).unwrap_err();
    assert!(err.contains("OPENAI_API_KEY") && !err.contains("sk-x"), "{err}");
}

/// Not a test of its own: the test binary run as the child prints the env names it sees.
#[test]
fn dump_env_child() {
    if std::env::var_os("CC_TEST_DUMP_CODEX_CHILD_ENV").is_none() {
        return;
    }
    let mut keys: Vec<String> = std::env::vars().map(|(k, _)| k).collect();
    keys.sort();
    println!("ENVKEYS:{}", keys.join(","));
}

/// The real command, not a copy of its logic: run this test binary through `launch_command` with
/// every secret in the parent's ambient env and read back what the child sees.
#[tokio::test]
async fn the_spawned_child_starts_from_an_empty_env_with_only_codex_home_added() {
    let acct = tempfile::tempdir().unwrap();
    let cwd = tempfile::tempdir().unwrap();
    let home = acct.path().join("codex-home");
    let mut env = crate::chat::billing::codex_child_env(ambient_with_every_secret(), &home, &[]);
    // The dump switch and the SYSTEMROOT a Windows exe needs to start are test-only additions.
    env.insert("CC_TEST_DUMP_CODEX_CHILD_ENV".into(), "1".into());
    if let Ok(sr) = std::env::var("SYSTEMROOT") {
        env.insert("SYSTEMROOT".into(), sr);
    }
    let me = "chat_core::drivers::codex::launch_tests::dump_env_child".to_string();
    let args = vec![me, "--exact".to_string(), "--nocapture".to_string()];
    let out = launch_command(&std::env::current_exe().unwrap(), &args, &env, cwd.path()).unwrap().output().await.unwrap();
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let keys = text.lines().find_map(|l| l.split_once("ENVKEYS:").map(|(_, rest)| rest)).unwrap_or_else(|| panic!("child printed no env: {text}"));
    let keys: Vec<&str> = keys.split(',').collect();
    for k in NEVER_IN_CHILD {
        assert!(!keys.iter().any(|have| have.eq_ignore_ascii_case(k)), "{k} reached the child: {keys:?}");
    }
    assert!(keys.contains(&"CODEX_HOME"), "{keys:?}");
    let allowed: Vec<&str> = crate::chat::billing_codex::CODEX_ALLOWED_ENV.to_vec();
    // `__CF_USER_TEXT_ENCODING` is added by macOS to every process, not by us.
    assert!(
        keys.iter().all(|k| allowed.iter().any(|a| a.eq_ignore_ascii_case(k)) || *k == "CC_TEST_DUMP_CODEX_CHILD_ENV" || k.starts_with("__CF")),
        "something outside the allowlist reached the child: {keys:?}"
    );
    assert!(std::env::vars().any(|(k, _)| !allowed.iter().any(|a| a.eq_ignore_ascii_case(&k))), "the test process has no other variable, so this proves nothing");
}

#[cfg(windows)]
mod windows_shell {
    use super::*;

    fn write_script(dir: &Path, name: &str, body: &str) -> PathBuf {
        std::fs::create_dir_all(dir).unwrap();
        let p = dir.join(name);
        std::fs::write(&p, body).unwrap();
        p
    }

    fn windows_env(home: &str) -> BTreeMap<String, String> {
        let mut env = BTreeMap::new();
        for k in ["SYSTEMROOT", "COMSPEC", "PATH", "PATHEXT"] {
            if let Ok(v) = std::env::var(k) {
                env.insert(k.to_string(), v);
            }
        }
        env.insert("CODEX_HOME".into(), home.into());
        env
    }

    /// `codex.cmd` in a folder with spaces, started the way the app starts it: the arguments and
    /// `CODEX_HOME` arrive intact.
    #[tokio::test]
    async fn a_codex_cmd_in_a_folder_with_spaces_runs_through_the_shell_with_its_arguments() {
        let root = tempfile::tempdir().unwrap();
        let script = write_script(&root.path().join("Program Files (x86)").join("nvm v22"), "codex.cmd", "@echo off\r\necho ARGS=%*\r\necho HOME=%CODEX_HOME%\r\n");
        let env = windows_env("C:\\data dir\\codex-home");
        let out = launch_command(&script, &app_server_args(), &env, root.path()).unwrap().output().await.unwrap();
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        assert!(text.contains("ARGS=-c cli_auth_credentials_store=file -c model_provider=openai app-server --forced-login-method chatgpt"), "{text}");
        assert!(text.contains("HOME=C:\\data dir\\codex-home"), "{text}");
        assert!(out.status.success());
    }

    fn process_table() -> Vec<(u32, u32)> {
        use windows::Win32::Foundation::CloseHandle;
        use windows::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
        let mut rows = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).unwrap();
            let mut e = PROCESSENTRY32W { dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
            if Process32FirstW(snap, &mut e).is_ok() {
                loop {
                    rows.push((e.th32ParentProcessID, e.th32ProcessID));
                    if Process32NextW(snap, &mut e).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
        rows
    }

    fn descendants(root: u32) -> Vec<u32> {
        let table = process_table();
        let mut found = vec![root];
        let mut i = 0;
        while i < found.len() {
            let parent = found[i];
            for (ppid, pid) in &table {
                if *ppid == parent && !found.contains(pid) {
                    found.push(*pid);
                }
            }
            i += 1;
        }
        found.remove(0);
        found
    }

    /// The pin behind `AppServerClient::kill`: a shim that starts a grandchild (cmd, then the real
    /// program) is ended whole, not just its top process.
    #[tokio::test]
    async fn ending_the_server_ends_the_whole_tree_under_codex_cmd() {
        let root = tempfile::tempdir().unwrap();
        let script = write_script(root.path(), "codex.cmd", "@echo off\r\nstart \"\" /b ping -n 60 127.0.0.1 >nul\r\nping -n 60 127.0.0.1 >nul\r\n");
        let env = windows_env("C:\\data\\codex-home");
        let mut cmd = launch_command(&script, &app_server_args(), &env, root.path()).unwrap();
        let mut child = cmd.kill_on_drop(true).spawn().unwrap();
        let pid = child.id().unwrap();
        let mut tree = Vec::new();
        for _ in 0..50 {
            tree = descendants(pid);
            if tree.len() >= 2 {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        assert!(tree.len() >= 2, "the shim started no grandchild: {tree:?}");
        crate::util::kill::kill_child_tree(&mut child).await;
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
        let alive: Vec<u32> = process_table().into_iter().map(|(_, p)| p).filter(|p| tree.contains(p)).collect();
        assert!(alive.is_empty(), "these processes outlived the kill: {alive:?}");
    }
}
