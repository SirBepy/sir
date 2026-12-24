//! The `Account` record. No CLI-token field: CLI credentials live inside
//! `config_dir`, minted and refreshed by Claude Code's own `/login`, and the
//! app only ever reads them. The web `sessionKey` cookie is stored out of
//! band, keyed by `id` (see `crate::auth::session` + `settings::paths`).

use serde::{Deserialize, Serialize};

/// How an account bills. `Subscription` is the Pro/Max OAuth login every
/// account had before this field existed, so it is the serde default: an old
/// `accounts.json` entry loads unchanged. `ApiCredit` runs a chat on an
/// `ANTHROPIC_API_KEY` that draws the Max plan's monthly API credit; it has no
/// OAuth login, so everything that reads `.credentials.json` skips it.
/// `Endpoint` runs the `claude` CLI against a third-party Anthropic-compatible
/// endpoint (Kimi Code, DeepSeek, OpenRouter, a custom URL) with that
/// provider's key; it has no OAuth login either, and its settings live in
/// [`Account::endpoint`].
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub enum AccountKind {
    #[default]
    Subscription,
    ApiCredit,
    Endpoint,
    /// A non-Claude CLI run under its own subscription login (Google's `agy`
    /// today). Settings in [`Account::harness`]; no OAuth login of ours, no
    /// claude.ai usage, never a Claude helper's account. Machine-local.
    Harness,
}

/// Which CLI a Harness account drives.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub enum HarnessProvider {
    #[default]
    Antigravity,
    /// OpenAI's `codex app-server` under the user's ChatGPT sign-in. The Settings and usage UI
    /// draw it as its own provider (round C3); the driver is C1/C2.
    Codex,
}

/// What runs a Google chat's `agy acp` child: the in-process ACP driver
/// (`chat_core::drivers::acp`), the only one since the `--acp-shim` process was retired
/// (docs/architecture/chat-core.md "The flip"). Any stored value reads as `Core`: an
/// `accounts.json` written while the shim was the rollback switch says `"shim"`, and an unknown
/// value must never fail the whole registry's parse.
#[derive(Serialize, Clone, Copy, Debug, Default, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub enum HarnessDriver {
    #[default]
    Core,
}

impl<'de> Deserialize<'de> for HarnessDriver {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        serde::de::IgnoredAny::deserialize(d)?;
        Ok(HarnessDriver::Core)
    }
}

/// One model a Harness account reported, with the efforts it offers. Read from
/// the CLI's own `configOptions`, never a hardcoded list.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct HarnessModel {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub efforts: Vec<String>,
}

/// What a Harness account runs. Every field is defaulted so a trimmed entry
/// cannot fail the whole registry's parse.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct HarnessConfig {
    #[serde(default)]
    pub provider: HarnessProvider,
    #[serde(default)]
    pub models: Vec<HarnessModel>,
    #[serde(default)]
    #[ts(optional)]
    pub default_model: Option<String>,
    #[serde(default)]
    #[ts(optional)]
    pub tier: Option<String>,
    /// Project keys (`settings::identity::project_key`) whose "this sends the client's code to your
    /// Google plan" card was already raised. Kept on the account, not the project, because the
    /// warning is about this plan: a second Google account would warn again.
    #[serde(default)]
    pub client_warned: Vec<String>,
    /// Set when agy answered `-32000` (the Google login expired), cleared by the next good turn.
    /// Persisted so a daemon restart does not forget an outage the user was already told about.
    #[serde(default)]
    pub login_expired: bool,
    /// Which driver runs this account's chats. Absent in an older `accounts.json`, which takes the
    /// default (the core); a chat made on the shim before the flip resumes on the core too.
    #[serde(default)]
    pub driver: HarnessDriver,
}

