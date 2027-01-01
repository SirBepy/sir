//! Notification firing: workFinished / questionAsked.

use crate::notifications::audio;
use crate::tray::{NotifMode, NotificationRule};
use crate::state::AppState;
use crate::types::Settings;
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotifKind { WorkFinished, QuestionAsked }

#[derive(Default, Debug)]
pub struct NotifContext {
    pub name: Option<String>,
    pub percent: Option<u32>,
    /// Account label for `{account}` (multi-account milestone 08), e.g.
    /// "Work" so a threshold alert reads "Work hit 80%". `None` on the legacy
    /// single-cookie poll path (no account context) - the template's
    /// `{account}` token renders as an empty string in that case.
    pub account: Option<String>,
}

/// The configured rule for a turn-end notification: always the global one, never
/// a per-chat or per-project override.
pub fn rule_for(cfg: &crate::tray::NotificationsConfig, kind: NotifKind) -> NotificationRule {
    match kind {
        NotifKind::WorkFinished => cfg.work_finished.clone(),
        NotifKind::QuestionAsked => cfg.question_asked.clone(),
    }
}

pub(crate) fn should_suppress(settings: &Settings, mode: NotifMode) -> bool {
    if settings.mute_all() { return true; }
    matches!(mode, NotifMode::Sound | NotifMode::Voice) && settings.mute_sounds()
}

pub fn fire(
    app: &AppHandle,
    kind: NotifKind,
    ctx: NotifContext,
) {
    // A debug (`cargo tauri dev`) build never fires sound/voice notifications.
    // It shares the same machine (and often the same live moment) as the
    // installed production app, which already pings for the same events -
    // without this, every real notification plays twice.
    if cfg!(debug_assertions) {
        log::debug!("notification suppressed: debug build");
        return;
    }
    let state = app.state::<AppState>();
    let settings_snapshot = state.settings.lock().unwrap().clone();
    // Meeting gate: while a meeting is detected (camera/mic in use or a meeting
    // app producing audio) and the setting is on (default), drop the ping so it
    // doesn't interrupt the call. The meeting flag is always false off-Windows.
    if settings_snapshot.pause_notifications_in_meeting()
        && state.meeting_active.load(std::sync::atomic::Ordering::Relaxed)
    {
        log::debug!("notification suppressed: meeting active");
        return;
    }
    let cfg: crate::tray::NotificationsConfig = (&settings_snapshot).try_into().unwrap_or_default();
    let rule = rule_for(&cfg, kind);
    if !rule.enabled { return; }
    if should_suppress(&settings_snapshot, rule.mode) { return; }
    match rule.mode {
        NotifMode::Sound => audio::play_sound_file(app, &rule.sound_file),
        NotifMode::Voice => {
            let text = render_template(&rule.template, &ctx);
            if text.is_empty() { return; }
            speak(app, &text, rule.voice_name.as_deref());
        }
    }
}

pub fn render_template(tpl: &str, ctx: &NotifContext) -> String {
    let name = sanitize(ctx.name.as_deref().unwrap_or(""));
    let pct = ctx.percent.map(|p| format!("{p}%")).unwrap_or_default();
    let account = sanitize(ctx.account.as_deref().unwrap_or(""));
    sanitize(
        &tpl.replace("{name}", &name)
            .replace("{percent}", &pct)
            .replace("{account}", &account),
    )
}

