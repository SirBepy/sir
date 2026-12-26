//! Test connection for the Add account form's Endpoint kinds
//! (docs/architecture/providers.md, "Test connection").
//!
//! endpoint_check is desktop-pipe only, spends nothing, never echoes or logs
//! the key, and leaves every billing guard unchanged. It is a desktop-process
//! Tauri command with no daemon method and no `TRANSPORT_TABLE` row, it makes no
//! network call (a real request on a pay-per-token key would bill Joe, and each
//! vendor's "is this key good" route differs), and every message below is a
//! fixed sentence: neither the key nor the URL is ever formatted into one.

use crate::accounts::endpoint::{check_base_url, check_key};
use crate::accounts::EndpointPreset;
use serde::Serialize;

/// A plain `{ok, message}`: the form shows `message` green when `ok`, else red.
/// Deliberately no `ts-rs` export, so no generated IPC type depends on it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct EndpointCheck {
    pub ok: bool,
    pub message: String,
}

impl EndpointCheck {
    fn bad(message: &str) -> Self {
        Self { ok: false, message: message.to_string() }
    }
}

/// A preset's key is never this short; a custom gateway may take any key.
const PRESET_MIN_KEY_LEN: usize = 20;
/// Far above any provider key, low enough that a pasted file or log is caught.
const MAX_KEY_LEN: usize = 1024;

const OK_MESSAGE: &str =
    "The address and the key look right. Nothing was sent to the provider, so a key it does not accept still shows at the first chat.";

/// Checks the base URL with the same rule the add uses, then the key's shape
/// for `preset`. Pure: no I/O, no log line.
pub fn check_connection(preset: EndpointPreset, base_url: &str, api_key: &str) -> EndpointCheck {
    if let Err(msg) = check_base_url(base_url) {
        return EndpointCheck::bad(&msg);
    }
    if let Err(msg) = check_key(api_key) {
        return EndpointCheck::bad(&msg);
    }
    let key = api_key.trim();
    if key.chars().any(char::is_whitespace) {
        return EndpointCheck::bad("The key has a space in it. Paste it again without spaces.");
    }
    if !key.is_ascii() {
        return EndpointCheck::bad("The key has characters an API key never has. Copy it again from the provider's page.");
    }
    if key.len() > MAX_KEY_LEN {
        return EndpointCheck::bad("That is much longer than an API key. Check you pasted only the key.");
    }
    // An Anthropic key sent to a third party hands it to them, whatever the preset.
    if key.starts_with("sk-ant-") {
        return EndpointCheck::bad("That is an Anthropic key. Add it as API credit instead: here it would be sent to another company.");
    }
    if preset != EndpointPreset::Custom && key.len() < PRESET_MIN_KEY_LEN {
        return EndpointCheck::bad("That key looks too short. Check you copied all of it.");
    }
    // Prefixes as the vendors' key pages issue them. Kimi Code has no check:
    // its key format is UNVERIFIED until a real key is tried.
    match preset {
        EndpointPreset::Openrouter if !key.starts_with("sk-or-") => {
            EndpointCheck::bad("OpenRouter keys start with sk-or-. Check this is the OpenRouter key.")
        }
        EndpointPreset::Deepseek if key.starts_with("sk-or-") => {
            EndpointCheck::bad("That looks like an OpenRouter key. DeepSeek needs its own key.")
        }
        EndpointPreset::Deepseek if !key.starts_with("sk-") => {
            EndpointCheck::bad("DeepSeek keys start with sk-. Check this is the DeepSeek key.")
        }
        _ => EndpointCheck { ok: true, message: OK_MESSAGE.to_string() },
    }
}

/// The form's Test connection button. Desktop process only, like
/// `add_endpoint_account`; the phone's Add account never offers an Endpoint kind.
#[tauri::command]
pub async fn check_endpoint_connection(preset: EndpointPreset, base_url: String, api_key: String) -> EndpointCheck {
    check_connection(preset, &base_url, &api_key)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DS_URL: &str = "https://api.deepseek.com/anthropic";

    /// A fake key built at run time: a literal one would trip the commit's secret scan.
    fn fake_key(prefix: &str) -> String {
        format!("{prefix}{}", "0a".repeat(16))
    }

    #[test]
    fn a_well_formed_preset_url_and_key_pass_and_say_nothing_was_sent() {
        let got = check_connection(EndpointPreset::Deepseek, DS_URL, &format!("  {}  ", fake_key("sk-")));
        assert!(got.ok, "{got:?}");
        assert!(got.message.contains("Nothing was sent"));
        assert!(check_connection(EndpointPreset::Openrouter, "https://openrouter.ai/api", &fake_key("sk-or-v1-")).ok);
        assert!(check_connection(EndpointPreset::KimiCode, "https://api.kimi.ai/coding/", "any-kimi-shaped-key-0123456789").ok);
        // A local gateway may take any key at all.
        assert!(check_connection(EndpointPreset::Custom, "http://localhost:4000/anthropic", "k").ok);
    }

    #[test]
    fn a_bad_scheme_or_unparsable_url_fails() {
        for url in ["ftp://api.example.com", "http://api.example.com/anthropic", "not a url", "", "https://x.test/?k=1"] {
            let got = check_connection(EndpointPreset::Custom, url, &fake_key("sk-"));
            assert!(!got.ok, "{url} passed");
        }
    }

    #[test]
    fn a_key_of_the_wrong_shape_fails() {
        let cases: Vec<(EndpointPreset, String)> = vec![
            (EndpointPreset::Deepseek, String::new()),
            (EndpointPreset::Deepseek, format!("{}\n{}", fake_key("sk-"), fake_key(""))),
            (EndpointPreset::Deepseek, format!("{} {}", fake_key("sk-"), fake_key(""))),
            (EndpointPreset::Deepseek, format!("{}é", fake_key("sk-"))),
            (EndpointPreset::Deepseek, "sk-short".to_string()),
            (EndpointPreset::Deepseek, fake_key("")),
            (EndpointPreset::Deepseek, fake_key("sk-or-v1-")),
            (EndpointPreset::Openrouter, fake_key("sk-")),
            (EndpointPreset::KimiCode, fake_key("sk-ant-api03-")),
            (EndpointPreset::Custom, fake_key("sk-ant-api03-")),
        ];
        for (preset, key) in &cases {
            let got = check_connection(*preset, "https://example.test/anthropic", key);
            assert!(!got.ok, "{preset:?} {key:?} passed");
        }
        let long = format!("sk-{}", "a".repeat(MAX_KEY_LEN));
        assert!(!check_connection(EndpointPreset::Custom, "https://example.test", &long).ok);
    }

    #[test]
    fn the_key_never_appears_in_any_message() {
        let secret = &fake_key("sk-SECRETVALUE");
        let keys = [
            secret.to_string(),
            format!("{secret} tail"),
            format!("sk-ant-{secret}"),
            format!("sk-or-{secret}"),
            format!("{secret}\n"),
            format!("{secret}é"),
            secret.repeat(60),
        ];
        // The key pasted into the URL field too, and inside the URL's userinfo.
        let urls = ["https://api.deepseek.com/anthropic".to_string(), secret.to_string(), format!("https://user:{secret}@x.test/")];
        for preset in [EndpointPreset::Deepseek, EndpointPreset::Openrouter, EndpointPreset::KimiCode, EndpointPreset::Custom] {
            for url in &urls {
                for key in &keys {
                    let got = check_connection(preset, url, key);
                    assert!(!got.message.contains("SECRETVALUE"), "{preset:?} {url:?} echoed the key: {}", got.message);
                }
            }
        }
    }
}
