//! `ask_user_question` argument validation (todo 818). The `domain`/`badges`
//! enums were advertised but enforced nowhere, so a bad value vanished while
//! the tool still answered `{"acknowledged": true}`. Case/hyphen/space slips
//! normalize; anything else is rejected with the allowed set named. A `ux`
//! question needs a `preview` on at least one option or on the question, and no
//! `preview` anywhere may be only text (`preview_kind`).

use once_cell::sync::Lazy;
use regex::Regex;
use serde_json::Value;

use super::preview_kind::is_text_only;
use crate::mcp::tool_schemas::{OPTION_BADGES, QUESTION_DOMAINS, QUESTION_KINDS};

/// The `kind` of the tiny question that waits only in the Feed. The daemon names
/// the same value (`hooks_server::tiny_question::KIND_YES_NO`).
pub const KIND_YES_NO: &str = "yes_no";

/// The earlier card ids the call says it differs from (`differs_from`): a list of ids, or
/// one id as a plain string. Empty when the call has none. Anything else is refused, because
/// a quietly ignored override would leave the asker believing a repeat was let through on purpose.
pub fn normalize_differs_from(args: &Value) -> Result<Vec<String>, String> {
    let bad = || {
        "`differs_from` is a list of the earlier card ids named in the refusal (for example [\"D12\"]). \
Nothing was shown to the user - call ask_user_question again."
            .to_string()
    };
    let ids: Vec<&Value> = match args.get("differs_from") {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(items)) => items.iter().collect(),
        Some(one @ Value::String(_)) => vec![one],
        Some(_) => return Err(bad()),
    };
    ids.into_iter()
        .map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string).ok_or_else(bad))
        .collect()
}

/// The call's `topic`: the id of the decision this question settles (pc-2004). `Ok(None)` when
/// absent. A malformed one is refused with the spelling named, because a quietly dropped topic
/// would leave the asker believing a sibling asking the same decision is stopped. The daemon checks
/// it again (`ask_dedupe::normalize_topic`), so this only gives the model the error early.
pub fn normalize_topic(args: &Value) -> Result<Option<String>, String> {
    match args.get("topic") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => crate::daemon::hooks_server::ask_dedupe::normalize_topic(s)
            .map(Some)
            .map_err(|e| format!("{e} Nothing was shown to the user - call ask_user_question again.")),
        Some(_) => Err("`topic` must be a string id. Nothing was shown to the user - call ask_user_question again.".to_string()),
    }
}

/// The `title` cap, in characters: a few words that fit the card's header beside the project icon.
pub const MAX_TITLE_CHARS: usize = 60;

/// The call's `title`: a few words naming what the whole card is about, shown in the card's header instead of the asking
/// chat's name (Joe, 2026-12-28). `Ok(None)` when absent or blank. Over the cap, not a string, or holding a line break is
/// refused, because a quietly cut title would read as the asker's own words.
pub fn normalize_title(args: &Value) -> Result<Option<String>, String> {
    match args.get("title") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => title_text(s).map_err(|e| format!("{e} - call ask_user_question again.")),
        Some(_) => Err(bad_title("must be a string")),
    }
}

/// The title check on its own, also run by the daemon's question route, which takes any body.
pub fn title_text(raw: &str) -> Result<Option<String>, String> {
    let t = raw.trim();
    if t.is_empty() {
        Ok(None)
    } else if t.chars().any(|c| c.is_control() || c == '\u{2028}' || c == '\u{2029}') {
        Err(bad_title("holds a line break or a control character"))
    } else if t.chars().count() > MAX_TITLE_CHARS {
        Err(bad_title("is too long"))
    } else {
        Ok(Some(t.to_string()))
    }
}

fn bad_title(why: &str) -> String {
    format!("`title` {why}: a few plain words, at most {MAX_TITLE_CHARS} characters, on one line. Nothing was shown to the user")
}

/// The reword of an open card (`replaces`, with the asker's words to Joe in `clarify_reply`):
/// `Ok(None)` for an ordinary call. A `clarify_reply` with no `replaces` is refused, because a
/// quietly dropped reply would leave the asker believing Joe read its explanation.
pub fn normalize_clarify(args: &Value) -> Result<Option<(String, Option<String>)>, String> {
    let bad = |what: &str| {
        format!(
            "`{what}` must be a non-empty string: `replaces` is the id of your own open card that this call rewords, \
`clarify_reply` your explanation to the user (it needs `replaces`). Nothing was shown to the user - call ask_user_question again."
        )
    };
    let field = |name: &str| -> Result<Option<String>, String> {
        match args.get(name) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) if !s.trim().is_empty() => Ok(Some(s.trim().to_string())),
            Some(_) => Err(bad(name)),
        }
    };
    let (replaces, reply) = (field("replaces")?, field("clarify_reply")?);
    match (replaces, reply) {
        (None, None) => Ok(None),
        (None, Some(_)) => Err(bad("clarify_reply")),
        (Some(r), reply) => {
            if reply.as_ref().is_some_and(|t| t.len() > crate::daemon::methods::clarify_question::MAX_REPLY_BYTES) {
                return Err(format!(
                    "`clarify_reply` is over {} bytes: shorten it. Nothing was shown to the user - call ask_user_question again.",
                    crate::daemon::methods::clarify_question::MAX_REPLY_BYTES
                ));
            }
            Ok(Some((r, reply)))
        }
    }
}

/// What the call's `kind` asks for, checked against the (already normalized)
/// `questions`. `Ok(None)` is an ordinary question card and changes nothing.
/// `Ok(Some(questions))` is a tiny yes/no: exactly one question carrying only its
/// text, with the two fixed options filled in, so the Feed card and the answer
/// path read the same labels the model never has to spell. `Err` means nothing
/// was posted.
///
/// Everything that would make a floating, multi-part card is refused instead of
/// dropped, because a quietly stripped `reply` or `preview` would leave the asker
/// believing Joe saw it.
pub fn normalize_kind(args: &Value, questions: &Value) -> Result<Option<Value>, String> {
    let Some(kind) = args.get("kind").filter(|k| !k.is_null()) else { return Ok(None) };
    let canon = kind.as_str().map(canonical);
    if canon.as_deref() != Some(KIND_YES_NO) {
        return Err(format!(
            "kind {kind} is not one of {}. Leave `kind` out for an ordinary question. Nothing was shown to the user - call ask_user_question again.",
            allowed(&QUESTION_KINDS)
        ));
    }
    let mut problems: Vec<String> = Vec::new();
    let items = questions.as_array().map_or(&[][..], Vec::as_slice);
    if items.len() != 1 {
        problems.push(format!("a yes_no question is exactly one question, this call has {}", items.len()));
    }
    for (field, why) in [
        ("reply", "a yes_no question has no first slide"),
        ("reviewer_tool_use_id", "a yes_no question is not a final stamp"),
    ] {
        if args.get(field).is_some_and(|v| !v.is_null()) {
            problems.push(format!("`{field}` is not allowed: {why}"));
        }
    }
    if args.get("final_stamp").and_then(Value::as_bool) == Some(true) {
        problems.push("`final_stamp` is not allowed: a yes_no question is not a final stamp".to_string());
    }
    let mut fixed = items.first().cloned().unwrap_or(Value::Null);
    if let Some(q) = fixed.as_object_mut() {
        if q.get("question").and_then(Value::as_str).map_or(true, |t| t.trim().is_empty()) {
            problems.push("`question` needs the words to ask".to_string());
        }
        for field in ["options", "preview", "preview_slug", "ordered", "multiSelect", "copy"] {
            let present = match q.get(field) {
                None | Some(Value::Null) | Some(Value::Bool(false)) => false,
                Some(Value::Array(a)) => !a.is_empty(),
                Some(_) => true,
            };
            if present {
                problems.push(format!("`{field}` is not allowed on a yes_no question (Yes and No are added for you)"));
            }
        }
        q.remove("options");
        q.remove("ordered");
        q.remove("multiSelect");
        q.insert("options".to_string(), serde_json::json!([{ "label": "Yes" }, { "label": "No" }]));
    }
    if !problems.is_empty() {
        return Err(format!(
            "{}. Nothing was shown to the user - a yes_no question is ONE question with only its words (`question`, optionally `header`); \
for anything more leave `kind` out and ask an ordinary question. Fix the call and run ask_user_question again.",
            problems.join("; ")
        ));
    }
    Ok(Some(Value::Array(vec![fixed])))
}

