//! The one real file behind a previewed page: the panel's File menu (open in
//! the editor, show in the folder, copy the file) and "Open in browser" all act
//! on it. It lives in a fixed folder under the OS temp dir with a name made of
//! the preview's slug and version, so a second click reuses the same path.
//!
//! On a mirrored Mac the page html is already in the client, so these commands
//! run in the Mac's own app and write its own copy: no path ever crosses the link.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

/// Marker error the frontend turns into the "VS Code not found" toast.
pub const NO_EDITOR: &str = "NO_EDITOR";

fn preview_dir() -> PathBuf {
    std::env::temp_dir().join("claude-conductor-preview")
}

/// A slug as one safe file-name part: keeps letters, digits, `-`, `_`; anything
/// else (separators, dots, spaces) becomes `_`, so it can never climb out of the folder.
fn safe_name_part(slug: &str) -> String {
    let part: String = slug
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if part.is_empty() { "preview".into() } else { part }
}

/// `<dir>/<slug>-v<version>.html`: stable per slug and version.
fn preview_file_path(dir: &Path, slug: &str, version: u32) -> PathBuf {
    dir.join(format!("{}-v{version}.html", safe_name_part(slug)))
}

/// `path` canonicalized when it is an existing file inside `dir`, else `None`.
/// Every action runs this first, so a path a page or a chat made up is refused.
fn inside_preview_dir(dir: &Path, path: &str) -> Option<PathBuf> {
    let dir = dir.canonicalize().ok()?;
    let target = Path::new(path).canonicalize().ok()?;
    (target.is_file() && target.starts_with(&dir)).then_some(target)
}

fn guarded(path: &str) -> Result<PathBuf, String> {
    inside_preview_dir(&preview_dir(), path).ok_or_else(|| format!("refused path outside the preview folder: {path:?}"))
}

/// Write the page to its stable file and return the path. The same slug and
/// version rewrite the same file, so the editor and the folder window keep
/// pointing at it.
#[tauri::command]
pub async fn write_preview_file(slug: String, version: u32, html: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let dir = preview_dir();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = preview_file_path(&dir, &slug, version);
        write_page(&path, &html)?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| format!("write_preview_file join error: {e}"))?
}

