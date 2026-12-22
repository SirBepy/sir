//! External process launchers (file manager, VS Code), split out of
//! `ipc/projects.rs` (todo 941) - named as one of the file's mixed concerns
//! in that todo's own context, self-contained with no shared `AppState`.

/// Open a filesystem path in the OS file manager (Explorer on Windows,
/// Finder on macOS, default handler on Linux). Intentionally does NOT
/// suppress the console window because explorer/open/xdg-open ARE the
/// user-facing window the click is asking for.
#[tauri::command]
pub async fn open_in_explorer(path: String) -> Result<(), String> {
    if path.is_empty() { return Err("empty path".into()) }
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            std::process::Command::new("explorer")
                .arg(&path)
                .spawn()
                .map(|_| ())
                .map_err(|e| format!("explorer spawn failed: {e}"))
        }
        #[cfg(target_os = "macos")]
        {
            std::process::Command::new("open").arg(&path).spawn()
                .map(|_| ()).map_err(|e| format!("open spawn failed: {e}"))
        }
        #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
        {
            std::process::Command::new("xdg-open").arg(&path).spawn()
                .map(|_| ()).map_err(|e| format!("xdg-open spawn failed: {e}"))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

/// cmd.exe treats these as syntax even inside an argument std leaves unquoted
/// (it only quotes args with spaces), so `C:\a&calc.md` would run `calc`. The
/// path can come from a chat transcript (the dashboard's Files list), so a
/// path holding one is refused rather than handed to `cmd /C`.
const CMD_METACHARS: &[char] = &['&', '|', '<', '>', '^', '%', '"', '!'];

fn cmd_safe_path(path: &str) -> Result<(), String> {
    if path.is_empty() { return Err("empty path".into()) }
    if path.contains(CMD_METACHARS) {
        return Err(format!("cannot open {path} in VS Code: its name has a character the Windows shell would run as a command"));
    }
    Ok(())
}

/// A group id becomes a file name, so anything outside `[A-Za-z0-9_-]` is
/// replaced: an id carrying `..` or a separator can never leave the folder.
fn workspace_file_stem(group_id: &str) -> String {
    let s: String = group_id
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '_' })
        .collect();
    if s.is_empty() { "group".into() } else { s }
}

fn folders_of(doc: &serde_json::Value) -> Vec<String> {
    doc.get("folders")
        .and_then(|f| f.as_array())
        .map(|a| a.iter().filter_map(|f| f.get("path").and_then(|p| p.as_str()).map(String::from)).collect())
        .unwrap_or_default()
}