fn sanitize(s: &str) -> String {
    let mapped: String = s.chars()
        .map(|c| if matches!(c, '_' | '-') { ' ' } else { c })
        .collect();
    mapped.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn project_name_from_cwd(cwd: &str) -> Option<String> {
    let last = cwd.rsplit(|c| c == '/' || c == '\\').next()?.to_string();
    if last.is_empty() { None } else { Some(last) }
}

fn speak(app: &AppHandle, text: &str, voice: Option<&str>) {
    if let Some(v) = voice {
        let status = crate::notifications::piper::status();
        let has_voice = status.voices.iter().any(|e| e.id == v && e.installed);
        if status.installed && has_voice {
            let app = app.clone();
            let text = text.to_string();
            let voice = v.to_string();
            tauri::async_runtime::spawn(async move {
                match crate::notifications::piper::synthesize(&text, &voice).await {
                    Ok(wav) => audio::play_wav(&app, &wav),
                    Err(e) => {
                        log::warn!("piper synth failed: {e}; falling back to web speech");
                        let _ = app.emit("speak-fallback", serde_json::json!({
                            "text": text, "voiceName": voice,
                        }));
                    }
                }
            });
            return;
        }
    }
    let _ = app.emit("speak-fallback", serde_json::json!({
        "text": text, "voiceName": voice,
    }));
}

pub fn speak_public(app: &AppHandle, text: &str, voice: Option<&str>) { speak(app, text, voice) }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tray::NotificationsConfig;

    #[test]
    fn should_suppress_returns_false_when_all_flags_off() {
        let s = Settings::default();
        assert!(!should_suppress(&s, NotifMode::Sound));
        assert!(!should_suppress(&s, NotifMode::Voice));
    }

    #[test]
    fn should_suppress_returns_true_when_mute_all_regardless_of_mode() {
        let mut s = Settings::default();
        s.extra.insert("muteAll".into(), serde_json::Value::Bool(true));
        assert!(should_suppress(&s, NotifMode::Sound));
        assert!(should_suppress(&s, NotifMode::Voice));
    }

    #[test]
    fn should_suppress_mutes_sound_and_voice_when_mute_sounds() {
        let mut s = Settings::default();
        s.extra.insert("muteSounds".into(), serde_json::Value::Bool(true));
        assert!(should_suppress(&s, NotifMode::Sound));
        assert!(should_suppress(&s, NotifMode::Voice));
    }

    #[test]
    fn template_substitutes_name() {
        let out = render_template("{name} is done", &NotifContext {
            name: Some("my_project".into()), percent: None, account: None,
        });
        assert_eq!(out, "my project is done");
    }

    #[test]
    fn template_substitutes_percent() {
        let out = render_template("{percent} threshold", &NotifContext {
            name: None, percent: Some(80), account: None,
        });
        assert_eq!(out, "80% threshold");
    }

    /// Milestone 08: `{account}` lets a threshold template distinguish which
    /// account crossed ("Work hit 80%").
    #[test]
    fn template_substitutes_account() {
        let out = render_template("{account} hit {percent}", &NotifContext {
            name: None, percent: Some(80), account: Some("Work".into()),
        });
        assert_eq!(out, "Work hit 80%");
    }

    /// Legacy single-cookie poll path has no account context - `{account}`
    /// must render as empty rather than leaving the literal token behind.
    #[test]
    fn template_account_token_empty_on_legacy_path() {
        let out = render_template("{account}{percent} threshold reached", &NotifContext {
            name: None, percent: Some(50), account: None,
        });
        assert_eq!(out, "50% threshold reached");
    }

    #[test]
    fn sanitize_collapses_whitespace_and_underscores() {
        assert_eq!(sanitize("foo_bar   baz-quux"), "foo bar baz quux");
    }

    #[test]
    fn project_name_last_path_component() {
        assert_eq!(project_name_from_cwd("C:\\Users\\tecno\\Desktop\\alpha"), Some("alpha".into()));
        assert_eq!(project_name_from_cwd("/home/tecno/beta"), Some("beta".into()));
        assert_eq!(project_name_from_cwd(""), None);
    }

    /// A turn-end notification carries the one configured rule and no per-chat or
    /// per-project voice: the same config yields the same sound and pack for
    /// every chat, whatever the settings hold from the removed characters era.
    #[test]
    fn a_turn_end_notification_plays_the_configured_rule_only() {
        let cfg = NotificationsConfig::default();
        let work = rule_for(&cfg, NotifKind::WorkFinished);
        assert_eq!(work, cfg.work_finished);
        assert_eq!(work.sound_pack, "default");
        let question = rule_for(&cfg, NotifKind::QuestionAsked);
        assert_eq!(question, cfg.question_asked);
        assert_eq!(question.sound_pack, "default");
    }

    /// Old `characterSoundSlots` / `sessionCharacters` keys sit inert in `extra`:
    /// they neither silence a notification nor change which rule fires.
    #[test]
    fn leftover_character_settings_neither_mute_nor_change_the_rule() {
        let s: Settings = serde_json::from_str(
            r#"{ "characterSoundSlots": { "workFinished": false, "questionAsked": false },
                 "sessionCharacters": { "s1": "peon" } }"#,
        )
        .unwrap();
        assert!(!should_suppress(&s, NotifMode::Sound));
        let cfg: NotificationsConfig = (&s).try_into().unwrap_or_default();
        assert_eq!(rule_for(&cfg, NotifKind::WorkFinished).sound_pack, "default");
    }
}