/// Write `html` to `path` without a reader ever seeing a truncated file. The page is
/// regenerated from the preview on every action, so an unchanged file is left alone (an
/// editor or browser that has it open sees no write) and a changed one is replaced by
/// renaming a sibling temp file over it; a rename Windows refuses (file held open without
/// delete sharing) falls back to writing in place.
fn write_page(path: &Path, html: &str) -> Result<(), String> {
    if std::fs::read(path).is_ok_and(|old| old == html.as_bytes()) {
        return Ok(());
    }
    let tmp = path.with_extension(format!("html.tmp{}", std::process::id()));
    let renamed = std::fs::write(&tmp, html).and_then(|()| std::fs::rename(&tmp, path));
    if renamed.is_err() {
        let _ = std::fs::remove_file(&tmp);
        std::fs::write(path, html).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// `\\?\C:\x` -> `C:\x`, `\\?\UNC\srv\share` -> `\\srv\share`; any other path unchanged.
/// `canonicalize` yields the verbatim form, which Explorer and the clipboard do not take.
fn strip_verbatim(text: &str) -> String {
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    text.strip_prefix(r"\\?\").unwrap_or(text).to_string()
}

/// The arguments for `cmd` that run `script` on `target`: `/C ""script" "target""`. cmd
/// strips the outer pair of quotes, so both paths may hold spaces. Passed with `raw_arg`,
/// because Rust's own quoting would break exactly that rule.
fn cmd_script_args(script: &Path, target: &Path) -> String {
    format!("/C \"\"{}\" \"{}\"\"", script.display(), target.display())
}

// ── editor ───────────────────────────────────────────────────────────────

/// Where an editor may be installed on this machine, in the order tried after PATH.
struct EditorEnv {
    local_appdata: Option<PathBuf>,
    program_files: Option<PathBuf>,
    program_files_x86: Option<PathBuf>,
    home: Option<PathBuf>,
}

impl EditorEnv {
    fn from_process() -> Self {
        let var = |k: &str| std::env::var_os(k).map(PathBuf::from);
        Self {
            local_appdata: var("LOCALAPPDATA"),
            program_files: var("ProgramFiles"),
            program_files_x86: var("ProgramFiles(x86)"),
            home: dirs::home_dir(),
        }
    }
}

/// The common VS Code install locations for `os` ("windows" or "macos"), most
/// likely first. Pure, so the order is testable on any OS.
fn vscode_install_candidates(os: &str, env: &EditorEnv) -> Vec<PathBuf> {
    let mut out = Vec::new();
    match os {
        "windows" => {
            if let Some(p) = &env.local_appdata {
                out.push(p.join("Programs").join("Microsoft VS Code").join("Code.exe"));
            }
            for pf in [&env.program_files, &env.program_files_x86].into_iter().flatten() {
                out.push(pf.join("Microsoft VS Code").join("Code.exe"));
            }
        }
        "macos" => {
            let bin = "Visual Studio Code.app/Contents/Resources/app/bin/code";
            out.push(Path::new("/Applications").join(bin));
            if let Some(h) = &env.home {
                out.push(h.join("Applications").join(bin));
            }
        }
        _ => {}
    }
    out
}

/// `code` on `path_var` first, then the install locations. A `code.cmd` on
/// Windows maps to the `Code.exe` two folders up when that exists, so the file
/// is handed over as a plain argument and no `cmd.exe` re-parses it.
fn find_vscode(path_var: Option<&OsStr>, os: &str, env: &EditorEnv) -> Option<PathBuf> {
    let cwd = std::env::current_dir().unwrap_or_default();
    if let Some(found) = path_var.and_then(|p| which::which_in("code", Some(p), &cwd).ok()) {
        if os == "windows" {
            let exe = found.parent().and_then(Path::parent).map(|root| root.join("Code.exe"));
            if let Some(exe) = exe.filter(|e| e.is_file()) {
                return Some(exe);
            }
        }
        return Some(found);
    }
    vscode_install_candidates(os, env).into_iter().find(|p| p.is_file())
}

fn host_os() -> &'static str {
    if cfg!(windows) { "windows" } else if cfg!(target_os = "macos") { "macos" } else { "other" }
}

/// Open the preview's file in VS Code, detached. `Err("NO_EDITOR")` when no
/// VS Code is found, which the panel shows as a quiet toast.
#[tauri::command]
pub async fn preview_file_open_in_editor(path: String) -> Result<(), String> {
    let target = guarded(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let editor = find_vscode(std::env::var_os("PATH").as_deref(), host_os(), &EditorEnv::from_process())
            .ok_or_else(|| NO_EDITOR.to_string())?;
        let is_script = editor
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("cmd") || e.eq_ignore_ascii_case("bat"));
        let mut cmd = if is_script {
            // Only reachable on Windows with no Code.exe beside the script. The target is
            // our own file name, but the temp dir may hold cmd syntax in a user name.
            let text = format!("{}{}", editor.display(), target.display());
            if let Some(c) = super::cmd_metachar(&text) {
                return Err(format!("open_in_editor: refused path containing {c:?}"));
            }
            let mut c = std::process::Command::new("cmd");
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                c.raw_arg(cmd_script_args(&editor, &target));
            }
            #[cfg(not(windows))]
            c.arg(&editor).arg(&target);
            c
        } else {
            let mut c = std::process::Command::new(&editor);
            c.arg(&target);
            c
        };
        crate::util::process::hide_console(&mut cmd);
        cmd.spawn().map(|_| ()).map_err(|e| format!("editor spawn failed: {e}"))
    })
    .await
    .map_err(|e| format!("preview_file_open_in_editor join error: {e}"))?
}

// ── folder ───────────────────────────────────────────────────────────────

/// The one argument Explorer's select mode needs: `/select,"<path>"`, quoted by
/// hand because Rust would quote the whole `/select,...` token instead.
#[cfg_attr(not(windows), allow(dead_code))]
fn explorer_select_arg(path: &Path) -> String {
    format!("/select,\"{}\"", path.display())
}

/// Reveal the preview's file in the OS file manager, selected where supported.
#[tauri::command]
pub async fn preview_file_reveal(path: String) -> Result<(), String> {
    let target = guarded(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            // `canonicalize` yields a `\\?\` path, which Explorer's /select does not parse.
            let plain = strip_verbatim(&target.to_string_lossy());
            std::process::Command::new("explorer")
                .raw_arg(explorer_select_arg(Path::new(&plain)))
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("explorer spawn failed: {e}"))
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg("-R").arg(&target).spawn().map(|_| ()).map_err(|e| format!("open -R spawn failed: {e}"))
        }
        #[cfg(all(not(windows), not(target_os = "macos")))]
        {
            let parent = target.parent().map(Path::to_path_buf).unwrap_or_else(|| target.clone());
            std::process::Command::new("xdg-open").arg(parent).spawn().map(|_| ()).map_err(|e| format!("xdg-open spawn failed: {e}"))
        }
    })
    .await
    .map_err(|e| format!("preview_file_reveal join error: {e}"))?
}

