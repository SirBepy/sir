//! The brain plugin (`brain@brain-local`) as the daemon sees it: the one question
//! "is the brain on in this chat", shared by every piece that behaves differently
//! where it is (Auto Memory off today, the provenance stamp's hook beside it).

pub mod cards;
pub mod digest;
pub(crate) mod digest_run;
pub mod feed;
pub(crate) mod grants;
pub mod review;
pub(crate) mod review_clients;
pub(crate) mod review_ctl;
pub(crate) mod review_run;
pub(crate) mod review_switch;
pub mod vault_commit;

use serde_json::{Map, Value};

use crate::types::Settings;

/// Joe's switch in Settings, in `Settings.extra` (the frontend writes the same key). Off when absent.
pub const SETTING_KEY: &str = "brainEnabled";

/// The key the brain plugin has in `enabledPlugins` (`<plugin>@<marketplace>`).
pub const PLUGIN_KEY: &str = "brain@brain-local";

/// Whether the brain is on in a chat: Joe's Settings switch is on AND the plugin
/// is not switched off for this chat.
///
/// `chat_skills` is the chat's own `--settings` skill keys (`enabledPlugins`
/// beside `skillOverrides`, `slash::scope::chat_settings` plus the Endpoint
/// trim); a value there decides. Without one the user's own `enabledPlugins`
/// (`slash::scope::user_enabled_plugins`) decides, because Claude Code merges
/// the chat file over the user's per key, so a brain Joe disabled in his user
/// settings is dead in every chat that does not re-enable it. An absent key in
/// both reads as on: the switch is Joe's statement that he installed it.
///
/// A hooks-and-MCP plugin has no skill entry, so an Endpoint chat's lean
/// listing never names the brain and it stays on there; its hooks call no model.
pub fn is_on(settings: &Settings, chat_skills: &Map<String, Value>, user_plugins: &Map<String, Value>) -> bool {
    if !settings.brain_enabled() {
        return false;
    }
    let chat = chat_skills.get("enabledPlugins").and_then(Value::as_object).and_then(|m| m.get(PLUGIN_KEY));
    let value = chat.or_else(|| user_plugins.get(PLUGIN_KEY));
    // Only a boolean `false` switches it off; any other shape is not a decision.
    value.and_then(Value::as_bool).unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn on_settings() -> Settings {
        let mut s = Settings::default();
        s.extra.insert(SETTING_KEY.into(), json!(true));
        s
    }

    fn map(v: Value) -> Map<String, Value> {
        v.as_object().cloned().unwrap_or_default()
    }

    #[test]
    fn it_is_off_until_the_settings_switch_is_on() {
        assert!(!is_on(&Settings::default(), &Map::new(), &Map::new()));
        assert!(is_on(&on_settings(), &Map::new(), &Map::new()));
    }

    #[test]
    fn a_chat_that_switches_the_plugin_off_is_off_whatever_the_user_says() {
        let chat = map(json!({ "enabledPlugins": { PLUGIN_KEY: false } }));
        let user = map(json!({ PLUGIN_KEY: true }));
        assert!(!is_on(&on_settings(), &chat, &user));
    }

    #[test]
    fn a_chat_that_switches_it_on_beats_the_user_settings() {
        let chat = map(json!({ "enabledPlugins": { PLUGIN_KEY: true } }));
        let user = map(json!({ PLUGIN_KEY: false }));
        assert!(is_on(&on_settings(), &chat, &user));
    }

    #[test]
    fn a_brain_disabled_in_the_user_settings_is_off_when_the_chat_is_silent() {
        let user = map(json!({ PLUGIN_KEY: false }));
        assert!(!is_on(&on_settings(), &Map::new(), &user));
        // Another plugin in the chat map says nothing about the brain.
        let chat = map(json!({ "enabledPlugins": { "figma@claude-plugins-official": false } }));
        assert!(!is_on(&on_settings(), &chat, &user));
    }

    #[test]
    fn a_malformed_value_is_not_a_decision() {
        let chat = map(json!({ "enabledPlugins": { PLUGIN_KEY: "off" } }));
        assert!(is_on(&on_settings(), &chat, &Map::new()));
    }
}
