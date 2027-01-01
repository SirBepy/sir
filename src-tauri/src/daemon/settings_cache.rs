//! Daemon-side Settings cache. The app process is authoritative for
//! `settings.json` on disk; the daemon holds an in-memory snapshot used by
//! the hook server for project_id resolution. App pushes the snapshot via
//! the `set_settings` RPC at handshake time and on every change.

use crate::settings;
use crate::types::Settings;
use std::path::Path;
use std::sync::{Arc, Mutex};

#[derive(Clone)]
pub struct SettingsCache {
    inner: Arc<Mutex<Settings>>,
}

impl SettingsCache {
    pub fn new(initial: Settings) -> Self {
        Self { inner: Arc::new(Mutex::new(initial)) }
    }

    pub fn replace(&self, new: Settings) {
        let mut g = self.inner.lock().unwrap();
        *g = new;
    }

    pub fn snapshot(&self) -> Settings {
        self.inner.lock().unwrap().clone()
    }

    /// `Settings.phone_link_session`, read at every `/1` accept so the kill switch
    /// works without a restart and without cloning the whole snapshot per dial.
    pub fn phone_link_session(&self) -> bool {
        self.inner.lock().unwrap().phone_link_session
    }

    /// Mirror of `settings::upsert_project_for_cwd` but operating on the cache.
    /// Returns `(project_id, created_new)`. When `created_new` is true, the
    /// caller should emit a `project_created` notification so the app process
    /// can persist the matching mutation to `settings.json`.
    pub fn upsert_project_for_cwd(&self, cwd: &Path, now: &str) -> (String, bool) {
        let mut g = self.inner.lock().unwrap();
        settings::upsert_project_for_cwd(&mut g, cwd, now)
    }

    /// Binds `account_id` to the project for `cwd` in the cache, for an instant
    /// read. The caller publishes `project_account_set` so the app process
    /// persists the same binding to settings.json. False when `cwd` has no
    /// persistable project.
    pub fn bind_project_account(&self, cwd: &Path, account_id: &str, now: &str) -> bool {
        let mut g = self.inner.lock().unwrap();
        settings::bind_project_account_for_cwd(&mut g, cwd, account_id, now)
    }

    /// Points a project at its main chat in the cache, for an instant read; false
    /// when nothing changed. The caller publishes `project_main_chat_set` so the
    /// app process persists the same pointer.
    pub fn set_project_main_chat(&self, project_id: &str, session_id: Option<&str>) -> bool {
        let mut g = self.inner.lock().unwrap();
        settings::set_project_main_chat(&mut g, project_id, session_id)
    }

    /// Replaces a project's listed MCP servers in the cache, for an instant read
    /// by the next spawn; false when nothing changed. The caller publishes
    /// `project_mcp_servers_set` so the app process persists the same list.
    pub fn set_project_mcp_servers(&self, project_id: &str, servers: &[crate::types::project::ProjectMcpServer]) -> bool {
        let mut g = self.inner.lock().unwrap();
        settings::set_project_mcp_servers(&mut g, project_id, servers)
    }

    /// Runs one `settings::repo_groups` edit against a copy of the cache and commits
    /// it only when it succeeds, so a refused edit changes nothing. Returns the
    /// edit's result and the whole stored list; the caller publishes
    /// `repo_groups_set` so the app process persists the same list.
    pub fn edit_repo_groups<R>(
        &self,
        edit: impl FnOnce(&mut Settings) -> Result<R, String>,
    ) -> Result<(R, Vec<crate::types::RepoGroup>), String> {
        let mut g = self.inner.lock().unwrap();
        let mut candidate = g.clone();
        let result = edit(&mut candidate)?;
        let groups = candidate.repo_groups.clone();
        *g = candidate;
        Ok((result, groups))
    }

    /// Runs one edit against a copy of the cache and commits it only when it succeeds, so a
    /// refused edit changes nothing. The caller publishes whatever tells the app process to
    /// persist the same change (`job_defaults_set`).
    pub fn edit<R>(&self, edit: impl FnOnce(&mut Settings) -> Result<R, String>) -> Result<R, String> {
        let mut g = self.inner.lock().unwrap();
        let mut candidate = g.clone();
        let result = edit(&mut candidate)?;
        *g = candidate;
        Ok(result)
    }

