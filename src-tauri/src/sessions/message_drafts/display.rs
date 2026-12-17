//! Pure lookups and display helpers over a draft: no store access, so the
//! mutation module stays about writes.

use super::types::{DraftAuthor, DraftService, DraftTarget, DraftVariant};

/// The newest version this variant got from the AI, which is what a user edit
/// diverged FROM - the other half of the diff the injected block carries.
pub fn last_ai_body(variant: &DraftVariant) -> &str {
    variant
        .versions
        .iter()
        .rev()
        .find(|v| v.author == DraftAuthor::Ai)
        .map(|v| v.body.as_str())
        .unwrap_or("")
}

/// Platforms read off a free-text recipient, first match wins. Discord sits
/// before the Claude-chat catch-all because "Server chat / Discord" is a
/// Discord channel, not another Claude chat. "Prompts" is a prompt the user
/// pastes into another Claude chat.
const PLATFORM_KEYWORDS: &[(&[&str], &str)] = &[
    (&["discord"], "Discord"),
    (&["slack"], "Slack"),
    (&["shortcut", "sc-"], "Shortcut"),
    (&["linear"], "Linear"),
    (&["github", "pull request"], "GitHub"),
    (&["email", "e-mail", "gmail"], "Email"),
    (&["standup"], "Standup"),
    (&["prompt", "claude", "chat"], "Prompts"),
];

/// What the Prompts platform was called before; drafts written then still
/// carry it on disk.
const LEGACY_PROMPTS: &str = "Claude chats";

/// A stored platform name as the panel should show it.
pub fn canonical_platform(platform: &str) -> &str {
    if platform == LEGACY_PROMPTS { "Prompts" } else { platform }
}

/// Where a draft written before `platform` was recorded gets posted, read off
/// its text. Only Shortcut leaves a trace: a member mention pasted as a
/// `shortcutapp://` link, or a leading `@name` on a draft whose topic names an
/// `sc-` ticket. A draft that only mentions a ticket (a Slack DM about sc-56160)
/// is not a Shortcut comment.
pub fn infer_platform_from_body(topic: &str, body: &str) -> Option<&'static str> {
    if body.contains("shortcutapp://") {
        return Some("Shortcut");
    }
    let mentions_first = body.trim_start().starts_with('@');
    let lower = topic.to_lowercase();
    let names_ticket = lower
        .match_indices("sc-")
        .any(|(i, m)| lower[i + m.len()..].starts_with(|c: char| c.is_ascii_digit()));
    (mentions_first && names_ticket).then_some("Shortcut")
}

/// Best guess at where a draft goes, from recipient text like "Shortcut
/// ticket sc-56117" or "Tajana (Linear comment on REV-7345)". `None` for a
/// plain name.
pub fn infer_platform(recipient: &str) -> Option<&'static str> {
    let text = recipient.to_lowercase();
    PLATFORM_KEYWORDS
        .iter()
        .find(|(words, _)| words.iter().any(|w| text.contains(w)))
        .map(|(_, platform)| *platform)
}

/// The first Shortcut ticket (`sc-56117`, or a story URL's number) in `text`.
fn shortcut_key(text: &str) -> Option<DraftTarget> {
    let lower = text.to_lowercase();
    let digits_after = |at: usize| -> String { lower[at..].chars().take_while(char::is_ascii_digit).collect() };
    // "misc-12" is not a ticket: `sc-` must start a word.
    let candidates = lower
        .match_indices("sc-")
        .filter(|(i, _)| *i == 0 || !lower.as_bytes()[i - 1].is_ascii_alphanumeric())
        .map(|(i, m)| i + m.len())
        .chain(lower.match_indices("/story/").map(|(i, m)| i + m.len()));
    candidates.map(digits_after).find(|d| !d.is_empty()).map(|n| DraftTarget {
        service: DraftService::Shortcut,
        key: format!("sc-{n}"),
        id: n,
    })
}

/// The first Linear identifier (`REV-7345`: 2-6 capital letters, a dash, digits) in `text`.
fn linear_key(text: &str) -> Option<DraftTarget> {
    let bytes = text.as_bytes();
    (0..bytes.len()).find_map(|start| {
        if start > 0 && bytes[start - 1].is_ascii_alphanumeric() {
            return None;
        }
        let letters = bytes[start..].iter().take_while(|b| b.is_ascii_uppercase()).count();
        let dash = start + letters;
        if !(2..=6).contains(&letters) || bytes.get(dash) != Some(&b'-') {
            return None;
        }
        let digits = bytes[dash + 1..].iter().take_while(|b| b.is_ascii_digit()).count();
        // Technical terms that read as identifiers ("UTF-8", "SHA-256").
        const NOT_TEAMS: &[&str] = &["UTF", "SHA", "ISO", "HTTP", "COVID", "GPT", "AES", "RSA", "MD", "TLS", "SSL", "IPV"];
        (digits > 0 && !NOT_TEAMS.contains(&&text[start..dash])).then(|| {
            let key = text[start..dash + 1 + digits].to_string();
            DraftTarget { service: DraftService::Linear, id: key.clone(), key }
        })
    })
}

/// The ticket an old draft is for, read off its text for a draft whose
/// `platform` is Shortcut or Linear: the recipient first ("Tajana (Linear
/// comment on REV-7345)"), then the topic, then the body. `None` for any other
/// platform or when no ticket is named.
pub fn infer_target(platform: Option<&str>, recipient: &str, topic: &str, body: &str) -> Option<DraftTarget> {
    let find = match platform?.to_lowercase().as_str() {
        "shortcut" => shortcut_key,
        "linear" => linear_key,
        _ => return None,
    };
    [recipient, topic, body].into_iter().find_map(find)
}

/// "Bruno #2". The speakable id the injected block and the panel both use.
pub fn handle_of(variant: &DraftVariant) -> String {
    format!("{} #{}", variant.recipient, variant.handle_n)
}

/// The version the card is currently showing for this variant.
pub fn current_body(variant: &DraftVariant) -> &str {
    variant
        .versions
        .iter()
        .find(|v| v.n == variant.current)
        .or_else(|| variant.versions.last())
        .map(|v| v.body.as_str())
        .unwrap_or("")
}
