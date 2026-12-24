use super::*;

/// Records on the sub's brief that a follow-up needs it to edit files. The
/// writer slot (`writers`) reads `SubchatBrief.writes`; this is the only place a
/// follow-up flips it. The caller then asks the slot for it (`writers::request_slot`).
///
/// Returns whether this call turned writes on for a sub that had them off. The flip is
/// marked on the brief (`writes_on_since_finish`) until the sub finishes: the sub still
/// believes the read-only line of its brief and its refused Write, so every delivery
/// while the mark stands carries [`WRITES_ON_NOTE`] ([`writes_note_due`]), which also
/// covers a send that failed after the flip and is retried, and `finish_subchat` reads
/// the mark.
pub(crate) fn record_writes(sub_id: &str) -> bool {
    let Some(mut brief) = brief_of(sub_id) else { return false };
    if brief.writes {
        return false;
    }
    brief.writes = true;
    brief.writes_on_since_finish = true;
    crate::sessions::chat_config::set_subchat(sub_id, Some(brief));
    true
}

/// Whether the sub's writes were turned on since it last finished, so the next text
/// delivered to it must say so.
pub(crate) fn writes_note_due(sub_id: &str) -> bool {
    brief_of(sub_id).is_some_and(|b| b.writes_on_since_finish)
}

/// What a sub is told when its writes were off and a follow-up turned them on. It rides
/// with whatever else is delivered, even when that is only Joe's own message: the
/// daemon cannot rely on the main chat's text to say it.
pub(crate) const WRITES_ON_NOTE: &str = "Daemon: your writes are now ON (Edit and Write allowed); your earlier read-only line no longer applies. If your last finish said the job needed writes, do the job now, or name the exact error.";

