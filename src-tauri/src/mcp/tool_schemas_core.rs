//! Split out of `tool_schemas.rs` (todo 801): the permission-relay,
//! question-card, and close-confirm tool schemas. Content is byte-identical
//! to before.

use serde_json::{json, Value};

pub const TOOL_APPROVAL: &str = "approval_prompt";
pub const TOOL_QUESTION: &str = "ask_user_question";
pub const TOOL_WITHDRAW_QUESTION: &str = "withdraw_question";
pub const TOOL_REQUEST_SECRET: &str = "request_secret";
pub const TOOL_CAPTURE_SECRET: &str = "capture_secret_from_page";

/// Shared by the schema below and `server::question_args`'s validator so the
/// two cannot drift (todo 818). Frontend twin: `DOMAIN_META`/`BADGE_META` in
/// `src/views/sessions/permission-modal/types.ts`.
pub const QUESTION_DOMAINS: [&str; 8] =
    ["ux", "arch", "sec", "data", "tooling", "infra", "billing", "current"];
pub const OPTION_BADGES: [&str; 4] = ["recommended", "long_term", "short_term", "current"];
/// The call-level `kind` values. `yes_no` is the tiny question that lives only in
/// the Feed (`server::question_args::normalize_kind` holds its shape rules).
pub const QUESTION_KINDS: [&str; 1] = ["yes_no"];
pub const TOOL_CLOSE: &str = "close_session";

/// One entry of `ask_user_question`'s `questions`. Its own function because folded into the
/// tool's `json!` it passes the macro's recursion limit.
fn question_item_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "question": {"type": "string"},
            "header": {"type": "string"},
            "domain": {"type": "string", "enum": QUESTION_DOMAINS},
            "preview": {"type": "string"},
            "preview_slug": {"type": "string"},
            "copy": {"type": "string", "description": "Paste-ready text (a command, a snippet), at most 4000 characters, drawn on the card as a code block with a copy button."},
            "multiSelect": {"type": "boolean"},
            "ordered": {"type": "boolean"},
            "options": {"type": "array", "items": option_item_schema()}
        },
        "required": ["question"]
    })
}

fn option_item_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "label": {"type": "string"},
            "description": {"type": "string"},
            "preview": {"type": "string"},
            "sound": {"type": "string", "description": "Plain absolute path of a short wav, mp3 or ogg file (at most 10 MB). The card draws a play chip in this option's row; nothing plays until Joe presses it."},
            "badges": {"type": "array", "items": {"type": "string", "enum": OPTION_BADGES}}
        }
    })
}