/// Which vendor an Endpoint account was set up from. Only a label for the UI
/// and for picking default URLs and models: every spawn reads `base_url`,
/// `auth_style` and `models`, never the preset.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub enum EndpointPreset {
    KimiCode,
    Deepseek,
    Openrouter,
    #[default]
    Custom,
}

/// How the provider wants its key presented. `Bearer` sends
/// `Authorization: Bearer` (the CLI does that for `ANTHROPIC_AUTH_TOKEN`),
/// `XApiKey` sends `x-api-key` (`ANTHROPIC_API_KEY`).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq, ts_rs::TS)]
#[serde(rename_all = "snake_case")]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub enum EndpointAuth {
    #[default]
    Bearer,
    XApiKey,
}

/// What an Endpoint account points the CLI at. Every field is defaulted so a
/// trimmed entry cannot fail the whole registry's parse; an Endpoint account
/// whose `base_url` is blank refuses to spawn instead. The key is NOT here: it
/// lives in the DPAPI-wrapped `apikey-<id>.txt` next to the sessionKey files.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct EndpointConfig {
    #[serde(default)]
    pub preset: EndpointPreset,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub auth_style: EndpointAuth,
    /// Model ids the provider serves, for the model picker. Each passes
    /// [`is_valid_endpoint_model`].
    #[serde(default)]
    pub models: Vec<String>,
}

/// Kimi Code's published context window for its models (262,144 tokens).
const KIMI_CODE_WINDOW: u64 = 262_144;

impl EndpointConfig {
    /// The context window, in tokens, of `chat_model` (the id the chat was spawned
    /// with, `[1m]` suffix included) on this endpoint, or `None` when the preset
    /// does not state one. `None` means "do not guess": a window the CLI assumes
    /// for an id it does not know (200K) is not the provider's, and a percent
    /// computed from it reads 100% on a chat that is a quarter empty.
    pub fn context_window(&self, chat_model: &str) -> Option<u64> {
        match self.preset {
            // A `[1m]` id asks the CLI for a 1M window; no Kimi figure for it is
            // verified, so it states none rather than the 262,144 of the plain ids.
            EndpointPreset::KimiCode if chat_model.trim_end().ends_with("[1m]") => None,
            EndpointPreset::KimiCode => Some(KIMI_CODE_WINDOW),
            // No published figure checked for these; a `custom` URL could serve anything.
            EndpointPreset::Deepseek | EndpointPreset::Openrouter | EndpointPreset::Custom => None,
        }
    }
}

/// Whether `id` is safe to hand to `claude --model` and to the model env vars
/// of an Endpoint account: 1 to 128 of `[A-Za-z0-9._:/~\[\]-]`. A leading `-`
/// is refused on top of that, so an id can never read as a CLI flag.
pub fn is_valid_endpoint_model(id: &str) -> bool {
    let len = id.chars().count();
    (1..=128).contains(&len)
        && !id.starts_with('-')
        && id.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '/' | '~' | '[' | ']' | '-'))
}