// ── clipboard ────────────────────────────────────────────────────────────

/// What the clipboard plugin wants for one file: the plain path on Windows
/// (it rejects a `file://` prefix there), a percent-encoded `file://` URI elsewhere.
fn clipboard_file_entry(path: &Path, windows: bool) -> String {
    let text = path.to_string_lossy();
    if windows {
        return strip_verbatim(&text);
    }
    let mut out = String::from("file://");
    for b in text.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b'/' => out.push(*b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/// Put the preview's file itself on the clipboard (CF_HDROP on Windows, a file
/// URL on the macOS pasteboard), so it can be pasted into a chat or a folder.
#[tauri::command]
pub async fn preview_file_copy(app: AppHandle, path: String) -> Result<(), String> {
    copy_file_to_clipboard(&app.state::<tauri_plugin_clipboard::Clipboard>(), &path)
}

/// Takes the plugin's clipboard directly so the real-clipboard check can build one without an app.
fn copy_file_to_clipboard(clipboard: &tauri_plugin_clipboard::Clipboard, path: &str) -> Result<(), String> {
    let target = guarded(path)?;
    clipboard.write_files_uris(vec![clipboard_file_entry(&target, cfg!(windows))])
}

/// Drives the real OS side (file, folder window, clipboard, editor) on the machine running it.
/// `cargo test ... real_ -- --ignored --nocapture`, then look at the machine; never part of the suite.
#[cfg(test)]
mod real_checks {
    use super::*;

    async fn written() -> String {
        write_preview_file("real check ö č".into(), 7, "<h1>real check</h1>".into()).await.unwrap()
    }

    #[tokio::test]
    #[ignore]
    async fn real_the_file_is_written_at_a_stable_path() {
        let a = written().await;
        let b = written().await;
        assert_eq!(a, b);
        println!("PREVIEW_FILE={a}");
        assert!(Path::new(&a).is_file());
    }

    #[tokio::test]
    #[ignore]
    async fn real_show_in_folder() {
        let p = written().await;
        preview_file_reveal(p).await.unwrap();
    }

    #[tokio::test]
    #[ignore]
    async fn real_open_in_editor() {
        let p = written().await;
        match preview_file_open_in_editor(p).await {
            Ok(()) => println!("EDITOR=launched"),
            Err(e) => println!("EDITOR=err {e}"),
        }
    }

    /// The same struct the plugin's `init` builds, made without an app.
    fn real_clipboard() -> tauri_plugin_clipboard::Clipboard {
        tauri_plugin_clipboard::Clipboard {
            clipboard: std::sync::Arc::new(std::sync::Mutex::new(clipboard_rs::ClipboardContext::new().unwrap())),
            watcher_shutdown: Default::default(),
        }
    }

    #[tokio::test]
    #[ignore]
    async fn real_copy_file_puts_a_file_drop_on_the_clipboard() {
        let p = written().await;
        copy_file_to_clipboard(&real_clipboard(), &p).unwrap();
        println!("COPIED={p}");
    }

    #[tokio::test]
    #[ignore]
    async fn real_an_outside_path_is_refused_by_every_action() {
        let outside = std::env::temp_dir().join("cc-outside-real.html");
        std::fs::write(&outside, "x").unwrap();
        let p = outside.to_string_lossy().into_owned();
        assert!(guarded(&p).is_err());
        assert!(copy_file_to_clipboard(&real_clipboard(), &p).is_err());
        assert!(preview_file_reveal(p.clone()).await.is_err());
        assert!(preview_file_open_in_editor(p).await.is_err());
        let _ = std::fs::remove_file(outside);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("cc-preview-file-test-{tag}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_path_is_stable_per_slug_and_version_and_differs_between_them() {
        let dir = Path::new("/t");
        assert_eq!(preview_file_path(dir, "plan-card", 3), preview_file_path(dir, "plan-card", 3));
        assert_ne!(preview_file_path(dir, "plan-card", 3), preview_file_path(dir, "plan-card", 4));
        assert_ne!(preview_file_path(dir, "plan-card", 3), preview_file_path(dir, "other", 3));
        assert_eq!(preview_file_path(dir, "plan-card", 3), dir.join("plan-card-v3.html"));
    }

    #[test]
    fn a_slug_cannot_leave_the_folder_and_keeps_non_ascii_letters() {
        let dir = Path::new("/t");
        let p = preview_file_path(dir, "../../evil name\\x", 1);
        assert_eq!(p.parent(), Some(dir), "got {p:?}");
        assert_eq!(preview_file_path(dir, "", 1), dir.join("preview-v1.html"));
        assert_eq!(preview_file_path(dir, "čšž-日本", 2), dir.join("čšž-日本-v2.html"));
    }

    #[test]
    fn only_an_existing_file_inside_the_preview_folder_is_accepted() {
        let dir = temp_dir("in");
        let outside = temp_dir("out");
        let inside_file = dir.join("a b-v1.html");
        let outside_file = outside.join("x.html");
        std::fs::write(&inside_file, "x").unwrap();
        std::fs::write(&outside_file, "x").unwrap();

        assert!(inside_preview_dir(&dir, inside_file.to_str().unwrap()).is_some());
        assert!(inside_preview_dir(&dir, outside_file.to_str().unwrap()).is_none(), "outside the folder");
        assert!(inside_preview_dir(&dir, dir.join("missing.html").to_str().unwrap()).is_none(), "missing file");
        assert!(inside_preview_dir(&dir, dir.to_str().unwrap()).is_none(), "the folder itself");
        let climbing = format!("{}/../{}/x.html", dir.display(), outside.file_name().unwrap().to_string_lossy());
        assert!(inside_preview_dir(&dir, &climbing).is_none(), "dot-dot climb to a sibling");

        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&outside);
    }

    fn fake_bin_dir(os: &str) -> PathBuf {
        let dir = temp_dir("bin");
        let name = if os == "windows" { "code.cmd" } else { "code" };
        std::fs::write(dir.join(name), "x").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(dir.join(name), std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        dir
    }

    fn empty_env() -> EditorEnv {
        EditorEnv { local_appdata: None, program_files: None, program_files_x86: None, home: None }
    }

    #[test]
    fn code_on_the_path_wins_over_an_install_folder() {
        let os = host_os();
        let bin = fake_bin_dir(os);
        let local = temp_dir("local");
        let install = local.join("Programs").join("Microsoft VS Code");
        std::fs::create_dir_all(&install).unwrap();
        std::fs::write(install.join("Code.exe"), "x").unwrap();
        let env = EditorEnv { local_appdata: Some(local.clone()), ..empty_env() };

        let found = find_vscode(Some(bin.as_os_str()), "windows", &env).expect("found on PATH");
        assert!(found.starts_with(&bin), "PATH hit expected, got {found:?}");

        let _ = std::fs::remove_dir_all(&bin);
        let _ = std::fs::remove_dir_all(&local);
    }

    #[test]
    fn with_no_code_on_the_path_the_install_folders_are_tried_in_order() {
        let local = temp_dir("local2");
        let pf = temp_dir("pf");
        let local_exe = local.join("Programs").join("Microsoft VS Code").join("Code.exe");
        let pf_exe = pf.join("Microsoft VS Code").join("Code.exe");
        for exe in [&local_exe, &pf_exe] {
            std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
            std::fs::write(exe, "x").unwrap();
        }
        let empty_path = temp_dir("emptypath");
        let env = EditorEnv { local_appdata: Some(local.clone()), program_files: Some(pf.clone()), ..empty_env() };

        assert_eq!(find_vscode(Some(empty_path.as_os_str()), "windows", &env), Some(local_exe.clone()));
        std::fs::remove_file(&local_exe).unwrap();
        assert_eq!(find_vscode(Some(empty_path.as_os_str()), "windows", &env), Some(pf_exe));
        assert_eq!(find_vscode(Some(empty_path.as_os_str()), "windows", &empty_env()), None, "nothing installed");

        for d in [local, pf, empty_path] {
            let _ = std::fs::remove_dir_all(&d);
        }
    }

    #[test]
    fn a_code_cmd_on_the_path_maps_to_the_code_exe_beside_its_bin_folder() {
        let root = temp_dir("vscroot");
        let bin = root.join("bin");
        std::fs::create_dir_all(&bin).unwrap();
        std::fs::write(bin.join("code.cmd"), "x").unwrap();
        std::fs::write(root.join("Code.exe"), "x").unwrap();
        // `which` only matches `.cmd` through PATHEXT, which exists on Windows only.
        if cfg!(windows) {
            assert_eq!(find_vscode(Some(bin.as_os_str()), "windows", &empty_env()), Some(root.join("Code.exe")));
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn the_macos_candidates_are_the_system_then_the_user_applications_folder() {
        let env = EditorEnv { home: Some(PathBuf::from("/Users/joe")), ..empty_env() };
        let got = vscode_install_candidates("macos", &env);
        assert_eq!(got.len(), 2);
        assert!(got[0].starts_with("/Applications"));
        assert!(got[1].starts_with("/Users/joe/Applications"));
        assert!(vscode_install_candidates("other", &env).is_empty());
    }

    #[test]
    fn the_verbatim_prefix_is_stripped_once_and_unc_keeps_its_double_backslash() {
        assert_eq!(strip_verbatim(r"\\?\C:\a\b.html"), r"C:\a\b.html");
        assert_eq!(strip_verbatim(r"\\?\UNC\srv\share\b.html"), r"\\srv\share\b.html");
        assert_eq!(strip_verbatim(r"C:\a\b.html"), r"C:\a\b.html");
    }

    #[test]
    fn a_page_is_written_whole_left_alone_when_unchanged_and_replaced_when_not() {
        let dir = temp_dir("write");
        let file = dir.join("p-v1.html");
        write_page(&file, "<p>one</p>").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "<p>one</p>");
        let first = std::fs::metadata(&file).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(30));
        write_page(&file, "<p>one</p>").unwrap();
        assert_eq!(std::fs::metadata(&file).unwrap().modified().unwrap(), first, "unchanged page is not rewritten");
        write_page(&file, "<p>two</p>").unwrap();
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "<p>two</p>");
        let left: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(left.len(), 1, "no temp file left behind: {left:?}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_cmd_line_wraps_both_paths_in_one_outer_pair_of_quotes() {
        let line = cmd_script_args(Path::new(r"C:\Program Files\Code\bin\code.cmd"), Path::new(r"C:\Users\Jože Doe\t\a b-v1.html"));
        assert_eq!(line, "/C \"\"C:\\Program Files\\Code\\bin\\code.cmd\" \"C:\\Users\\Jože Doe\\t\\a b-v1.html\"\"");
    }

    /// Runs the line through the real `cmd.exe` with spaces in the script path and the target.
    #[cfg(windows)]
    #[test]
    fn cmd_runs_a_script_and_target_that_both_hold_spaces() {
        use std::os::windows::process::CommandExt;
        let dir = temp_dir("cmd sp");
        let script = dir.join("my code.cmd");
        let out = dir.join("out.txt");
        let target = dir.join("a b-v1.html");
        std::fs::write(&target, "x").unwrap();
        std::fs::write(&script, format!("@echo %~1> \"{}\"\r\n", out.display())).unwrap();
        let status = std::process::Command::new("cmd").raw_arg(cmd_script_args(&script, &target)).status().unwrap();
        assert!(status.success());
        assert_eq!(std::fs::read_to_string(&out).unwrap().trim(), target.to_string_lossy());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_explorer_argument_quotes_paths_with_spaces_and_non_ascii() {
        let arg = explorer_select_arg(Path::new(r"C:\Users\Jože Doe\AppData\Local\Temp\claude-conductor-preview\a b-v1.html"));
        assert_eq!(arg, r#"/select,"C:\Users\Jože Doe\AppData\Local\Temp\claude-conductor-preview\a b-v1.html""#);
    }

    #[test]
    fn the_clipboard_entry_is_a_plain_path_on_windows_and_an_encoded_file_url_elsewhere() {
        assert_eq!(clipboard_file_entry(Path::new(r"\\?\C:\a b\x.html"), true), r"C:\a b\x.html");
        assert_eq!(clipboard_file_entry(Path::new(r"\\?\UNC\srv\share\x.html"), true), r"\\srv\share\x.html");
        assert_eq!(
            clipboard_file_entry(Path::new("/Users/Jože Doe/tmp/a b-v1.html"), false),
            "file:///Users/Jo%C5%BEe%20Doe/tmp/a%20b-v1.html"
        );
    }
}