/// A final stamp asks whether ONE built result is good, so its pictures belong on the question.
/// An option preview there is a picture parked on "Change something", which has no look of its
/// own (Joe, 2026-12-27: a sub's stamp put its phone screenshot on that option, and the card drew
/// a phone Settings page beside it). Refused with the fix named, never moved for the asker,
/// because the asker should learn where the picture goes.
pub fn final_stamp_problems(args: &Value, questions: &Value) -> Result<(), String> {
    if args.get("final_stamp").and_then(Value::as_bool) != Some(true) {
        return Ok(());
    }
    let parked: Vec<String> = questions
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .flat_map(|(qi, q)| {
            q.get("options").and_then(Value::as_array).into_iter().flatten().enumerate().filter_map(move |(oi, o)| {
                has_preview(o.get("preview")).then(|| format!("question {} option {}", qi + 1, oi + 1))
            })
        })
        .collect();
    if parked.is_empty() {
        return Ok(());
    }
    Err(format!(
        "{} carries a preview, which a final stamp does not allow: a stamp asks whether the one built result is good, \
and an option like \"Change something\" has no look of its own. Move every picture into the question's own `preview` \
(several <img> tags in that one fragment when there are more, e.g. desktop and phone). Nothing was shown to the user - \
fix the call and run ask_user_question again.",
        parked.join(", ")
    ))
}

/// `"  Long-Term "` -> `"long_term"`, `"TOOLING"` -> `"tooling"`. Only ever
/// maps onto the enum's own spelling; it never invents a value.
fn canonical(raw: &str) -> String {
    raw.trim()
        .to_ascii_lowercase()
        .replace(['-', ' '], "_")
}

fn allowed(list: &[&str]) -> String {
    list.join(", ")
}

/// One option's `preview` HTML. The card renders it in a sandboxed frame with
/// the app's stylesheets, so a realistic fragment is a few KB; this caps a
/// runaway paste before it rides every pending-prompt snapshot.
const MAX_PREVIEW_BYTES: usize = 64 * 1024;

/// What a missing or blank `preview` means for the caller: `None` accepts it,
/// `Some(message)` is the problem to report. A question's preview and an
/// option's differ only here (and in the label), so one check serves both.
struct PreviewRule<'a> {
    missing: Option<&'a str>,
    empty: Option<&'a str>,
    /// Where this preview's words belong when it turns out to be only text.
    words_go_in: &'a str,
}

/// The one definition of "this `preview` value counts": a string of HTML that is
/// under the byte cap, not blank where the rule rejects blanks, and something to
/// look at. `label` prefixes the problem (`question 2`, `question 2 option 1`).
fn check_preview(value: Option<&Value>, label: &str, rule: &PreviewRule) -> Option<String> {
    let problem = match value.filter(|p| !p.is_null()) {
        None => rule.missing?.to_string(),
        // The cap is checked before blankness: a rule that tolerates a blank
        // preview must still refuse a whitespace paste over the cap.
        Some(Value::String(s)) if s.len() > MAX_PREVIEW_BYTES => {
            format!("preview is {} bytes, over the {MAX_PREVIEW_BYTES}-byte cap", s.len())
        }
        Some(Value::String(s)) if s.trim().is_empty() => rule.empty?.to_string(),
        Some(Value::String(s)) if is_text_only(s) => format!(
            "preview is only text. A preview is for something to look at (a screenshot, a component, a mockup): \
put those words in {} as markdown and send no preview (a ux question only about wording also leaves `domain` out)",
            rule.words_go_in
        ),
        Some(Value::String(s)) => match super::preview_images::refusal(s) {
            Some(broken) => broken,
            None => return None,
        },
        Some(_) => "preview must be a string of HTML".to_string(),
    };
    Some(format!("{label}: {problem}"))
}

/// The question's own `preview`: optional, never required, but when present it
/// must be a non-empty string under the same cap as an option's.
fn question_preview_problems(q: &Value, n: usize) -> Vec<String> {
    let rule = PreviewRule {
        missing: None,
        empty: Some("preview is empty, leave it out instead"),
        words_go_in: "`question`",
    };
    check_preview(q.get("preview"), &format!("question {n}"), &rule).into_iter().collect()
}

/// True when `value` is a non-blank string: a preview that will actually draw.
fn has_preview(value: Option<&Value>) -> bool {
    value.and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
}

/// Option-level `preview` problems. A `ux` question exists to show how things
/// LOOK, so it needs a picture somewhere: on at least one option, or on the
/// question itself. An option without one renders as a plain option (Joe,
/// 2026-11-19: a model that had one screenshot copied it onto every option
/// because every option was required to carry one). A present preview is
/// still type- and size-checked on every domain.
fn preview_problems(q: &Value, n: usize) -> Vec<String> {
    let options = q.get("options").and_then(Value::as_array);
    let rule = PreviewRule { missing: None, empty: None, words_go_in: "this option's `description`" };
    let mut out: Vec<String> = options
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(oi, opt)| check_preview(opt.get("preview"), &format!("question {n} option {}", oi + 1), &rule))
        .collect();
    let is_ux = q.get("domain").and_then(Value::as_str) == Some("ux");
    let shown = has_preview(q.get("preview")) || options.into_iter().flatten().any(|o| has_preview(o.get("preview")));
    // A question preview that is present but bad is already reported by
    // question_preview_problems; a second "needs a preview" would contradict it.
    let own_given = q.get("preview").is_some_and(|p| !p.is_null());
    // A ux question with no options asks for free text: nothing to compare, so no picture is owed.
    let has_options = options.is_some_and(|o| !o.is_empty());
    if is_ux && has_options && !shown && out.is_empty() && !own_given {
        out.push(format!("question {n}: a ux question needs a preview on at least one option or on the question itself"));
    }
    out
}

/// `ordered` asks Joe to put the options in order, so it needs something to
/// order, and it is a different gesture from `multiSelect` (a ticked set with no
/// positions): both on one question would leave the card with no right reading.
fn ordered_problems(q: &Value, n: usize) -> Vec<String> {
    let Some(ordered) = q.get("ordered").filter(|v| !v.is_null()) else { return Vec::new() };
    let Some(on) = ordered.as_bool() else {
        return vec![format!("question {n}: ordered must be true or false")];
    };
    if !on {
        return Vec::new();
    }
    let mut out = Vec::new();
    let options = q.get("options").and_then(Value::as_array).map_or(0, Vec::len);
    if options < 2 {
        out.push(format!("question {n}: an ordered question needs at least two options to put in order"));
    }
    if q.get("multiSelect").and_then(Value::as_bool) == Some(true) {
        out.push(format!("question {n}: ordered and multiSelect cannot be combined, pick one"));
    }
    out
}