/// `id`, `config_dir`, `chrome_profile_dir`, `email`, `org_uuid` and
/// `created_at` deliberately carry NO `#[serde(default)]`, mirroring
/// `ProjectConfig`'s own id/path/name/created_at: they are identity or
/// filesystem-path fields where a silently-defaulted empty value is actively
/// dangerous (an empty `config_dir`/`chrome_profile_dir` resolves relative to
/// cwd - wrong-account credential/profile access - and an empty
/// `email`/`org_uuid` would falsely "match" every other broken entry in
/// `find_duplicate`'s comparisons). A JSON object missing one of these is
/// genuine corruption; `accounts::store::load`'s per-entry lenient parse
/// (mirroring `deserialize_lenient_projects`) drops just that one account
/// instead of failing the whole registry. The cosmetic/informational fields
/// below use `#[serde(default)]` because a blank fallback for them is
/// harmless.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, ts_rs::TS)]
#[ts(export_to = "../../src/types/ipc.generated.ts")]
pub struct Account {
    pub id: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub colour: String,
    #[serde(default)]
    pub icon: String,
    pub config_dir: std::path::PathBuf,
    pub chrome_profile_dir: std::path::PathBuf,
    pub email: String,
    pub org_uuid: String,
    /// Raw `organizationType` from `oauthAccount` (e.g. whatever Claude Code's
    /// `.claude.json` calls the Pro/Max/Team tier). Passed through verbatim;
    /// human-friendly labeling is a frontend concern.
    #[serde(default)]
    pub subscription_tier: String,
    pub created_at: String,
    /// Opt-in for Jarvis fleet worker spawns (todo 272, "Fleet account
    /// allocation"): only accounts with this set to `true` are eligible to be
    /// auto-picked by `pick_worker_account`, or named explicitly in a
    /// `spawn_worker` call. `#[serde(default)]` so every pre-existing
    /// `accounts.json` on disk (written before this field existed) loads as
    /// `false` - work accounts are never silently drafted into a fleet.
    /// `Settings.default_account_id` is always eligible regardless of this
    /// flag (see `accounts::eligible_pool`), so the pool is never empty and
    /// v1's spawn-under-default behavior is preserved when nothing is opted
    /// in.
    #[serde(default)]
    pub fleet_eligible: bool,
    /// Billing kind. An `ApiCredit` account stores the linked Console
    /// account's email (empty when unknown) in `email` and the Console org's
    /// uuid (the membership with capability `api`) in `org_uuid`; both stay
    /// required strings for the reasons above.
    #[serde(default)]
    pub kind: AccountKind,
    /// Present on an `Endpoint` account only. `None` on every account written
    /// before this field existed.
    #[serde(default)]
    #[ts(optional)]
    pub endpoint: Option<EndpointConfig>,
    /// Present on a `Harness` account only; `None` on every account written
    /// before this field existed.
    #[serde(default)]
    #[ts(optional)]
    pub harness: Option<HarnessConfig>,
}

impl Account {
    pub fn is_harness(&self) -> bool {
        self.kind == AccountKind::Harness
    }

    pub fn is_api_credit(&self) -> bool {
        self.kind == AccountKind::ApiCredit
    }

    pub fn is_endpoint(&self) -> bool {
        self.kind == AccountKind::Endpoint
    }

    /// An account whose models are its own list, not Claude's tiers: the tier rules
    /// of `resolve_tier` do not apply to it.
    pub fn serves_own_models(&self) -> bool {
        self.is_endpoint() || self.is_harness()
    }
}

