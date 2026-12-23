//! The built-in "No project" entry: a project row every install has, whatever the OS, whose
//! folder is a scratch directory the app owns. The front end labels any chat whose cwd matches
//! `isNoProjectPath` (`src/shared/no-project.ts`) "No project"; this is the Rust half of that
//! match, plus the entry that makes the row exist.
//!
//! Before this, the row was only whatever project Joe's PC had at `Documents/ObsidianVault`
//! (a vault folder that exists on no other machine), so a Mac or a fresh install had no such row.
//! That legacy folder still counts as "No project" so an install that has the entry keeps it.

use crate::types::{Avatar, CharacterWhitelist, ProjectConfig, Settings};
use std::path::{Path, PathBuf};

/// The built-in folder's name, under the app data dir. Distinctive on purpose: the front end
/// recognises the folder by this name alone, since it cannot know a peer machine's data dir.
pub const NO_PROJECT_DIR_NAME: &str = "conductor-no-project";

/// Fixed so the app process and the daemon, which each load `settings.json` on their own,
/// mint the same entry rather than two with different ids.
pub const NO_PROJECT_ID: &str = "builtin-no-project";

/// The folder the built-in entry points at. It lives in the app data dir because that dir is
/// per OS (`%APPDATA%`, `~/Library/Application Support`, `~/.config`) and always writable, where a
/// Documents folder can be localised, redirected or missing.
pub fn builtin_dir(data_dir: &Path) -> PathBuf {
    data_dir.join(NO_PROJECT_DIR_NAME)
}

/// Whether `path` is a "No project" folder: the built-in one, or the legacy Obsidian vault
/// (`Documents/ObsidianVault`) an older install registered by hand.
pub fn is_no_project_dir(path: &Path) -> bool {
    let text = path.to_string_lossy().replace('\\', "/").to_lowercase();
    let text = text.trim_end_matches('/');
    text.ends_with("/documents/obsidianvault") || text.ends_with(&format!("/{NO_PROJECT_DIR_NAME}"))
}

/// Adds the built-in "No project" entry (first in the list) when no project of `settings` is a
/// "No project" folder, and creates its folder when missing. Returns whether `settings` changed.
/// An entry that is already there, the legacy vault one included, is left exactly as it is.
pub fn ensure(settings: &mut Settings, data_dir: &Path) -> bool {
    let dir = builtin_dir(data_dir);
    if let Some(existing) = settings.projects.iter().find(|p| is_no_project_dir(&p.path)) {
        // The built-in entry whose folder was deleted: bring the folder back. The legacy vault
        // folder is Joe's own and is never created for him.
        if existing.path == dir {
            let _ = std::fs::create_dir_all(&dir);
        }
        return false;
    }
    if let Err(e) = std::fs::create_dir_all(&dir) {
        // No entry for a folder that cannot exist: it would only list a dead row.
        log::warn!("no-project: could not create {}: {e}", dir.display());
        return false;
    }
    let now = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    settings.projects.insert(0, ProjectConfig {
        id: NO_PROJECT_ID.to_string(),
        path: dir,
        name: "No project".to_string(),
        avatar: Avatar::None,
        created_at: now,
        last_active_at: None,
        whitelist: CharacterWhitelist::default(),
        preferred_account_id: None,
        last_worktree_path: None,
        last_start_folder_rel: None,
        claude_ai_connectors: false,
        mcp_servers: Vec::new(),
        tracker: None,
        default_model: None,
        default_effort: None,
        subchat_check: Default::default(),
        subchat_writers: Default::default(),
        subs_only: false,
        main_chat_id: None,
        broker_services: None,
        browser: None,
        payment_group: None,
        routing_overrides: Default::default(),
        feed_kinds: Default::default(),
        sub_tree_cap: None,
    });
    settings.bump_generation();
    true
}