/// `text` with [`WRITES_ON_NOTE`] after it.
pub(crate) fn with_writes_note(text: &str) -> String {
    format!("{text}

{WRITES_ON_NOTE}")
}

/// Records on the sub's brief the question of Joe's its next finish answers,
/// which `finish::commit_finish_at` moves onto the finish card.
pub(crate) fn record_question(sub_id: &str, question: &str) {
    if let Some(mut brief) = brief_of(sub_id) {
        brief.question = Some(question.to_string());
        crate::sessions::chat_config::set_subchat(sub_id, Some(brief));
    }
}


pub(crate) enum Delivery {
    Passed,
    Held,
    /// The sub has not started: the text waits for its first turn.
    NotStarted,
    /// The sub has not started and nothing will start it (its lost hold is too old to
    /// rebuild on a send, or cannot be rebuilt): the text waits for a nudge or a drop.
    Stranded,
}

pub(crate) async fn deliver<F, Fut>(
    state: &Arc<DaemonState>,
    sub: &Instance,
    text: &str,
    resume: &F,
    has_transcript: &(dyn Fn(&str) -> bool + Sync),
) -> Result<Delivery, String>
where
    F: Fn(String, String) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = Result<(), ContinueError>> + Send + 'static,
{
    let id = sub.session_id.clone();
    // A sub that never started (held, or its hold was lost) has no conversation, so
    // `--resume` would fail ("No conversation found") and lose the text. It waits on
    // disk and in the held queue, which reaches the sub at the first step of its
    // first turn. A recent lost hold is rebuilt for this one sub so that turn can
    // come; an old one is the main chat's call (it may have re-run the job by hand,
    // and the watchdog already told it), and one that cannot be rebuilt is reported.
    // Either way the text still waits for whatever starts the sub.
    if super::super::lost_hold::never_started(state, sub, has_transcript) {
        let mut stranded = false;
        if !super::super::held::is_held(&id) {
            if !super::super::lost_hold::recent_enough(sub, chrono::Utc::now()) {
                stranded = true;
            } else if !super::super::lost_hold::rebuild_lost_hold(state, &id, has_transcript) {
                super::super::lost_hold::report_not_rebuilt(state, &id).await;
                stranded = true;
            }
        }
        let entry = followup::add(&id, text);
        hold_linked(state, &id, text, &entry);
        return Ok(if stranded { Delivery::Stranded } else { Delivery::NotStarted });
    }
    match resume(id.clone(), text.to_string()).await {
        Ok(()) => Ok(Delivery::Passed),
        Err(ContinueError::Busy(_)) => {
            // Written to disk before "Passed to" is shown: a restart then costs
            // nothing, the text is re-held at boot.
            let entry = followup::add(&id, text);
            hold_and_flush(state, &id, text, &entry, resume.clone());
            Ok(Delivery::Held)
        }
        Err(e) => Err(e.to_string()),
    }
}

const ALREADY_GOT_JOES: &str = "it already got this message of Joe's";

/// What one sub is sent: Joe's message word for word, then the main chat's text framed
/// as not his. `None` when there is nothing left to say (Joe's message already went to
/// this sub and the main chat passed no text).
fn framed_text(joe: Option<&str>, explicit: Option<&str>) -> Option<String> {
    match (joe, explicit) {
        (Some(j), Some(t)) => Some(format!("{j}\n\n{MAIN_CHAT_FRAME}{t}")),
        (Some(j), None) => Some(j.to_string()),
        (None, Some(t)) => Some(format!("{MAIN_CHAT_FRAME}{t}")),
        (None, None) => None,
    }
}

/// The lines of Joe's message a `lines` argument picks, copied by the daemon: "3" or "2-5"
/// (1-based, inclusive, a blank line counts). It is how one long message goes to several
/// subs without any of them reading what was meant for another, and the main chat still
/// writes none of Joe's words (pc-2004). Anything else is refused with the form.
pub(super) fn select_lines(joe: &str, spec: &str) -> Result<String, String> {
    const FORM: &str = "lines must be one line number (3) or a range (2-5) of Joe's message, counting from 1";
    let spec = spec.trim();
    let (from, to) = match spec.split_once('-') {
        Some((a, b)) => (a.trim().parse::<usize>(), b.trim().parse::<usize>()),
        None => (spec.parse::<usize>(), spec.parse::<usize>()),
    };
    let (Ok(from), Ok(to)) = (from, to) else { return Err(FORM.to_string()) };
    let all: Vec<&str> = joe.split('\n').collect();
    if from == 0 || to < from || to > all.len() {
        return Err(format!("{FORM}: his message has {} lines.", all.len()));
    }
    let part = all[from - 1..to].join("\n");
    if part.trim().is_empty() {
        return Err("those lines of Joe's message are blank.".to_string());
    }
    Ok(part)
}

pub(super) async fn send<F, Fut>(
    state: &Arc<DaemonState>,
    caller: &str,
    subs: &[Instance],
    remote: &[RemoteSub],
    args: &Value,
    resume: F,
    has_transcript: &(dyn Fn(&str) -> bool + Sync),
) -> Value
where
    F: Fn(String, String) -> Fut + Clone + Send + Sync + 'static,
    Fut: Future<Output = Result<(), ContinueError>> + Send + 'static,
{
    let all = args["all"].as_bool() == Some(true);
    let named = args["sub"].as_str().map(str::trim).filter(|s| !s.is_empty());
    if all && named.is_some() {
        return refusal("Pass either sub or all, not both.");
    }
    let explicit = args["text"].as_str().map(str::trim).filter(|s| !s.is_empty());
    let joe = joe_message::latest(caller);
    if explicit.is_none() && joe.is_none() {
        return refusal(NO_MESSAGE_REFUSAL);
    }
    // `lines` cuts Joe's message to the part meant for this target. The slot keeps the whole
    // message, so a later send can pick the rest for another sub.
    let part: Option<String> = match args["lines"].as_str().map(str::trim).filter(|s| !s.is_empty()) {
        None => None,
        Some(spec) => match joe.as_deref() {
            Some(j) => match select_lines(j, spec) {
                Ok(p) => Some(p),
                Err(e) => return refusal(e),
            },
            None => return refusal("lines cuts Joe's message, and there is none in this turn to cut."),
        },
    };
    let (targets, remote_targets): (Vec<Instance>, Vec<RemoteSub>) = if all {
        let running = remote.iter().filter(|r| matches!(r.state, RemoteState::Running | RemoteState::Held)).cloned().collect();
        (spawn_mod::running_subs(&state.registry, caller), running)
    } else {
        match resolve(subs, named.unwrap_or("")) {
            Ok(s) => (vec![s.clone()], Vec::new()),
            Err(e) => match resolve_remote(remote, named.unwrap_or("")) {
                Some(rec) => (Vec::new(), vec![rec.clone()]),
                None => return refusal(e),
            },
        }
    };
    if targets.is_empty() && remote_targets.is_empty() {
        return refusal(format!("No running sub to send to. This chat's subs: {}.", names(subs)));
    }
    let writes = args["writes"].as_bool() == Some(true);
    let question = match super::super::brief::question_arg(args["question"].as_str()) {
        Ok(q) => q,
        Err(e) => return refusal(e),
    };
    let (mut passed, mut held, mut failed) = (Vec::new(), Vec::new(), Vec::new());
    let mut reached: Vec<String> = Vec::new();
    let mut not_started: Vec<String> = Vec::new();
    let mut stranded: Vec<String> = Vec::new();
    let mut waiting_for_writer: Vec<(String, String)> = Vec::new();
    for sub in &targets {
        let name = label(sub);
        if status_word(sub) == "ended" {
            failed.push(json!({"sub": name, "error": "it has ended and cannot take a message"}));
            continue;
        }
        if let Some(why) = super::super::ceiling::heavy_send_refusal(
            &name,
            super::super::ceiling::context_pct(state, &sub.session_id),
            writes,
            sub.subchat_finished,
        ) {
            failed.push(json!({"sub": name, "error": why}));
            continue;
        }
        // The Opus rule holds for a follow-up too: `writes` on an Opus sub would
        // flip a planner to an implementer after the spawn check passed it. A sub that
        // already started as a writer on Opus was let through by a rule Joe set (spawn
        // refuses any other Opus writer), so it is no flip and stays allowed.
        if writes && sub.model.to_ascii_lowercase().contains("opus") && !brief_of(&sub.session_id).is_some_and(|b| b.writes) {
            failed.push(json!({"sub": name, "error": spawn_mod::OPUS_WRITER_REFUSAL}));
            continue;
        }
        // Joe's message, if he typed one this sub has not had, is what is sent, word
        // for word. The main agent's text only follows it, framed as not his.
        let joe_for_this_sub = joe.as_deref().filter(|_| !joe_message::already_passed(caller, &sub.session_id));
        let sent_part = joe_for_this_sub.map(|j| part.as_deref().unwrap_or(j));
        let Some(text) = framed_text(sent_part, explicit) else {
            failed.push(json!({"sub": name, "error": ALREADY_GOT_JOES}));
            continue;
        };
        let mut text = match &question {
            Some(q) => format!("{text}

{}{q}", super::super::brief::QUESTION_JOB),
            None => text,
        };
        if writes {
            record_writes(&sub.session_id);
        }
        // Any message to a sub whose writes came on since it last finished carries the note,
        // not only a send that passes `writes` again (a retry or Joe's own words).
        if writes_note_due(&sub.session_id) {
            text = with_writes_note(&text);
        }
        if writes {
            // One sub changes files at a time: this one takes the slot or queues
            // for it, and the main chat is told which, so Joe hears it is waiting.
            if let super::super::writers::SlotOutcome::Queued { behind, .. } = super::super::writers::request_slot(state, &sub.session_id) {
                waiting_for_writer.push((name.clone(), behind));
            }
        }
        // Joe's message to one named sub unlocks that sub's turn. A broadcast does
        // not, and neither does passing it on to a second sub, or one sentence
        // would start siblings from each.
        let mut passed_announcement = None;
        // A part of his message proves nothing about what the rest asked for, so it unlocks nothing.
        if let Some(j) = joe_for_this_sub.filter(|j| !all && part.is_none() && joe_message::claim_unlock(caller, &sub.session_id, j)) {
            super::super::joe_unlock::expect_passed(caller, &sub.session_id, &text, j);
            // Only the first sub gets the pass (`claim_unlock`), as for the unlock: one
            // sentence of Joe's is one passed message, not one per sub.
            passed_announcement = Some(crate::daemon::provenance::announce_passed(caller, &sub.session_id, &text, j));
        }
        match deliver(state, sub, &text, &resume, has_transcript).await {
            Ok(d) => {
                // Delivered or held for later: either way the text is written as announced.
                // A failed delivery drops the guard, which withdraws the announcement.
                if let Some(a) = passed_announcement.as_mut() {
                    a.keep();
                }
                if let Some(j) = joe_for_this_sub {
                    joe_message::mark_passed(caller, &sub.session_id, j);
                    joe_log::record(&sub.session_id, sent_part.unwrap_or(j), joe_log::SOURCE_PASSED);
                }
                if let Some(q) = &question {
                    record_question(&sub.session_id, q);
                }
                reached.push(sub.session_id.clone());
                match d {
                    Delivery::Passed => passed.push(name),
                    Delivery::Held => held.push(name),
                    Delivery::NotStarted => not_started.push(name),
                    Delivery::Stranded => stranded.push(name),
                }
            }
            Err(e) => failed.push(json!({"sub": name, "error": e})),
        }
    }
    for rec in &remote_targets {
        let name = actions::name_of(rec);
        let joe_for_this_sub = joe.as_deref().filter(|_| !joe_message::already_passed(caller, &rec.sub_id));
        let sent_part = joe_for_this_sub.map(|j| part.as_deref().unwrap_or(j));
        let Some(text) = framed_text(sent_part, explicit) else {
            failed.push(json!({"sub": name, "error": ALREADY_GOT_JOES}));
            continue;
        };
        let text = match &question {
            Some(q) => format!("{text}\n\n{}{q}", super::super::brief::QUESTION_JOB),
            None => text,
        };
        match actions::deliver_noting_wait(state, rec, &text, writes, question.as_deref()).await {
            Ok((d, queued_behind)) => {
                if let Some(behind) = queued_behind {
                    waiting_for_writer.push((name.clone(), behind));
                }
                if let Some(j) = joe_for_this_sub {
                    joe_message::mark_passed(caller, &rec.sub_id, j);
                    joe_log::record(&rec.sub_id, sent_part.unwrap_or(j), joe_log::SOURCE_PASSED);
                }
                reached.push(rec.sub_id.clone());
                match d {
                    actions::Delivery::Passed => passed.push(name),
                    actions::Delivery::Held => held.push(name),
                    actions::Delivery::NotStarted => not_started.push(name),
                    actions::Delivery::Stranded => stranded.push(name),
                }
            }
            Err(e) => failed.push(json!({"sub": name, "error": e})),
        }
    }
    if passed.is_empty() && held.is_empty() && not_started.is_empty() && stranded.is_empty() {
        return refusal(failed.iter().filter_map(|f| f["error"].as_str().map(|e| format!("{}: {e}", f["sub"].as_str().unwrap_or("sub")))).collect::<Vec<_>>().join("; "));
    }
    let message = match (joe.is_some(), explicit.is_some()) {
        (true, true) => "Joe's message word for word, then your text framed as from the main chat (a sub that already had Joe's message got only your text)",
        (true, false) if part.is_some() => "the lines of Joe's message you picked, word for word (a sub you send other lines to gets those)",
        (true, false) => "Joe's message, word for word",
        _ => "your text, framed as from the main chat",
    };
    // `sub_ids` lets the Answers card tie a question's pending row to the sub whose finish fills it.
    let mut out = json!({"ok": true, "passed_to": passed, "message": message, "sub_ids": reached});
    if question.is_some() {
        out["question_note"] = json!("The sub's finish is drawn as the answer in Joe's Answers card: do not relay it.");
    }
    if !held.is_empty() {
        out["held_for"] = json!(held);
        out["held_note"] = json!("these subs were mid-turn: the message reaches them at their next step");
    }
    if !not_started.is_empty() {
        out["not_started"] = json!(not_started);
        out["not_started_note"] = json!("these subs are queued and have not started: the message waits and reaches them at their first step, and they start by themselves when what they wait for is done");
    }
    if !stranded.is_empty() {
        out["stranded"] = json!(stranded);
        out["stranded_note"] = json!("these subs never started and nothing will start them by itself (their start was lost and is too old to redo on a send, or cannot be redone): the message waits for their first step. Start one only if Joe's job is still wanted, from its card's nudge, or drop it with the drop action");
    }
    if !failed.is_empty() {
        out["failed"] = json!(failed);
    }
    if !waiting_for_writer.is_empty() {
        out["queued_for_writer"] = json!(waiting_for_writer.iter().map(|(sub, behind)| json!({"sub": sub, "behind": behind})).collect::<Vec<_>>());
        out["queued_note"] = json!(waiting_for_writer
            .iter()
            .map(|(sub, behind)| super::super::writers::send_note(sub, behind))
            .collect::<Vec<_>>()
            .join(" "));
    }
    out
}