/// An HTML tag a model writes into markdown text. The card escapes it, so the
/// reader sees the tag as words (Joe, 2026-12-15: a card ended in a literal
/// `<img src="file:///...">`). Only tags that draw or lay something out are listed,
/// so `Vec<String>` or `<T>` in prose is never refused.
static HTML_IN_TEXT: Lazy<Regex> = Lazy::new(|| {
    Regex::new(
        r"(?i)</?(?:img|svg|picture|video|iframe|canvas|div|span|table|thead|tbody|tr|td|th|p|br|a|button|input|style|script|h[1-6]|ul|ol|li|section|figure|center|font|b|i|u|em|strong|pre|kbd|details|summary)\b[^<>]*>",
    )
    .unwrap()
});
static CODE_FENCE: Lazy<Regex> = Lazy::new(|| Regex::new(r"(?s)(```|~~~).*?(?:```|~~~|\z)").unwrap());
static CODE_SPAN: Lazy<Regex> = Lazy::new(|| Regex::new(r"`[^`\n]*`").unwrap());

/// The raw HTML tag in `text` (outside code), cut to a readable length, or `None`.
fn html_tag_in(text: &str) -> Option<String> {
    let no_fences = CODE_FENCE.replace_all(text, "");
    let prose = CODE_SPAN.replace_all(&no_fences, "");
    let tag = HTML_IN_TEXT.find(&prose)?.as_str();
    Some(if tag.chars().count() > 60 { format!("{}...>", tag.chars().take(56).collect::<String>()) } else { tag.to_string() })
}

/// The problem for one text field holding a raw HTML tag, worded as the fix.
fn html_text_problem(field: &str, text: &str) -> Option<String> {
    let tag = html_tag_in(text)?;
    Some(format!(
        "{field} contains the raw HTML tag {tag}, which the card shows as literal text. \
A picture never goes in text: put it in the question's own `preview` field (an <img> of a screenshot there) and write the text as markdown"
    ))
}

/// Every text field of one question the card renders as markdown.
fn html_text_problems(q: &Value, n: usize) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for key in ["question", "header"] {
        out.extend(q.get(key).and_then(Value::as_str).and_then(|t| html_text_problem(&format!("question {n}: `{key}`"), t)));
    }
    for (oi, opt) in q.get("options").and_then(Value::as_array).into_iter().flatten().enumerate() {
        for key in ["label", "description"] {
            out.extend(opt.get(key).and_then(Value::as_str).and_then(|t| html_text_problem(&format!("question {n} option {}: `{key}`", oi + 1), t)));
        }
    }
    out
}

/// The cap on a question's `copy`, the same as `send_message`'s (`messages/validate.rs`).
const MAX_COPY_CHARS: usize = 4000;

/// A question's `copy`: paste-ready text drawn as a code block with a copy button. Optional;
/// when present it must be a non-blank string within the cap, because a card that silently drops
/// a command leaves Joe with nothing to run (the incident behind pc-2027).
fn copy_problems(q: &Value, n: usize) -> Vec<String> {
    match q.get("copy").filter(|c| !c.is_null()) {
        None => Vec::new(),
        Some(Value::String(s)) if s.trim().is_empty() => {
            vec![format!("question {n}: copy is empty, leave it out instead")]
        }
        Some(Value::String(s)) if s.chars().count() > MAX_COPY_CHARS => {
            vec![format!("question {n}: copy is {} chars, over {MAX_COPY_CHARS}", s.chars().count())]
        }
        Some(Value::String(_)) => Vec::new(),
        Some(_) => vec![format!("question {n}: copy must be a string of paste-ready text")],
    }
}

/// The `reply` text cap. Far past any answer a person reads on a card; it stops a
/// pasted log from riding every pending-prompt snapshot.
const MAX_REPLY_BYTES: usize = 64 * 1024;

/// The call's optional `reply`, as the card's first slide shows it: `{text,
/// preview?}`. A bare string is read as the text. `Ok(None)` when the call has
/// none, so a card without the slot is posted exactly as before. `questions` is
/// what the card already says, which a reply must add a finding to
/// (`reply_shape`).
pub fn normalize_reply(reply: &Value, questions: &Value) -> Result<Option<Value>, String> {
    let (text, preview) = match reply {
        Value::Null => return Ok(None),
        Value::String(s) => (Some(s.as_str()), None),
        Value::Object(map) => (map.get("text").and_then(Value::as_str), map.get("preview")),
        _ => (None, None),
    };
    let mut problems: Vec<String> = Vec::new();
    match text {
        Some(t) if t.len() > MAX_REPLY_BYTES => {
            problems.push(format!("reply: text is {} bytes, over the {MAX_REPLY_BYTES}-byte cap", t.len()));
        }
        Some(t) if !t.trim().is_empty() => {
            let has_preview = preview.and_then(Value::as_str).is_some_and(|p| !p.trim().is_empty());
            problems.extend(super::reply_shape::problems(t, questions, has_preview));
            problems.extend(html_text_problem("reply: `text`", t));
        }
        _ => problems.push("reply: needs a non-empty `text` (markdown), or leave `reply` out".to_string()),
    }
    let rule = PreviewRule {
        missing: None,
        empty: Some("preview is empty, leave it out instead"),
        words_go_in: "`reply.text`",
    };
    problems.extend(check_preview(preview, "reply", &rule));
    if !problems.is_empty() {
        return Err(format!(
            "{}. Nothing was shown to the user - `reply` is {{\"text\": markdown, \"preview\": optional HTML}}, and its text is a bold headline stating the finding, \
then up to 3 points, then (in `preview`) a picture if there is one. A reply of a sentence or two with no picture needs none of that: the card draws it above question 1. With no reply, leave `reply` out. \
Fix the value(s) and call ask_user_question again.",
            problems.join("; ")
        ));
    }
    let mut out = serde_json::json!({ "text": text.unwrap_or_default() });
    if let Some(p) = preview.filter(|p| !p.is_null()) {
        out["preview"] = p.clone();
    }
    Ok(Some(out))
}