    /// Directly assign `session_id` as the singleton Jarvis pointer (todo
    /// 272), for an instant in-memory read right after `ensure_jarvis_session`
    /// spawns it: the caller is responsible
    /// for publishing a notification (`jarvis_session_created`) so the app
    /// process merges the same value into its own `AppState.settings` and
    /// persists it to `settings.json` - the daemon has no direct write access
    /// to that file (see this module's header comment).
    pub fn set_jarvis_session_id(&self, session_id: &str) {
        let mut g = self.inner.lock().unwrap();
        g.jarvis_session_id = Some(session_id.to_string());
    }

    /// Adds `project` to the scope of `key` in the cache so the next spawn reads
    /// it; false when `key` is unscoped or already lists the project. The caller
    /// publishes `skill_scope_project_added` so the app process persists the same
    /// add.
    pub fn add_skill_scope_project(&self, key: &str, project: &str) -> bool {
        let mut g = self.inner.lock().unwrap();
        crate::slash::scope::add_project(&mut g, key, project)
    }

    /// Sets one boolean `Settings.extra` key and nothing else, for an instant
    /// in-memory read. The caller publishes a notification so the app process
    /// persists the same value (this module's header: the daemon never writes
    /// settings.json itself).
    pub fn set_extra_bool(&self, key: &str, value: bool) {
        self.set_extra_value(key, serde_json::Value::Bool(value));
    }

    /// Sets one `Settings.feed_kinds` entry and nothing else (`methods::feed_kind` validates
    /// it). The caller publishes `feed_kind_set` so the app process persists the same entry.
    pub fn set_feed_kind(&self, kind: &str, value: &str) {
        let mut g = self.inner.lock().unwrap();
        g.feed_kinds.insert(kind.to_string(), value.to_string());
    }

    /// Sets (`Some(value)`) or clears (`None`) one entry of a project's own `feed_kinds` and
    /// nothing else; false when no project has that id. The caller publishes `feed_kind_set`
    /// so the app process persists the same change.
    pub fn set_project_feed_kind(&self, project: &str, kind: &str, value: Option<&str>) -> bool {
        let mut g = self.inner.lock().unwrap();
        let Some(p) = g.projects.iter_mut().find(|p| p.id == project) else { return false };
        match value {
            Some(v) => { p.feed_kinds.insert(kind.to_string(), v.to_string()); }
            None => { p.feed_kinds.remove(kind); }
        }
        true
    }

    /// Same as `set_extra_bool` for any JSON value; the caller validates it.
    pub fn set_extra_value(&self, key: &str, value: serde_json::Value) {
        let mut g = self.inner.lock().unwrap();
        g.extra.insert(key.to_string(), value);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::Settings;
    use std::collections::HashMap;
    use std::path::PathBuf;

    #[test]
    fn upsert_new_cwd_creates_project() {
        let cache = SettingsCache::new(Settings::default());
        let (id1, created) = cache.upsert_project_for_cwd(&PathBuf::from("/tmp/p1"), "2026-05-20T00:00:00Z");
        assert!(created);
        assert!(!id1.is_empty());
    }

    #[test]
    fn upsert_existing_cwd_returns_same_id() {
        let cache = SettingsCache::new(Settings::default());
        let (id1, c1) = cache.upsert_project_for_cwd(&PathBuf::from("/tmp/p2"), "2026-05-20T00:00:00Z");
        let (id2, c2) = cache.upsert_project_for_cwd(&PathBuf::from("/tmp/p2"), "2026-05-20T00:00:01Z");
        assert!(c1);
        assert!(!c2);
        assert_eq!(id1, id2);
    }

    #[test]
    fn bind_project_account_registers_the_project_and_rebinds_it() {
        let cache = SettingsCache::new(Settings::default());
        let cwd = PathBuf::from("/tmp/bind-p1");
        assert!(cache.bind_project_account(&cwd, "acct-a", "2026-10-23T00:00:00Z"));
        let snap = cache.snapshot();
        assert_eq!(snap.projects.len(), 1);
        assert_eq!(snap.projects[0].preferred_account_id.as_deref(), Some("acct-a"));

        assert!(cache.bind_project_account(&cwd, "acct-b", "2026-10-23T00:00:01Z"));
        let snap = cache.snapshot();
        assert_eq!(snap.projects.len(), 1, "a rebind never adds a second project");
        assert_eq!(snap.projects[0].preferred_account_id.as_deref(), Some("acct-b"));
    }

    #[test]
    fn replace_swaps_snapshot() {
        let cache = SettingsCache::new(Settings::default());
        let mut s2 = Settings::default();
        s2.hook_port = Some(65000);
        cache.replace(s2.clone());
        assert_eq!(cache.snapshot().hook_port, Some(65000));
    }

}