/// [`ensure`] for a settings file just loaded from `settings_path`: the data dir is the folder
/// that file sits in (an instance's `settings-<label>.json` shares it).
pub fn ensure_beside(settings: &mut Settings, settings_path: &Path) -> bool {
    match settings_path.parent() {
        Some(dir) => ensure(settings, dir),
        None => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project_at(path: &str) -> ProjectConfig {
        let mut s = Settings::default();
        let dir = tempfile::tempdir().unwrap();
        // `ensure` builds the full struct for us; reuse it for a project at an arbitrary path.
        ensure(&mut s, dir.path());
        let mut p = s.projects.remove(0);
        p.id = format!("p-{path}");
        p.name = "x".into();
        p.path = PathBuf::from(path);
        p
    }

    #[test]
    fn a_fresh_install_gets_the_built_in_entry_first_and_its_folder() {
        let data = tempfile::tempdir().unwrap();
        let mut s = Settings::default();
        s.projects.push(project_at("/work/repo"));
        assert!(ensure(&mut s, data.path()));
        assert_eq!(s.projects.len(), 2);
        assert_eq!(s.projects[0].id, NO_PROJECT_ID);
        assert_eq!(s.projects[0].name, "No project");
        assert_eq!(s.projects[0].path, data.path().join("conductor-no-project"));
        assert!(s.projects[0].path.is_dir(), "the app creates the folder");
        assert!(is_no_project_dir(&s.projects[0].path), "the front end's match and this one agree");
    }

    #[test]
    fn running_it_again_changes_nothing() {
        let data = tempfile::tempdir().unwrap();
        let mut s = Settings::default();
        assert!(ensure(&mut s, data.path()));
        let generation = s.settings_generation;
        assert!(!ensure(&mut s, data.path()));
        assert_eq!(s.projects.len(), 1);
        assert_eq!(s.settings_generation, generation, "nothing to save");
    }

    #[test]
    fn this_pcs_vault_entry_is_kept_untouched_and_no_second_row_is_added() {
        let data = tempfile::tempdir().unwrap();
        let mut s = Settings::default();
        let mut vault = project_at("C:/Users/tecno/Documents/ObsidianVault");
        vault.id = "pj-vault".into();
        vault.name = "ObsidianVault".into();
        vault.main_chat_id = Some("chat-1".into());
        let before = serde_json::to_value(&vault).unwrap();
        s.projects.push(vault);
        assert!(!ensure(&mut s, data.path()));
        assert_eq!(s.projects.len(), 1);
        assert_eq!(serde_json::to_value(&s.projects[0]).unwrap(), before, "id, name and pointers stay");
        assert!(!data.path().join("conductor-no-project").exists(), "no folder made for an install that has the entry");
    }

    #[test]
    fn a_deleted_built_in_folder_comes_back() {
        let data = tempfile::tempdir().unwrap();
        let mut s = Settings::default();
        ensure(&mut s, data.path());
        std::fs::remove_dir_all(data.path().join("conductor-no-project")).unwrap();
        assert!(!ensure(&mut s, data.path()), "the entry was there, so settings are unchanged");
        assert!(data.path().join("conductor-no-project").is_dir());
    }

    #[test]
    fn a_folder_that_cannot_be_made_adds_no_dead_row() {
        let data = tempfile::tempdir().unwrap();
        // A file where the data dir should be: create_dir_all fails under it.
        let blocker = data.path().join("blocker");
        std::fs::write(&blocker, "x").unwrap();
        let mut s = Settings::default();
        assert!(!ensure(&mut s, &blocker));
        assert!(s.projects.is_empty());
    }

    #[test]
    fn both_folders_match_on_every_separator_and_nothing_else_does() {
        for yes in [
            "C:\\Users\\a\\Documents\\ObsidianVault",
            "/Users/a/Documents/ObsidianVault/",
            "C:\\Users\\a\\AppData\\Roaming\\claude-conductor\\conductor-no-project",
            "/Users/a/Library/Application Support/claude-conductor/conductor-no-project",
            "/home/a/.config/claude-conductor/conductor-no-project/",
        ] {
            assert!(is_no_project_dir(Path::new(yes)), "{yes}");
        }
        for no in ["/work/repo", "/Users/a/Documents/ObsidianVault/notes", "/x/conductor-no-project/sub", "/x/my-conductor-no-project"] {
            assert!(!is_no_project_dir(Path::new(no)), "{no}");
        }
    }

    /// An install from before this existed: `settings.json` with no entry loads, gains the
    /// built-in one, and the file written back reads the same (no field lost, no second row).
    #[test]
    fn an_old_settings_file_without_the_entry_gains_it_and_round_trips() {
        let data = tempfile::tempdir().unwrap();
        let path = data.path().join("settings.json");
        std::fs::write(&path, r#"{"poll_interval_secs": 123, "projects": []}"#).unwrap();
        let mut s = crate::settings::store::load(&path);
        assert!(ensure_beside(&mut s, &path));
        crate::settings::store::save(&path, &s).unwrap();
        let mut back = crate::settings::store::load(&path);
        assert_eq!(back.poll_interval_secs, 123);
        assert_eq!(back.projects.len(), 1);
        assert_eq!(back.projects[0].id, NO_PROJECT_ID);
        assert!(!ensure_beside(&mut back, &path), "already there after the round trip");
    }

    /// The other stored shape: this PC's `settings.json` whose entry sits at the vault path.
    #[test]
    fn this_pcs_old_settings_file_with_the_vault_entry_keeps_it_through_a_round_trip() {
        let data = tempfile::tempdir().unwrap();
        let path = data.path().join("settings.json");
        let vault = project_at("C:/Users/tecno/Documents/ObsidianVault");
        let mut s = Settings::default();
        s.projects.push(vault);
        crate::settings::store::save(&path, &s).unwrap();
        let mut loaded = crate::settings::store::load(&path);
        assert!(!ensure_beside(&mut loaded, &path));
        assert_eq!(loaded.projects.len(), 1);
        assert!(loaded.projects[0].path.to_string_lossy().ends_with("ObsidianVault"));
        crate::settings::store::save(&path, &loaded).unwrap();
        assert_eq!(crate::settings::store::load(&path).projects.len(), 1);
    }
}