/// Normalize `domain` and option `badges` in place and check option
/// `preview`s, or list every value that could not be recovered. `Err` means
/// nothing was posted to the user.
pub fn normalize(questions: &Value) -> Result<Value, String> {
    let Some(items) = questions.as_array() else {
        return Err("`questions` must be an array of question objects.".to_string());
    };
    if items.is_empty() {
        return Err("`questions` must contain at least one question.".to_string());
    }

    let mut problems: Vec<String> = Vec::new();
    let mut preview_issues: Vec<String> = Vec::new();
    let mut question_preview_issues: Vec<String> = Vec::new();
    let mut html_issues: Vec<String> = Vec::new();
    let mut copy_issues: Vec<String> = Vec::new();
    let mut sound_issues: Vec<String> = Vec::new();
    let mut out: Vec<Value> = Vec::with_capacity(items.len());
    for (qi, item) in items.iter().enumerate() {
        let mut q = item.clone();
        let n = qi + 1;
        let domain = q.get("domain").filter(|d| !d.is_null()).cloned();
        if let Some(domain) = domain {
            let canon = domain.as_str().map(canonical);
            match canon {
                Some(c) if QUESTION_DOMAINS.contains(&c.as_str()) => {
                    q["domain"] = Value::String(c);
                }
                _ => problems.push(format!(
                    "question {n}: domain {domain} is not one of {}",
                    allowed(&QUESTION_DOMAINS)
                )),
            }
        }
        if let Some(options) = q.get_mut("options").and_then(Value::as_array_mut) {
            for (oi, opt) in options.iter_mut().enumerate() {
                let Some(badges) = opt.get_mut("badges").filter(|b| !b.is_null()) else {
                    continue;
                };
                let Some(list) = badges.as_array_mut() else {
                    problems.push(format!("question {n} option {}: badges must be an array", oi + 1));
                    continue;
                };
                for badge in list.iter_mut() {
                    let canon = badge.as_str().map(canonical);
                    match canon {
                        Some(c) if OPTION_BADGES.contains(&c.as_str()) => {
                            *badge = Value::String(c);
                        }
                        _ => problems.push(format!(
                            "question {n} option {}: badge {badge} is not one of {}",
                            oi + 1,
                            allowed(&OPTION_BADGES)
                        )),
                    }
                }
            }
        }
        problems.extend(ordered_problems(&q, n));
        copy_issues.extend(copy_problems(&q, n));
        sound_issues.extend(super::option_sounds::problems(&q, n));
        html_issues.extend(html_text_problems(&q, n));
        // After domain normalization, so "UX" is held to the ux rule too.
        question_preview_issues.extend(question_preview_problems(&q, n));
        preview_issues.extend(preview_problems(&q, n));
        out.push(q);
    }

    if problems.is_empty()
        && preview_issues.is_empty()
        && question_preview_issues.is_empty()
        && html_issues.is_empty()
        && copy_issues.is_empty()
        && sound_issues.is_empty()
    {
        return Ok(Value::Array(out));
    }
    let mut hints: Vec<&str> = Vec::new();
    if !problems.is_empty() {
        hints.push(
            "badges and domains are fixed enum tokens, not free text (put wording like \
\"fastest, matches current focus\" in the option's `description`)",
        );
    }
    // Only for the missing picture: on any other option problem it would tell the
    // chat to add a preview it should be removing.
    if preview_issues.iter().any(|p| p.contains("a ux question needs a preview")) {
        hints.push(
            "a ux question compares how things LOOK, so give at least one option a `preview` (an HTML \
fragment using the app's own classes and CSS variables; it renders with the app's stylesheets \
loaded, scripts never run), or give the question itself one when a single picture is what it is \
about. Give an option a preview only when it differs from the others, never copy one image onto \
every option; a question about behaviour rather than looks takes another domain, and one only \
about wording leaves `domain` out - words are never a preview",
        );
    }
    if !question_preview_issues.is_empty() {
        hints.push(
            "a question's own `preview` is optional: one HTML fragment (or <img> of a screenshot) showing what the question is about; leave it out when there is nothing to show",
        );
    }
    if !html_issues.is_empty() {
        hints.push(
            "text fields are markdown and show an HTML tag as literal characters: a picture goes in the question's `preview` field \
(<img src=\"file:///C:/path/x.png\"> of a screenshot saved inside the project), words go in the text",
        );
    }
    problems.extend(question_preview_issues);
    problems.extend(preview_issues);
    if !copy_issues.is_empty() {
        hints.push("a question's `copy` is the paste-ready text Joe must run (a command, a snippet): one non-empty string, at most 4000 characters; leave it out when there is nothing to paste");
    }
    if !sound_issues.is_empty() {
        hints.push(super::option_sounds::FIX);
    }
    problems.extend(html_issues);
    problems.extend(copy_issues);
    problems.extend(sound_issues);
    Err(format!(
        "{}. Nothing was shown to the user - {}. Fix the value(s) and call ask_user_question again.",
        problems.join("; "),
        hints.join("; ")
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_title_is_trimmed_and_a_blank_or_missing_one_is_none() {
        assert_eq!(normalize_title(&json!({"title": "  Mic button placement "})), Ok(Some("Mic button placement".to_string())));
        assert_eq!(normalize_title(&json!({"title": "   "})), Ok(None));
        assert_eq!(normalize_title(&json!({})), Ok(None));
        assert_eq!(normalize_title(&json!({"title": null})), Ok(None));
        assert_eq!(normalize_title(&json!({"title": "x".repeat(MAX_TITLE_CHARS)})), Ok(Some("x".repeat(MAX_TITLE_CHARS))));
    }

    #[test]
    fn a_long_multi_line_or_non_string_title_is_refused() {
        assert!(normalize_title(&json!({"title": "x".repeat(MAX_TITLE_CHARS + 1)})).unwrap_err().contains("too long"));
        assert!(normalize_title(&json!({"title": "Mic\nplacement"})).unwrap_err().contains("line break"));
        assert!(normalize_title(&json!({"title": "Mic\u{2028}placement"})).unwrap_err().contains("line break"));
        assert!(normalize_title(&json!({"title": "Mic\tplacement"})).unwrap_err().contains("control character"));
        assert!(normalize_title(&json!({"title": 7})).unwrap_err().contains("must be a string"));
    }

    #[test]
    fn valid_payload_passes_through_unchanged() {
        let q = json!([{
            "question": "Tabs or spaces?",
            "domain": "tooling",
            "options": [{"label": "Tabs", "badges": ["recommended", "long_term"]}]
        }]);
        assert_eq!(normalize(&q).unwrap(), q);
    }

    #[test]
    fn the_current_implementation_domain_and_badge_pass_and_need_no_preview() {
        let q = json!([{
            "question": "Keep tabs?",
            "domain": "Current",
            "options": [{"label": "Tabs", "badges": ["current", "recommended"]}, {"label": "Spaces"}]
        }]);
        let out = normalize(&q).unwrap();
        assert_eq!(out[0]["domain"], "current");
        assert_eq!(out[0]["options"][0]["badges"], json!(["current", "recommended"]));
    }

    #[test]
    fn a_preview_whose_local_picture_is_missing_is_refused_naming_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let gone = dir.path().join("gone.png").display().to_string().replace('\\', "/");
        let q = json!([{
            "question": "Is this right?",
            "domain": "arch",
            "preview": format!("<img src=\"file:///{gone}\">"),
            "options": [{"label": "Yes"}]
        }]);
        let err = normalize(&q).unwrap_err();
        assert!(err.contains("question 1: preview picture(s) would show as broken") && err.contains("gone.png"), "{err}");
        let optq = json!([{
            "question": "Which?",
            "domain": "ux",
            "options": [{"label": "A", "preview": format!("<img src=\"file:///{gone}\">")}]
        }]);
        assert!(normalize(&optq).unwrap_err().contains("gone.png"));
    }

    #[test]
    fn case_and_hyphen_slips_are_normalized() {
        let q = json!([{
            "question": "Which?",
            "domain": " TOOLING ",
            "options": [{"label": "A", "badges": ["Recommended", "long-term"]}]
        }]);
        let out = normalize(&q).unwrap();
        assert_eq!(out[0]["domain"], "tooling");
        assert_eq!(out[0]["options"][0]["badges"], json!(["recommended", "long_term"]));
    }

    #[test]
    fn descriptive_badge_is_rejected_with_the_allowed_set() {
        let q = json!([{
            "question": "Which?",
            "options": [{"label": "A", "badges": ["recommended", "long-term best"]}]
        }]);
        let err = normalize(&q).unwrap_err();
        assert!(err.contains("question 1 option 1"), "{err}");
        assert!(err.contains("long-term best"), "{err}");
        assert!(err.contains("short_term"), "{err}");
    }

    #[test]
    fn every_bad_value_is_reported_in_one_error() {
        let q = json!([
            {"question": "A", "domain": "process"},
            {"question": "B", "options": [{"label": "x", "badges": ["best"]}]}
        ]);
        let err = normalize(&q).unwrap_err();
        assert!(err.contains("question 1: domain"), "{err}");
        assert!(err.contains("question 2 option 1"), "{err}");
    }

    #[test]
    fn absent_optional_fields_are_left_alone() {
        let q = json!([{"question": "A", "options": [{"label": "x"}]}]);
        assert_eq!(normalize(&q).unwrap(), q);
    }

    #[test]
    fn ux_question_with_no_preview_anywhere_is_rejected() {
        let q = json!([{
            "question": "Where should the dot sit?",
            "domain": "ux",
            "options": [{"label": "Left"}, {"label": "Right", "preview": "   "}]
        }]);
        let err = normalize(&q).unwrap_err();
        assert!(
            err.contains("question 1: a ux question needs a preview on at least one option or on the question itself"),
            "{err}"
        );
        assert!(err.contains("never copy one image onto every option"), "{err}");
        assert!(err.contains("another domain"), "{err}");
    }

    #[test]
    fn a_ux_question_with_a_bad_question_preview_is_reported_once() {
        let q = json!([{"question": "Is this good?", "domain": "ux", "preview": "  ", "options": [{"label": "Good"}]}]);
        let err = normalize(&q).unwrap_err();
        assert!(err.contains("question 1: preview is empty, leave it out instead"), "{err}");
        assert!(!err.contains("needs a preview on at least one option"), "{err}");
    }

    #[test]
    fn a_ux_question_with_no_options_needs_no_picture_and_a_bad_one_is_still_one_report() {
        let free_text = json!([{"question": "Describe the look you want?", "domain": "ux"}, {"question": "And?", "domain": "ux", "options": []}]);
        assert_eq!(normalize(&free_text).unwrap(), free_text);
        for bad in [json!(3), json!("x".repeat(MAX_PREVIEW_BYTES + 1))] {
            let q = json!([{"question": "Good?", "domain": "ux", "preview": bad, "options": [{"label": "Good"}]}]);
            let err = normalize(&q).unwrap_err();
            assert!(err.contains("question 1: preview"), "{err}");
            assert!(!err.contains("needs a preview on at least one option"), "{err}");
        }
    }

    #[test]
    fn a_bad_option_preview_on_a_ux_question_is_reported_once_not_also_as_missing() {
        for bad in [json!(3), json!("x".repeat(MAX_PREVIEW_BYTES + 1))] {
            let q = json!([{"question": "Which?", "domain": "ux", "options": [{"label": "A", "preview": bad}]}]);
            let err = normalize(&q).unwrap_err();
            assert!(err.contains("question 1 option 1: preview"), "{err}");
            assert!(!err.contains("needs a preview on at least one option"), "{err}");
        }
    }

    #[test]
    fn ux_rule_applies_after_domain_normalization() {
        let q = json!([{"question": "Which?", "domain": " UX ", "options": [{"label": "A"}]}]);
        assert!(normalize(&q).unwrap_err().contains("needs a preview"));
    }

    /// The relaxed rule (pc-1787): one previewed option, or the question's own
    /// picture, is enough, and the options left without one are plain options.
    #[test]
    fn ux_question_needs_only_one_preview_somewhere() {
        let one_option = json!([{
            "question": "Which?", "domain": "ux",
            "options": [{"label": "A", "preview": "<img src='A.png'>"}, {"label": "B"}, {"label": "C", "preview": "  "}]
        }]);
        assert_eq!(normalize(&one_option).unwrap(), one_option);
        let on_question = json!([{
            "question": "Is this good?", "domain": "ux", "preview": "<img src='the-screen.png'>",
            "options": [{"label": "Good"}, {"label": "Change something"}]
        }]);
        assert_eq!(normalize(&on_question).unwrap(), on_question);
    }

    #[test]
    fn ux_question_with_previews_passes_through_unchanged() {
        let q = json!([{
            "question": "Which?",
            "domain": "ux",
            "options": [{"label": "A", "preview": "<img src='A.png'>"}, {"label": "B", "preview": "<img src='B.png'>"}]
        }]);
        assert_eq!(normalize(&q).unwrap(), q);
    }

    #[test]
    fn previews_are_optional_outside_ux_but_still_type_and_size_checked() {
        let ok = json!([{"question": "Which?", "domain": "arch", "options": [{"label": "A"}, {"label": "B", "preview": "<img src='B.png'>"}]}]);
        assert!(normalize(&ok).is_ok());
        let not_string = json!([{"question": "Which?", "options": [{"label": "A", "preview": 3}]}]);
        assert!(normalize(&not_string).unwrap_err().contains("preview must be a string"));
        let huge = json!([{"question": "Which?", "options": [{"label": "A", "preview": "x".repeat(MAX_PREVIEW_BYTES + 1)}]}]);
        assert!(normalize(&huge).unwrap_err().contains("byte cap"));
    }

    #[test]
    fn a_question_names_its_own_preview_page_and_the_name_reaches_the_card() {
        let tools = crate::mcp::tool_schemas_core::core_schemas();
        let ask = tools.iter().find(|t| t["name"] == crate::mcp::tool_schemas::TOOL_QUESTION).expect("the question tool");
        assert_eq!(ask["inputSchema"]["properties"]["questions"]["items"]["properties"]["preview_slug"]["type"], "string");

        let input = serde_json::json!([{ "question": "Which one?", "preview_slug": "header-variants" }]);
        assert_eq!(normalize(&input).expect("accepted")[0]["preview_slug"], "header-variants");
    }

    #[test]
    fn a_question_level_preview_is_optional_and_passes_through_on_any_domain() {
        let q = json!([
            {"question": "Is this good?", "domain": "ux", "preview": "<img src='the-header.png'>",
             "options": [{"label": "Good", "preview": "<img src='a.png'>"}, {"label": "Change", "preview": "<img src='b.png'>"}]},
            {"question": "Fine?", "preview": "<img src='x.png'>", "options": [{"label": "Yes"}]}
        ]);
        assert_eq!(normalize(&q).unwrap(), q);
    }

    #[test]
    fn a_bad_question_level_preview_is_rejected_without_the_ux_or_badge_hint() {
        for bad in [json!(3), json!("  "), json!("x".repeat(MAX_PREVIEW_BYTES + 1))] {
            let q = json!([{"question": "Which?", "preview": bad, "options": [{"label": "A"}]}]);
            let err = normalize(&q).unwrap_err();
            assert!(err.contains("question 1: preview"), "{err}");
            assert!(err.contains("Nothing was shown to the user"), "{err}");
            assert!(!err.contains("ux question compares"), "{err}");
            assert!(!err.contains("fixed enum tokens"), "{err}");
        }
    }

    /// The question-level and option-level checks share one helper; the wording
    /// the model reads back differs only in the label and in whether an empty
    /// string is a problem, so every message is pinned whole.
    #[test]
    fn question_and_option_preview_errors_keep_their_exact_wording() {
        let over = MAX_PREVIEW_BYTES + 1;
        let cap = format!("preview is {over} bytes, over the {MAX_PREVIEW_BYTES}-byte cap");
        let err_of = |q: serde_json::Value| normalize(&json!([q])).unwrap_err();

        let q = |preview: serde_json::Value| json!({"question": "Q", "preview": preview, "options": [{"label": "A"}]});
        assert!(err_of(q(json!(3))).starts_with("question 1: preview must be a string of HTML. "));
        assert!(err_of(q(json!("  "))).starts_with("question 1: preview is empty, leave it out instead. "));
        assert!(err_of(q(json!("x".repeat(over)))).starts_with(&format!("question 1: {cap}. ")));

        let o = |domain: &str, preview: serde_json::Value| {
            json!({"question": "Q", "domain": domain, "options": [{"label": "A", "preview": preview}]})
        };
        assert!(err_of(o("arch", json!(3))).starts_with("question 1 option 1: preview must be a string of HTML. "));
        assert!(err_of(o("arch", json!("x".repeat(over)))).starts_with(&format!("question 1 option 1: {cap}. ")));
        assert!(err_of(o("ux", json!(null))).starts_with("question 1: a ux question needs a preview on at least one option or on the question itself. "));
        assert!(normalize(&json!([o("arch", json!("  "))])).is_ok(), "an empty option preview on a non-ux question is plain");
        assert!(
            err_of(o("arch", json!(" ".repeat(over)))).starts_with(&format!("question 1 option 1: {cap}. ")),
            "a whitespace paste over the cap is refused even where a blank preview is tolerated"
        );
    }

    /// pc-2027: the paste-ready command rides the question itself.
    #[test]
    fn a_question_copy_passes_through_and_a_bad_one_is_refused_with_the_fix_named() {
        let ok = json!([{"question": "Did it work?", "copy": "git rebase --abort", "options": [{"label": "Yes"}]}]);
        assert_eq!(normalize(&ok).unwrap(), ok);
        assert!(normalize(&json!([{"question": "Q", "copy": "x".repeat(MAX_COPY_CHARS)}])).is_ok());
        for (bad, want) in [
            (json!("x".repeat(MAX_COPY_CHARS + 1)), "copy is 4001 chars, over 4000"),
            (json!("  \n"), "copy is empty"),
            (json!(7), "copy must be a string"),
        ] {
            let err = normalize(&json!([{"question": "Q", "copy": bad}])).unwrap_err();
            assert!(err.contains(&format!("question 1: {want}")), "{err}");
            assert!(err.contains("Nothing was shown to the user"), "{err}");
            assert!(!err.contains("fixed enum tokens"), "{err}");
        }
    }

    /// pc-2010: an option's sound passes through as written and a bad one never reaches the card.
    #[test]
    fn an_option_sound_passes_through_and_a_bad_one_is_refused_with_the_fix_named() {
        let dir = tempfile::tempdir().unwrap();
        let wav = dir.path().join("chime.wav");
        std::fs::write(&wav, b"RIFF").unwrap();
        let ok = json!([{"question": "Which cue?", "options": [{"label": "Chime", "sound": wav.to_str().unwrap()}, {"label": "None"}]}]);
        assert_eq!(normalize(&ok).unwrap(), ok);

        let gone = dir.path().join("gone.wav");
        let err = normalize(&json!([{"question": "Q", "options": [{"label": "A", "sound": gone.to_str().unwrap()}]}])).unwrap_err();
        assert!(err.contains("question 1 option 1: sound "), "{err}");
        assert!(err.contains("does not exist"), "{err}");
        assert!(err.contains("Nothing was shown to the user"), "{err}");
        assert!(err.contains("plain absolute path of a short wav, mp3 or ogg"), "{err}");
        assert!(!err.contains("fixed enum tokens"), "{err}");
    }

    #[test]
    fn a_yes_no_refuses_a_copy_block() {
        let args = json!({"kind": "yes_no", "questions": [{"question": "Run it?", "copy": "ls"}]});
        let err = yes_no(args).unwrap_err();
        assert!(err.contains("`copy` is not allowed on a yes_no question"), "{err}");
    }

    #[test]
    fn an_ordered_question_with_options_passes_through_unchanged() {
        let q = json!([{"question": "What is first?", "ordered": true,
            "options": [{"label": "A"}, {"label": "B"}, {"label": "C"}]}]);
        assert_eq!(normalize(&q).unwrap(), q);
        let off = json!([{"question": "Which?", "ordered": false, "multiSelect": true, "options": [{"label": "A"}]}]);
        assert_eq!(normalize(&off).unwrap(), off, "ordered:false is the plain question it always was");
    }

    #[test]
    fn an_ordered_question_needs_options_and_refuses_multi_select() {
        let few = json!([{"question": "Order?", "ordered": true, "options": [{"label": "A"}]}]);
        assert!(normalize(&few).unwrap_err().contains("question 1: an ordered question needs at least two options"));
        let none = json!([{"question": "Order?", "ordered": true}]);
        assert!(normalize(&none).unwrap_err().contains("at least two options"));
        let both = json!([{"question": "Order?", "ordered": true, "multiSelect": true,
            "options": [{"label": "A"}, {"label": "B"}]}]);
        assert!(normalize(&both).unwrap_err().contains("ordered and multiSelect cannot be combined"));
        let bad = json!([{"question": "Order?", "ordered": "yes", "options": [{"label": "A"}, {"label": "B"}]}]);
        assert!(normalize(&bad).unwrap_err().contains("ordered must be true or false"));
    }

    #[test]
    fn a_reply_is_optional_and_keeps_its_text_and_preview() {
        let asked = json!([{"question": "Push it?"}]);
        assert_eq!(normalize_reply(&Value::Null, &asked).unwrap(), None);
        let full = json!({"text": "**12 of 12 tests pass.** Two files changed.", "preview": "<img src='shot.png'>"});
        assert_eq!(normalize_reply(&full, &asked).unwrap(), Some(full.clone()));
        let plain = "**All 12 tests pass.**";
        assert_eq!(normalize_reply(&json!(plain), &asked).unwrap(), Some(json!({"text": plain})));
        assert_eq!(
            normalize_reply(&json!({"text": plain, "preview": null, "extra": 1}), &asked).unwrap(),
            Some(json!({"text": plain}))
        );
    }

    /// Joe, 2026-12-15: a reply of a sentence or two is merged above question 1
    /// by the card, so the tool takes it as it is. Refusing it (5e27b79cf) left
    /// the card nothing to merge.
    #[test]
    fn a_sentence_or_two_is_accepted_and_kept_as_written() {
        let asked = json!([{"question": "Which fix should go first?", "options": [{"label": "A"}, {"label": "B"}]}]);
        for short in ["Started the fix; it rebuilds after testing.", "**Done.** Two files changed."] {
            assert_eq!(normalize_reply(&json!(short), &asked).unwrap(), Some(json!({"text": short})), "{short}");
            assert_eq!(normalize_reply(&json!({"text": short}), &asked).unwrap(), Some(json!({"text": short})), "{short}");
        }
    }

    /// Joe, 2026-12-10: a reply with no finding is not worth a slide. It holds for
    /// a reply that is one (a picture, or past the short budget).
    #[test]
    fn a_reply_with_no_finding_or_off_shape_is_refused_with_the_fix_named() {
        let asked = json!([{"question": "Which fix should go first?", "options": [{"label": "A"}, {"label": "B"}]}]);
        let refused = |reply: Value| normalize_reply(&reply, &asked).unwrap_err();

        let status = refused(json!({"text": "Started the fix; it rebuilds after testing.", "preview": "<div>shot</div>"}));
        assert!(status.contains("does not start with a bold headline"), "{status}");
        assert!(status.contains("states no finding"), "{status}");
        assert!(status.contains("the card draws it above question 1"), "{status}");
        assert!(status.contains("Nothing was shown to the user"), "{status}");

        let long_status = "**Added the section above Tests.** Check that it says what you would say. It reads well in your voice.\n\nThe header is smaller now.\n\nThe footer is untouched.\n\nThe sidebar is untouched.";
        assert!(refused(json!({"text": long_status})).contains("states no finding"));

        let many = refused(json!({"text": "**7 files changed.**\n\n- a\n- b\n- c\n- d"}));
        assert!(many.contains("has 4 points, the most is 3"), "{many}");
        assert!(many.contains("a bold headline stating the finding"), "{many}");

        assert!(normalize_reply(&json!({"text": "**A fixed the 2 failing tests.**\n\n- one\n- two\n- three"}), &asked).is_ok());
    }

    #[test]
    fn a_bad_reply_is_rejected_and_nothing_is_shown() {
        let asked = json!([{"question": "Push it?"}]);
        for bad in [json!(3), json!("  "), json!({}), json!({"text": 4}), json!("x".repeat(MAX_REPLY_BYTES + 1))] {
            let err = normalize_reply(&bad, &asked).unwrap_err();
            assert!(err.starts_with("reply: "), "{err}");
            assert!(err.contains("Nothing was shown to the user"), "{err}");
        }
        for bad in [json!(3), json!("  "), json!("x".repeat(MAX_PREVIEW_BYTES + 1))] {
            let err = normalize_reply(&json!({"text": "**All 12 tests pass.**", "preview": bad}), &asked).unwrap_err();
            assert!(err.starts_with("reply: preview"), "{err}");
        }
    }

    /// Words in a frame never reach the card, on any of the three slots, and the
    /// error says where the words go.
    #[test]
    fn a_text_only_preview_is_refused_on_a_question_an_option_and_the_reply() {
        let text = "<p>The latest release is out.</p>";
        for domain in ["ux", "tooling"] {
            let q = json!([{"question": "Good to send?", "domain": domain, "preview": text, "options": [{"label": "Good"}]}]);
            let err = normalize(&q).unwrap_err();
            assert!(err.starts_with("question 1: preview is only text."), "{err}");
            assert!(err.contains("put those words in `question`"), "{err}");
            assert!(err.contains("leaves `domain` out"), "{err}");

            let o = json!([{"question": "Which?", "domain": domain, "options": [{"label": "A", "preview": text}]}]);
            let err = normalize(&o).unwrap_err();
            assert!(err.starts_with("question 1 option 1: preview is only text."), "{err}");
            assert!(err.contains("this option's `description`"), "{err}");
            assert!(!err.contains("needs a preview"), "{err}");
            assert!(!err.contains("give at least one option a `preview`"), "{err}");
        }
        let err = normalize_reply(&json!({"text": "**All 12 tests pass.**", "preview": text}), &json!([])).unwrap_err();
        assert!(err.starts_with("reply: preview is only text."), "{err}");
        assert!(err.contains("`reply.text`"), "{err}");
    }

    #[test]
    fn a_wording_question_is_askable_with_no_preview_and_no_domain() {
        let q = json!([{"question": "Which label?", "options": [{"label": "Save"}, {"label": "Keep"}]}]);
        assert_eq!(normalize(&q).unwrap(), q);
        let missing = json!([{"question": "Which label?", "domain": "ux", "options": [{"label": "Save"}]}]);
        assert!(normalize(&missing).unwrap_err().contains("about wording leaves `domain` out"));
    }

    /// Joe, 2026-12-15: a card ended in a literal `<img src="file:///...">` because the
    /// asker wrote the tag into the question text, which the card escapes.
    #[test]
    fn an_html_tag_in_question_option_or_reply_text_is_refused_with_the_preview_field_named() {
        let tag = r#"<img src="file:///C:/Users/x/.for_bepy/screenshots/1/shot.png">"#;
        let in_question = json!([{"question": format!("**Built.**\n\n{tag}\n\nGood to merge?"), "options": [{"label": "Good"}]}]);
        let err = normalize(&in_question).unwrap_err();
        assert!(err.contains("question 1: `question` contains the raw HTML tag <img src="), "{err}");
        assert!(err.contains("`preview` field"), "{err}");
        assert!(err.contains("Nothing was shown to the user"), "{err}");
        assert!(!err.contains("fixed enum tokens"), "{err}");

        let in_option = json!([{"question": "Which?", "options": [{"label": "A", "description": format!("see {tag}")}]}]);
        assert!(normalize(&in_option).unwrap_err().contains("question 1 option 1: `description` contains the raw HTML tag"));
        let in_header = json!([{"question": "Which?", "header": "<b>Pick</b>"}]);
        assert!(normalize(&in_header).unwrap_err().contains("question 1: `header` contains the raw HTML tag <b>"));

        let reply = normalize_reply(&json!({"text": format!("**12 of 12 tests pass.**\n\n{tag}")}), &json!([{"question": "Push?"}])).unwrap_err();
        assert!(reply.contains("reply: `text` contains the raw HTML tag"), "{reply}");
    }

    #[test]
    fn code_and_generics_in_text_are_not_html_and_a_preview_may_hold_an_img() {
        // A picture the preview names must exist: the push is refused otherwise (pc-2017).
        let dir = tempfile::tempdir().unwrap();
        let shot = dir.path().join("shot.png");
        std::fs::write(&shot, [0x89, b'P', b'N', b'G']).unwrap();
        let shot = shot.display().to_string().replace('\\', "/");
        let fine = json!([{
            "question": "Does `<img src=\"a.png\">` render in a `Vec<String>` field, or <T> in prose?\n\n```html\n<div>x</div>\n```\n\nShip it?",
            "preview": format!("<img src=\"file:///{shot}\">"),
            "options": [{"label": "Yes", "description": "Use a < b and c > d"}]
        }]);
        assert_eq!(normalize(&fine).unwrap(), fine);
    }

    fn yes_no(args: Value) -> Result<Option<Value>, String> {
        let questions = normalize(&args["questions"]).expect("the questions themselves are fine");
        normalize_kind(&args, &questions)
    }

    #[test]
    fn no_kind_leaves_an_ordinary_question_alone_and_the_schema_names_the_kind() {
        let args = json!({"questions": [{"question": "Which?", "options": [{"label": "A"}]}]});
        assert_eq!(yes_no(args).unwrap(), None);
        assert_eq!(yes_no(json!({"kind": null, "questions": [{"question": "Which?"}]})).unwrap(), None);
        let tools = crate::mcp::tool_schemas_core::core_schemas();
        let ask = tools.iter().find(|t| t["name"] == crate::mcp::tool_schemas::TOOL_QUESTION).expect("the question tool");
        assert_eq!(ask["inputSchema"]["properties"]["kind"]["enum"], json!(["yes_no"]));
        assert!(ask["description"].as_str().unwrap().contains("'kind': 'yes_no'"));
    }

    #[test]
    fn a_yes_no_is_one_question_with_yes_and_no_filled_in() {
        for kind in ["yes_no", "Yes-No", " YES NO "] {
            let args = json!({"kind": kind, "questions": [{"question": "Push it now?", "header": "Push"}]});
            let out = yes_no(args).unwrap().expect("a tiny question");
            assert_eq!(out.as_array().unwrap().len(), 1);
            assert_eq!(out[0]["question"], "Push it now?");
            assert_eq!(out[0]["header"], "Push", "its other plain fields stay");
            assert_eq!(out[0]["options"], json!([{"label": "Yes"}, {"label": "No"}]));
        }
        // ordered:false and an empty options list are the plain question they always were.
        let args = json!({"kind": "yes_no", "questions": [{"question": "Ok?", "ordered": false, "multiSelect": false, "options": []}]});
        let out = yes_no(args).unwrap().unwrap();
        assert_eq!(out[0]["options"], json!([{"label": "Yes"}, {"label": "No"}]));
        assert!(out[0].get("ordered").is_none() && out[0].get("multiSelect").is_none());
    }

    #[test]
    fn a_yes_no_that_is_more_than_one_plain_question_is_refused_with_the_fix_named() {
        let refused = |args: Value| yes_no(args).unwrap_err();
        let q = || json!([{"question": "Push it now?"}]);

        let err = refused(json!({"kind": "maybe", "questions": q()}));
        assert!(err.contains("not one of yes_no"), "{err}");
        assert!(err.contains("Nothing was shown to the user"), "{err}");

        let err = refused(json!({"kind": "yes_no", "questions": [{"question": "A?"}, {"question": "B?"}]}));
        assert!(err.contains("exactly one question, this call has 2"), "{err}");

        for (field, value) in [
            ("options", json!([{"label": "Maybe"}])),
            ("preview", json!("<img src='a.png'>")),
            ("preview_slug", json!("page")),
            ("ordered", json!(true)),
            ("multiSelect", json!(true)),
        ] {
            let mut question = json!({"question": "Push it now?"});
            question[field] = value;
            if field == "ordered" {
                // `normalize` refuses an ordered question with fewer than two options before the kind is read.
                question["options"] = json!([{"label": "A"}, {"label": "B"}]);
            }
            let err = refused(json!({"kind": "yes_no", "questions": [question]}));
            assert!(err.contains(&format!("`{field}` is not allowed on a yes_no question")), "{field}: {err}");
            assert!(err.contains("leave `kind` out and ask an ordinary question"), "{err}");
        }

        let err = refused(json!({"kind": "yes_no", "questions": q(), "reply": {"text": "**12 tests pass.**"}}));
        assert!(err.contains("`reply` is not allowed"), "{err}");
        let err = refused(json!({"kind": "yes_no", "questions": q(), "final_stamp": true}));
        assert!(err.contains("`final_stamp` is not allowed"), "{err}");
        let err = refused(json!({"kind": "yes_no", "questions": [{"question": "  "}]}));
        assert!(err.contains("`question` needs the words to ask"), "{err}");
    }

    /// Joe, 2026-12-27: the R4 sub's stamp parked its phone screenshot on "Change something".
    #[test]
    fn a_final_stamp_refuses_a_preview_on_an_option_and_names_where_it_goes() {
        let q = json!([{
            "question": "Is this good?", "domain": "ux", "preview": "<img src='desktop.png'>",
            "options": [{"label": "Good"}, {"label": "Change something", "preview": "<img src='phone.png'>"}]
        }]);
        let err = final_stamp_problems(&json!({"final_stamp": true}), &q).unwrap_err();
        assert!(err.starts_with("question 1 option 2 carries a preview"), "{err}");
        assert!(err.contains("question's own `preview`"), "{err}");
        assert!(err.contains("Nothing was shown to the user"), "{err}");

        assert!(final_stamp_problems(&json!({}), &q).is_ok(), "an ordinary card may still preview an option");
        let blank = json!([{"question": "Good?", "preview": "<img src='a.png'>", "options": [{"label": "Good", "preview": "  "}]}]);
        assert!(final_stamp_problems(&json!({"final_stamp": true}), &blank).is_ok(), "a blank preview draws nothing");
        let on_question = json!([{"question": "Good?", "preview": "<img src='a.png'><img src='b.png'>", "options": [{"label": "Good"}]}]);
        assert!(final_stamp_problems(&json!({"final_stamp": true}), &on_question).is_ok());
    }

    #[test]
    fn the_tool_description_says_several_pictures_share_the_question_preview() {
        let tools = crate::mcp::tool_schemas_core::core_schemas();
        let ask = tools.iter().find(|t| t["name"] == crate::mcp::tool_schemas::TOOL_QUESTION).expect("the question tool");
        let d = ask["description"].as_str().unwrap();
        assert!(d.contains("never one parked on an option"), "{d}");
        assert!(d.contains("an option preview on a final stamp is refused"), "{d}");
    }

    #[test]
    fn differs_from_is_a_list_of_ids_one_id_or_absent_and_anything_else_is_refused() {
        assert_eq!(normalize_differs_from(&json!({})), Ok(vec![]));
        assert_eq!(normalize_differs_from(&json!({"differs_from": null})), Ok(vec![]));
        assert_eq!(normalize_differs_from(&json!({"differs_from": ["D12", " card-7 "]})), Ok(vec!["D12".into(), "card-7".into()]));
        assert_eq!(normalize_differs_from(&json!({"differs_from": "D12"})), Ok(vec!["D12".into()]));
        for bad in [json!(true), json!({"id": "D1"}), json!([1]), json!([""]), json!(["D1", "  "])] {
            let err = normalize_differs_from(&json!({ "differs_from": bad })).unwrap_err();
            assert!(err.contains("`differs_from` is a list"), "{bad}: {err}");
        }
    }

    #[test]
    fn a_reword_names_its_card_and_a_reply_without_one_is_refused() {
        assert_eq!(normalize_clarify(&json!({})), Ok(None));
        assert_eq!(normalize_clarify(&json!({"replaces": null, "clarify_reply": null})), Ok(None));
        assert_eq!(normalize_clarify(&json!({"replaces": " toolu_1 "})), Ok(Some(("toolu_1".into(), None))));
        assert_eq!(
            normalize_clarify(&json!({"replaces": "toolu_1", "clarify_reply": " A lane is a branch. "})),
            Ok(Some(("toolu_1".into(), Some("A lane is a branch.".into()))))
        );
        for bad in [json!({"clarify_reply": "orphan"}), json!({"replaces": ""}), json!({"replaces": 5}), json!({"replaces": "a", "clarify_reply": ["x"]})] {
            let err = normalize_clarify(&bad).unwrap_err();
            assert!(err.contains("Nothing was shown to the user"), "{bad}: {err}");
        }
        let long = "x".repeat(crate::daemon::methods::clarify_question::MAX_REPLY_BYTES + 1);
        assert!(normalize_clarify(&json!({"replaces": "a", "clarify_reply": long})).unwrap_err().contains("shorten it"));
    }

    #[test]
    fn non_array_and_empty_questions_are_rejected() {
        assert!(normalize(&json!("nope")).is_err());
        assert!(normalize(&json!([])).is_err());
    }
}