pub fn core_schemas() -> Vec<Value> {
    vec![
        json!({
            "name": TOOL_APPROVAL,
            "description": "Permission relay. Returns {behavior:'allow'|'deny'}.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tool_name": {"type": "string"},
                    "input": {"type": "object"}
                },
                "required": ["tool_name", "input"]
            }
        }),
        json!({
            "name": TOOL_QUESTION,
            "description": "Present one or more questions to the user as a floating card. There is NO cap on how many questions you may send - unlike the built-in AskUserQuestion tool, which stops at 4, this one accepts any number. Prefer it whenever you have more than 4, and always ask everything you need in ONE call instead of drip-feeding the user across several rounds. Keep 'question' scannable: short paragraphs (blank line between) rather than one dense run-on paragraph, bold the 1-2 facts that matter, bullet enumerable items, and end with the literal, standalone ask as its own final sentence. Options need short labels; put nuance in each option's description. A question with no `options` shows only a typed-answer box, except that one whose text ends in a question mark is shown with Yes and No: for a plain yes/no pass 'kind': 'yes_no' (below) or write the two options yourself, and give a question that really wants words no question mark. 'domain' tags what kind of decision this is, so the user can weigh it accordingly. 'badges' mark an option as the recommended and/or long-term/short-term best pick - they are fixed tokens (recommended, long_term, short_term), never free text, and an out-of-enum value is rejected outright rather than dropped. 'preview' shows what an option would LOOK like: an HTML fragment (no <html>/<head>, no scripts - they never run) rendered on the card in a sandboxed frame that already has the app's own stylesheets loaded, so use the app's real classes and CSS variables (var(--color-surface), var(--color-text), ...) instead of hand-drawn imitations. A local raster image (png, jpg, gif, webp, bmp) can be shown with <img src=\"file:///C:/path/x.png\">: the desktop app inlines it from any local path, but the phone and a paired machine only read files under a project folder or this chat's own folder (never svg), and anything unreadable shows 'Picture unavailable', so save screenshots inside the project. A `file:///` picture that is missing, unreadable or not raster refuses the call and names the path. A sub in a worktree saves it under its OWN worktree (its working folder), never the main checkout's git-ignored .for_bepy, which that worktree does not contain. To show the REAL thing, take a screenshot of it (save it inside the project, e.g. under .for_bepy/screenshots/) or render it through the app's real components, and put that in the preview: a hand-drawn HTML imitation of a screen looks nothing like it and is the wrong picture. A picture goes ONLY in a 'preview' field: an HTML tag such as <img> written into 'question', an option's 'label' or 'description', 'header' or 'reply.text' is shown as literal text, so the call is rejected with the fix named. A QUESTION can carry one 'preview' of its own (a property of the question, next to 'options'), shown at the top of the card above the question text with a fullscreen button: use it when one picture is what the whole question is about, e.g. 'Is this good, or do you want to change something?' with options that look alike. It is optional, one per question: two or more pictures of what the question is about (a desktop and a phone shot) go together in that one preview as several <img> tags, never one parked on an option. A question can also name one preview PAGE with 'preview_slug', the slug you pushed it under (show_preview or /preview): the card draws that page above the question and a tap opens it, so when different questions are about different pages give each its own. Without it the card shows the page the app links to the whole card, if any. A preview is only ever something to LOOK at (a screenshot, a drawn component, a mockup): one that is just words, even inside a styled box, an app card or a table, is rejected on a question, an option and the reply. Write words in 'question', an option's 'description' or 'reply.text', which all render markdown (lists, tables, bold, code blocks). A domain 'ux' question needs a preview on at least one option or on the question itself, or the call is rejected; a question that is only about wording is not 'ux', so leave its 'domain' out. Give an option a preview ONLY when it differs from the other options and from the question's picture: never copy one image onto every option, put a shared image on the question once; options without a preview show as plain options. A question about behaviour rather than looks belongs to another domain. A sub (a hidden chat run for a main chat) can end a job that needs Joe's judgement with 'final_stamp': true, a flag on the whole call that is refused for any other chat. Its pictures of the result go in the question's own 'preview', never on an option ('Change something' has no look of its own), so an option preview on a final stamp is refused. The app then prints git and transcript facts (commits, files changed, uncommitted, last test result, reviewer result) under the card itself, so never write them. 'reviewer_tool_use_id', used only with final_stamp, is normally left out: the app finds the fresh reviewer subagent you ran after your last edit by itself, so the reviewer chip can show its result, and an id you pass is checked. When one ordering is what you want (\"what is first, second, third\"), ask ONE question with 'ordered': true instead of several: Joe taps the options in the order he wants and leaves out any that do not belong. Its answer is a list of \"1. label\", \"2. label\" in that order, then one \"Unmarked: a, b\" entry naming the options he left out. 'ordered' needs at least two options and is not combined with 'multiSelect'. 'reply' is the general reply you would otherwise send to his Feed in the same turn as this card, merged into the card, so then do not also send it as a message. It comes in two sizes. A sentence or two (at most 3 lines and 240 characters, no picture, no table, code block or heading) needs no shape: the card draws it above question 1 with no slide of its own. Anything bigger is a FINDING: a number, a cause or a result that the questions themselves do not say. It is shown as the card's own first slide, so write it as a slide in this shape: a first line that is a bold headline stating the finding (**like this**), then at most 3 points (a short list, or one table or code block), then 'preview' for a picture if there is one. 'text' is markdown. The tool refuses a slide-sized reply that is not a finding in that shape and names the fix: a status (started, saved, added, done), words that only repeat what the questions ask, a first line that is not a bold headline, or more than 3 points. With no such reply, leave 'reply' out. Never progress or status. Never put in the reply what a question can say itself (what it asks him to judge, what its pictures show, where else to see them): write that in the question. 'preview' is optional HTML shown with it, under the same rules as a question's preview. It is kept in his Feed already dismissed, and comes back unread if the card is skipped or dies unanswered. For a small question that only needs yes or no (\"push it?\", \"keep going?\"), pass 'kind': 'yes_no' with exactly ONE question and nothing else on it (no options, preview, reply, ordered, multiSelect or final_stamp: Yes and No are added for you): it is NOT shown as a floating card, it waits in his Feed as a tiny card he answers with one tap or a typed reply, and it does not notify him. Use it only when a wrong guess costs little; a decision with real options is an ordinary question. The app refuses a question that repeats one already open in the same main chat's window or answered by Joe in the last 14 days, and answers `acknowledged: false` with the earlier id (`D12` or a card id) and his answer as data: use that answer instead of asking again. Only when your question really differs from the one named, call again with 'differs_from': the earlier id(s) from the refusal, and make the question say what differs. The user can open a chat column on a card and ask you about it: you then get a message that begins \"About your open question card <id>:\". Answer by asking again, in this one call: the question reworded so it needs no explanation, 'replaces' set to that id (the card is taken down and the new one takes its place, with the thread kept), and 'clarify_reply' holding your explanation to the user in plain words (markdown, shown in the column). Then end your turn. A question can carry 'copy': paste-ready text (a command or snippet, at most 4000 characters) that Joe must run or paste to answer. The card draws it as a code block with its own copy button, so put it there and never word a question \"the command from the message above\": a card can hide the message. The substance Joe needs to answer belongs in the question's own markdown, never behind a click-to-open details link. A card posted in the same turn after a do_this message that carried 'copy' gets that text on its first question by itself when you leave 'copy' out. An option can carry 'sound': the plain absolute path of a short wav, mp3 or ogg file (at most 10 MB, at most 8 per question) when the choice is something to HEAR (a notification cue, a voice). The card draws a play chip in that option's row; Joe presses it to listen, nothing plays by itself, and pressing a chip never picks the option. A missing or non-audio file refuses the call and names the path. Returns answers keyed by question text.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "reply": {
                        "type": "object",
                        "properties": {
                            "text": {"type": "string"},
                            "preview": {"type": "string"}
                        },
                        "required": ["text"]
                    },
                    "final_stamp": {"type": "boolean"},
                    "reviewer_tool_use_id": {"type": "string"},
                    "kind": {"type": "string", "enum": QUESTION_KINDS},
                    "differs_from": {"type": "array", "items": {"type": "string"}},
                    "topic": {"type": "string", "description": "Short id of the one decision this question settles, for example footer-height: lowercase letters, digits and . _ : -, at most 64. A sibling sub asking the same topic while your card is open is refused and woken when you are answered."},
                    "replaces": {"type": "string"},
                    "clarify_reply": {"type": "string"},
                    "title": {"type": "string", "maxLength": 60, "description": "A few plain words naming what the whole card is about (\"Mic button placement\"), at most 60 characters. The card's header shows it beside your project's icon instead of your chat's name, so give one on every card."},
                    "questions": {
                        "type": "array",
                        "items": question_item_schema()
                    }
                },
                "required": ["questions"]
            }
        }),
        json!({
            "name": TOOL_WITHDRAW_QUESTION,
            "description": "Take down one of YOUR OWN open question cards because the user's reply in the chat already answered it or made it out of date, so it stops counting as waiting on them. 'id' is the card's id (the tool_use id of the ask_user_question call, also printed in that call's result). Use it when a typed reply settles the question; when the reply only half answers it, call ask_user_question again with 'replaces' set to that id and ask only what is still open. Only your own open question card can be withdrawn.",
            "inputSchema": {
                "type": "object",
                "properties": {"id": {"type": "string"}},
                "required": ["id"]
            }
        }),
        json!({
            "name": TOOL_REQUEST_SECRET,
            "description": "Ask Joe to type a secret (an API key, password, or token) directly into a masked card instead of pasting it into this chat. The value NEVER comes back to you - the tool result only ever reports 'saved N characters' (or an error/cancellation), so you learn the length, never the contents. 'label' names what the secret is for (e.g. 'Kinetic Panel API key'), 'file' is the path of a key=value file to write it into (relative paths resolve against this chat's folder; the target must be gitignored), and 'key' is that line's key. Use this whenever a task needs a credential from Joe instead of asking him to paste it in chat text, where it would sit in the transcript in plaintext.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "label": {"type": "string"},
                    "file": {"type": "string"},
                    "key": {"type": "string"},
                    "temporary": {
                        "type": "boolean",
                        "description": "Set true for a credential you only need while this chat is open: the line is deleted from the file (or the whole file, if this call created it) when the chat closes, and the card tells Joe so. Leave it out for a secret that must outlive the chat."
                    }
                },
                "required": ["label", "file", "key"]
            }
        }),
        json!({
            "name": TOOL_CAPTURE_SECRET,
            "description": "Copy a credential that is SHOWN ON A WEB PAGE in the browser you are driving (a client secret or API key a console prints once) straight into a gitignored key=value file, without the value ever reaching you. Joe approves each save on a card that names the label, the file and the element; the value goes from the page to the file inside the daemon and the tool result only reports 'saved N characters'. 'target' is the element's snapshot ref or a unique selector, and it must point at the ONE element that holds the secret (a whole-page selector is refused). 'label' names the secret for Joe, 'file' and 'key' follow request_secret's rules (relative paths resolve against this chat's folder, the target must be gitignored). Use this instead of browser_evaluate with a file name, and instead of asking Joe to copy the value by hand; request_secret is still the tool for a secret that is not on a page.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "label": {"type": "string"},
                    "file": {"type": "string"},
                    "key": {"type": "string"},
                    "target": {"type": "string", "description": "A snapshot ref (from browser_snapshot) or a unique CSS selector for the element showing the secret."},
                    "temporary": {
                        "type": "boolean",
                        "description": "Set true for a credential you only need while this chat is open: the line is deleted when the chat closes. Leave it out for a secret that must outlive the chat."
                    }
                },
                "required": ["label", "file", "key", "target"]
            }
        }),
        json!({
            "name": TOOL_CLOSE,
            "description": "End this chat. Call it once, when the task is fully done and nothing is pending for Joe (after the save step), or when Joe tells you to close. The session ends when the turn completes, so end the turn right after the call. A sub cannot call it: a sub ends with finish_subchat. A main chat with running subs is held: Joe is asked on a card, and the call answers that the chat is not closed yet. With `session_id` it ends THAT chat instead, right away: only one you started on another of Joe's machines with spawn_chat's `machine` (this chat keeps going). It is refused for any other chat, and a main chat is never deleted there: it is put away or held for Joe, and the call says so. An offline machine is answered \"<label> is offline\".",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "session_id": {"type": "string", "description": "Optional: the session_id spawn_chat returned for a chat you started on another machine. Omit to end this chat."}
                }
            }
        }),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ask_description_makes_the_reply_slide_the_turns_own_general_reply() {
        let all = core_schemas();
        let ask = all.iter().find(|t| t["name"] == TOOL_QUESTION).unwrap();
        let text = ask["description"].as_str().unwrap();
        assert!(text.contains("the general reply you would otherwise send to his Feed in the same turn"));
        assert!(text.contains("With no such reply, leave 'reply' out"));
        assert!(text.contains("Never progress or status"));
        assert!(text.contains("what a question can say itself"));
    }

    #[test]
    fn ask_description_lets_a_sentence_or_two_through_to_sit_above_question_1() {
        let all = core_schemas();
        let ask = all.iter().find(|t| t["name"] == TOOL_QUESTION).unwrap();
        let text = ask["description"].as_str().unwrap();
        assert!(text.contains("A sentence or two (at most 3 lines and 240 characters, no picture, no table, code block or heading) needs no shape"));
        assert!(text.contains("the card draws it above question 1 with no slide of its own"));
        assert!(!text.contains("put them at the top of the first question's text instead"));
    }

    #[test]
    fn ask_description_names_the_reply_shape() {
        let all = core_schemas();
        let ask = all.iter().find(|t| t["name"] == TOOL_QUESTION).unwrap();
        let text = ask["description"].as_str().unwrap();
        assert!(text.contains("Anything bigger is a FINDING: a number, a cause or a result that the questions themselves do not say"));
        assert!(text.contains("a bold headline stating the finding"));
        assert!(text.contains("at most 3 points"));
        assert!(text.contains("'preview' for a picture if there is one"));
        assert!(text.contains("refuses a slide-sized reply that is not a finding in that shape"));
    }

    #[test]
    fn ask_description_and_schema_carry_the_copy_field() {
        let all = core_schemas();
        let ask = all.iter().find(|t| t["name"] == TOOL_QUESTION).unwrap();
        let text = ask["description"].as_str().unwrap();
        assert!(text.contains("A question can carry 'copy'"));
        assert!(text.contains("never word a question \"the command from the message above\""));
        assert_eq!(ask["inputSchema"]["properties"]["questions"]["items"]["properties"]["copy"]["type"], "string");
    }

    #[test]
    fn ask_description_and_schema_carry_the_option_sound_field() {
        let all = core_schemas();
        let ask = all.iter().find(|t| t["name"] == TOOL_QUESTION).unwrap();
        let text = ask["description"].as_str().unwrap();
        assert!(text.contains("An option can carry 'sound'"));
        assert!(text.contains("pressing a chip never picks the option"));
        let option = &ask["inputSchema"]["properties"]["questions"]["items"]["properties"]["options"]["items"];
        assert_eq!(option["properties"]["sound"]["type"], "string");
    }

    #[test]
    fn ask_description_says_words_are_never_a_preview() {
        let all = core_schemas();
        let ask = all.iter().find(|t| t["name"] == TOOL_QUESTION).unwrap();
        let text = ask["description"].as_str().unwrap();
        assert!(text.contains("one that is just words"));
        assert!(text.contains("only about wording is not 'ux', so leave its 'domain' out"));
    }
}