/// Turns a free-typed label into a filesystem- and slug-safe identifier used
/// for the profile dir name (`~/.claude-<slug>`) and default chrome-profile
/// naming. Lowercases, keeps `[a-z0-9-]`, collapses everything else to `-`,
/// trims leading/trailing dashes, and falls back to `"account"` if that
/// leaves nothing usable.
pub fn slugify(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut last_was_dash = false;
    for ch in label.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            last_was_dash = false;
        } else if !last_was_dash && !out.is_empty() {
            out.push('-');
            last_was_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    if out.is_empty() {
        "account".to_string()
    } else {
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugify_lowercases_and_collapses_separators() {
        assert_eq!(slugify("Personal"), "personal");
        assert_eq!(slugify("Work (Fibo)"), "work-fibo");
        assert_eq!(slugify("  spaced   out  "), "spaced-out");
    }

    #[test]
    fn slugify_falls_back_when_nothing_usable() {
        assert_eq!(slugify("!!!"), "account");
        assert_eq!(slugify(""), "account");
    }

    #[test]
    fn account_roundtrips_json() {
        let a = Account { harness: None,
            id: "id-1".into(),
            label: "Personal".into(),
            colour: "#ff0000".into(),
            icon: "user".into(),
            config_dir: std::path::PathBuf::from("C:/home/.claude-personal"),
            chrome_profile_dir: std::path::PathBuf::from("C:/appdata/chrome-profiles/id-1"),
            email: "a@example.com".into(),
            org_uuid: "org-1".into(),
            subscription_tier: "claude_max".into(),
            created_at: "2026-07-07T00:00:00Z".into(),
            fleet_eligible: false,
            kind: AccountKind::Subscription,
            endpoint: None,
        };
        let raw = serde_json::to_string(&a).unwrap();
        let back: Account = serde_json::from_str(&raw).unwrap();
        assert_eq!(a, back);
    }

    #[test]
    fn account_without_kind_loads_as_subscription() {
        // An accounts.json entry written before `kind` existed.
        let raw = r##"{"id":"id-1","label":"Personal","colour":"#fff","icon":"user",
            "config_dir":"C:/home/.claude-personal","chrome_profile_dir":"C:/x/id-1",
            "email":"a@example.com","org_uuid":"org-1","created_at":"2026-07-07T00:00:00Z"}"##;
        let a: Account = serde_json::from_str(raw).unwrap();
        assert_eq!(a.kind, AccountKind::Subscription);
        assert!(!a.is_api_credit());
        assert!(!a.is_endpoint());
        assert_eq!(a.endpoint, None);
    }

    #[test]
    fn endpoint_account_roundtrips_and_a_trimmed_config_still_loads() {
        let raw = r##"{"id":"e1","label":"Kimi","config_dir":"C:/h/.claude-kimi","chrome_profile_dir":"C:/x/e1",
            "email":"","org_uuid":"","created_at":"2026-11-23T00:00:00Z","kind":"endpoint",
            "endpoint":{"preset":"kimi_code","base_url":"https://api.kimi.ai/coding/","auth_style":"x_api_key","models":["k3.1-pro"]}}"##;
        let a: Account = serde_json::from_str(raw).unwrap();
        assert!(a.is_endpoint());
        let cfg = a.endpoint.clone().unwrap();
        assert_eq!((cfg.preset, cfg.auth_style), (EndpointPreset::KimiCode, EndpointAuth::XApiKey));
        assert_eq!(cfg.models, vec!["k3.1-pro".to_string()]);
        let back: Account = serde_json::from_str(&serde_json::to_string(&a).unwrap()).unwrap();
        assert_eq!(a, back);
        // A present-but-incomplete endpoint object must not drop the account.
        let trimmed = raw.replace(r#""preset":"kimi_code","base_url":"https://api.kimi.ai/coding/","auth_style":"x_api_key","models":["k3.1-pro"]"#, "");
        let t: Account = serde_json::from_str(&trimmed).unwrap();
        assert_eq!(t.endpoint, Some(EndpointConfig::default()));
    }

    #[test]
    fn endpoint_model_ids_follow_the_safe_charset() {
        let (max, over) = ("a".repeat(128), "a".repeat(129));
        for ok in ["deepseek-v4-pro", "k3.1-pro", "moonshotai/kimi-k2:free", "claude-opus-4-8[1m]", "x~y_z", max.as_str()] {
            assert!(is_valid_endpoint_model(ok), "{ok}");
        }
        for bad in ["", " ", "a b", "a;b", "a$(x)", "a\"b", "a`b", "--flag", "-x", "ключ", over.as_str()] {
            assert!(!is_valid_endpoint_model(bad), "{bad}");
        }
    }

    #[test]
    fn account_kind_serializes_snake_case() {
        assert_eq!(serde_json::to_string(&AccountKind::ApiCredit).unwrap(), "\"api_credit\"");
        assert_eq!(serde_json::to_string(&AccountKind::Subscription).unwrap(), "\"subscription\"");
        assert_eq!(serde_json::to_string(&AccountKind::Endpoint).unwrap(), "\"endpoint\"");
        assert_eq!(serde_json::to_string(&AccountKind::Harness).unwrap(), "\"harness\"");
    }

    #[test]
    fn an_old_accounts_file_with_no_harness_field_loads_with_none() {
        // Written before `harness` existed, with every older field present.
        let raw = r##"{"id":"id-1","label":"Personal","colour":"#fff","icon":"user",
            "config_dir":"C:/home/.claude-personal","chrome_profile_dir":"C:/x/id-1",
            "email":"a@example.com","org_uuid":"org-1","created_at":"2026-07-07T00:00:00Z","kind":"endpoint"}"##;
        let a: Account = serde_json::from_str(raw).unwrap();
        assert_eq!(a.harness, None);
        assert!(!a.is_harness());
    }

    #[test]
    fn a_harness_config_stored_before_the_warning_fields_loads_with_them_empty() {
        // The shape S1d wrote: every key it had, none of `client_warned` or `login_expired`.
        let raw = r##"{"id":"g1","label":"Google","config_dir":"C:/d/harness/g1","chrome_profile_dir":"C:/x/g1",
            "email":"","org_uuid":"","created_at":"2026-12-19T00:00:00Z","kind":"harness",
            "harness":{"provider":"antigravity","models":[{"id":"gemini-4-hydrogen","label":"Hydrogen","efforts":["low"]}],
            "default_model":"gemini-4-hydrogen","tier":"free-tier"}}"##;
        let cfg = serde_json::from_str::<Account>(raw).unwrap().harness.unwrap();
        assert_eq!(cfg.models.len(), 1, "the older fields survive");
        assert!(cfg.client_warned.is_empty() && !cfg.login_expired);
        // And the new fields round-trip.
        let mut with = cfg.clone();
        with.client_warned = vec!["c:/work/a".into()];
        with.login_expired = true;
        let back: HarnessConfig = serde_json::from_str(&serde_json::to_string(&with).unwrap()).unwrap();
        assert_eq!(back, with);
    }

    #[test]
    fn a_harness_account_roundtrips_and_a_trimmed_config_still_loads() {
        let raw = r##"{"id":"g1","label":"Google","config_dir":"C:/d/harness/g1","chrome_profile_dir":"C:/x/g1",
            "email":"","org_uuid":"","created_at":"2026-12-19T00:00:00Z","kind":"harness",
            "harness":{"provider":"antigravity","models":[{"id":"gemini-4-hydrogen","label":"Hydrogen","efforts":["low","high"]}],
            "default_model":"gemini-4-hydrogen","tier":"free-tier"}}"##;
        let a: Account = serde_json::from_str(raw).unwrap();
        assert!(a.is_harness());
        assert!(!a.is_endpoint() && !a.is_api_credit());
        let cfg = a.harness.clone().unwrap();
        assert_eq!(cfg.provider, HarnessProvider::Antigravity);
        assert_eq!(cfg.models[0].efforts, vec!["low".to_string(), "high".to_string()]);
        let back: Account = serde_json::from_str(&serde_json::to_string(&a).unwrap()).unwrap();
        assert_eq!(a, back);
        // A present-but-incomplete harness object (and an incomplete model row) must not drop the account.
        let trimmed = r##"{"id":"g1","label":"Google","config_dir":"C:/d/harness/g1","chrome_profile_dir":"C:/x/g1",
            "email":"","org_uuid":"","created_at":"2026-12-19T00:00:00Z","kind":"harness","harness":{"models":[{"id":"m"}]}}"##;
        let t: Account = serde_json::from_str(trimmed).unwrap();
        let cfg = t.harness.unwrap();
        assert_eq!(cfg.provider, HarnessProvider::Antigravity);
        assert_eq!(cfg.models[0].id, "m");
        assert_eq!((cfg.default_model, cfg.tier), (None, None));
        let empty: Account = serde_json::from_str(&trimmed.replace(r#""models":[{"id":"m"}]"#, "")).unwrap();
        assert_eq!(empty.harness, Some(HarnessConfig::default()));
    }
}