/// Writes `<dir>/<group-id>.code-workspace` listing `folders`, but only when
/// the folder list differs from the file already there: VS Code keeps
/// per-workspace state (layout, recent files) keyed on the file, and an
/// untouched file also keeps any other key Joe added to it. Returns the path.
fn write_group_workspace(dir: &std::path::Path, group_id: &str, folders: &[String]) -> Result<std::path::PathBuf, String> {
    if folders.is_empty() {
        return Err("this group has no repo on this PC to open".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("could not create {}: {e}", dir.display()))?;
    let file = dir.join(format!("{}.code-workspace", workspace_file_stem(group_id)));
    let existing: Option<serde_json::Value> = std::fs::read_to_string(&file).ok().and_then(|t| serde_json::from_str(&t).ok());
    if existing.as_ref().is_some_and(|d| folders_of(d) == folders) {
        return Ok(file);
    }
    let entries: Vec<serde_json::Value> = folders.iter().map(|p| serde_json::json!({ "path": p })).collect();
    let mut doc = match existing {
        Some(serde_json::Value::Object(m)) => serde_json::Value::Object(m),
        _ => serde_json::json!({}),
    };
    doc["folders"] = serde_json::Value::Array(entries);
    let text = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    std::fs::write(&file, text).map_err(|e| format!("could not write {}: {e}", file.display()))?;
    Ok(file)
}

/// Open a project group in VS Code as one multi-root workspace. The file lives
/// in the app data folder (never in a repo) and only the group's repos that
/// live on this PC are listed.
#[tauri::command]
pub async fn open_group_in_vscode(group_id: String) -> Result<(), String> {
    let settings = crate::settings::load(&crate::settings::paths::settings_file().map_err(|e| e.to_string())?);
    let group = settings.repo_groups.iter().find(|g| g.id == group_id).ok_or("no such group")?;
    let folders: Vec<String> = group
        .repos
        .iter()
        .filter_map(|id| settings.projects.iter().find(|p| &p.id == id))
        .map(|p| p.path.to_string_lossy().into_owned())
        .collect();
    let dir = crate::settings::paths::data_dir().map_err(|e| e.to_string())?.join("vscode-workspaces");
    let file = write_group_workspace(&dir, &group_id, &folders)?;
    open_in_vscode(file.to_string_lossy().into_owned()).await
}

/// Open a folder in VS Code.
#[tauri::command]
pub async fn open_in_vscode(path: String) -> Result<(), String> {
    cmd_safe_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            // VS Code on Windows ships only as `code.cmd`, so launch via
            // cmd.exe /C. Hide the console window the cmd shim would otherwise
            // flash.
            let mut cmd = std::process::Command::new("cmd");
            cmd.args(["/C", "code", "-n", &path]);
            crate::util::process::hide_console(&mut cmd);
            cmd.spawn()
                .map(|_| ())
                .map_err(|e| format!("code launch failed: {e}"))
        }
        #[cfg(not(target_os = "windows"))]
        {
            let mut cmd = std::process::Command::new("code");
            cmd.args(["-n", &path]);
            crate::util::process::hide_console(&mut cmd);
            cmd.spawn()
                .map(|_| ())
                .map_err(|e| format!("code launch failed: {e}"))
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{cmd_safe_path, workspace_file_stem, write_group_workspace};

    fn dir(tag: &str) -> std::path::PathBuf {
        let d = std::env::temp_dir().join(format!("cc-ws-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn the_workspace_file_is_rewritten_only_when_the_folders_change() {
        let d = dir("rewrite");
        let a = vec!["C:/a".to_string(), "C:/b".to_string()];
        let f = write_group_workspace(&d, "g1", &a).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["folders"][1]["path"], "C:/b");
        // A key Joe added survives while the folders are unchanged.
        std::fs::write(&f, r#"{"folders":[{"path":"C:/a"},{"path":"C:/b"}],"settings":{"x":1}}"#).unwrap();
        write_group_workspace(&d, "g1", &a).unwrap();
        assert!(std::fs::read_to_string(&f).unwrap().contains(r#""x":1"#), "an unchanged list must not rewrite the file");
        // A changed list rewrites folders and keeps the other keys.
        write_group_workspace(&d, "g1", &["C:/a".to_string()]).unwrap();
        let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&f).unwrap()).unwrap();
        assert_eq!(v["folders"].as_array().unwrap().len(), 1);
        assert_eq!(v["settings"]["x"], 1);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_group_id_cannot_leave_the_workspace_folder_and_an_empty_group_is_refused() {
        assert_eq!(workspace_file_stem("../../x y"), "______x_y");
        let d = dir("empty");
        assert!(write_group_workspace(&d, "g", &[]).is_err());
        let f = write_group_workspace(&d, "../evil", &["C:/a".to_string()]).unwrap();
        assert_eq!(f.parent().unwrap(), d.as_path());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_path_with_shell_syntax_is_refused_and_a_plain_one_passes() {
        assert!(cmd_safe_path(r"C:\repo\a&calc.md").is_err());
        assert!(cmd_safe_path(r"C:\repo\x|y.md").is_err());
        assert!(cmd_safe_path(r"C:\repo\%PATH%.md").is_err());
        assert!(cmd_safe_path("").is_err());
        assert!(cmd_safe_path(r"C:\Users\me\My Projects\notes (v2).md").is_ok());
    }
}
