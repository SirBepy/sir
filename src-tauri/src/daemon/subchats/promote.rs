//! "Turn into a project" (pc-1806 step 8): a chat started in the No project folder
//! becomes a project's main chat. The chat's own cwd never changes: Claude keys a
//! transcript by cwd, so a moved chat would lose its history. Instead the project is
//! created, a successor main chat starts in it, and the family follows the successor
//! the way a `respawn` hands it over (`closing::move_family`).
//!
//! The successor FORKS the old conversation (`--resume <old> --fork-session` from the
//! new cwd). Spiked 2026-11-22 with a real claude: a plain `--resume <id>` from another
//! cwd finds the transcript by id across project folders and writes nothing under the
//! new cwd, so it would leave the successor's history in the old folder; the fork lands
//! in a transcript under the NEW cwd with the whole context ("PELICAN" came back from
//! both). A chat with no transcript yet starts fresh instead.
//!
//! A chat that is still working is not refused: the move is recorded on it and carried out
//! once it is free (`pending_main.rs`).
//!
//! Order: nothing moves until the successor's child exists; the family then moves and the
//! first message goes out, and a failed send puts the family back and ends the successor,
//! so a failure leaves the old chat exactly as it was (only the project and its folder remain).

use super::closing;
use crate::daemon::lifecycle::{self, StartSessionParams};
use crate::daemon::state::DaemonState;
use crate::sessions::kinds::InstanceKind;
use crate::types::TurningMain;
use serde::Serialize;
use std::path::Path;
use std::sync::{Arc, Mutex};

/// Why a chat cannot be turned into a project; every refusal comes before anything changes.
#[derive(Debug, thiserror::Error)]
pub enum PromoteError {
    #[error("{0}")]
    Refused(String),
    #[error("{0}")]
    Failed(String),
    /// The chat turned busy while the move ran; everything was put back. `switch` turns this
    /// into [`Switched::Busy`], so it never reaches a caller.
    #[error("This chat is working again, so nothing moved.")]
    Busy,
}

fn refused(text: impl Into<String>) -> PromoteError {
    PromoteError::Refused(text.into())
}

/// What a confirmed move did.
#[derive(Debug)]
pub enum Outcome {
    Done(Promoted),
    /// The chat is still working: the move runs once it is free.
    Waiting { project_path: String },
}

/// What one attempt at the move did.
pub(super) enum Switched {
    Done(Promoted),
    /// The chat is working (again); nothing moved.
    Busy,
}

/// What the move carried over and what it left, for the toast and the dialog's result.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Promoted {
    pub project_id: String,
    pub project_path: String,
    pub successor_id: String,
    /// The successor started from a copy of the old conversation (false: a chat with no
    /// conversation yet, so the successor started fresh).
    pub forked: bool,
    pub moved: Moved,
    pub stays_behind: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, PartialEq, Eq)]
pub struct Moved {
    pub subs: usize,
    pub remote_subs: usize,
    pub cards: usize,
}

/// What a promote would carry, read before it runs (the dialog's summary).
pub fn preview(state: &DaemonState, chat_id: &str) -> Moved {
    Moved {
        subs: state.registry.list().iter().filter(|i| i.subchat_of.as_deref() == Some(chat_id)).count(),
        remote_subs: super::remote::records::of_main(chat_id).len(),
        cards: super::card_log::read(chat_id).len(),
    }
}

/// The lines that name what a promote does NOT move, so Joe is never surprised later.
pub fn stays_behind(moved: &Moved, forked: bool) -> Vec<String> {
    let mut rows = vec![
        if forked {
            "This chat's own transcript stays in the No project folder; the new main chat starts from a copy of it.".to_string()
        } else {
            "This chat had no conversation yet, so the new main chat starts empty.".to_string()
        },
        "This chat ends here. Any file it wrote in the No project folder stays there.".to_string(),
    ];
    if moved.subs + moved.remote_subs > 0 {
        rows.push("Each sub keeps its own folder and worktree; only who it reports to changes.".to_string());
    }
    rows
}

/// The first message the successor gets. Written by the app, never the old chat.
/// `fresh` asks the successor to hand off at once: it holds the whole conversation, so it
/// writes the handoff and its own `respawn` successor starts light in the new folder.
fn handoff(path: &Path, name: &str, moved: &Moved, forked: bool, fresh: bool) -> String {
    let carried = if moved.subs + moved.remote_subs == 0 {
        String::new()
    } else {
        format!(
            " Its {} sub{}, cards, decisions log, Answers and previews moved to you.",
            moved.subs + moved.remote_subs,
            if moved.subs + moved.remote_subs == 1 { "" } else { "s" }
        )
    };
    let history = if forked {
        "The conversation above is the earlier chat's, copied: it ran in the No project folder, so any relative path it used pointed there, not here."
    } else {
        "The earlier chat had no conversation yet."
    };
    let next = if fresh && forked {
        format!("Joe chose to continue in a fresh chat. {}", super::turn_main::HAND_OFF_STEPS)
    } else {
        "Carry on from where it stopped; do not start over or redo finished work.".to_string()
    };
    format!(
        "Joe turned the earlier chat into the project \"{name}\" ({}). You are now its main chat and run in that folder. {history}{carried} {next}",
        path.display()
    )
}

/// The project's name: the folder's own name.
fn project_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.display().to_string())
}

/// Every check that needs no I/O, so a refusal changes nothing.
fn check(state: &DaemonState, chat_id: &str, target: &Path) -> Result<crate::types::Instance, PromoteError> {
    let inst = state.registry.get(chat_id).ok_or_else(|| refused(format!("unknown session: {chat_id}")))?;
    if !matches!(inst.kind, InstanceKind::Interactive) || inst.machine.is_some() {
        return Err(refused("Only a chat on this machine can be turned into a project."));
    }
    if inst.ended_at.is_some() || inst.end_reason.is_some() {
        return Err(refused("This chat has ended."));
    }
    if super::is_sub(&inst) {
        return Err(refused("A sub cannot be turned into a project. Move it to the sidebar first."));
    }
    if inst.jarvis || inst.worker_of.is_some() {
        return Err(refused("A Jarvis chat cannot be turned into a project."));
    }
    if inst.closing {
        return Err(refused("This chat is being closed."));
    }
    if super::put_away::is_gated(state, chat_id) {
        return Err(refused(super::put_away::refusal(chat_id)));
    }
    // The menu offers this only there, and a chat anywhere else would end with a copy of it
    // started in the target while its own folder's project keeps a main chat of its own.
    if !super::main_pointer::is_no_project_dir(&inst.cwd) {
        return Err(refused("Only a chat in the No project folder can be turned into a project."));
    }
    if crate::settings::identity::project_key(&inst.cwd) == crate::settings::identity::project_key(target) {
        return Err(refused("That is the folder this chat already runs in. Pick another folder."));
    }
    Ok(inst)
}

/// Chats with a promote under way. The spawn and the first send are awaits, so a second
/// call for the same chat would pass `check` too and start a second successor.
static IN_FLIGHT: Mutex<Vec<String>> = Mutex::new(Vec::new());

pub(super) struct Flight(String);

impl Flight {
    pub(super) fn take(chat_id: &str) -> Option<Flight> {
        let mut held = IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner());
        if held.iter().any(|id| id == chat_id) {
            return None;
        }
        held.push(chat_id.to_string());
        Some(Flight(chat_id.to_string()))
    }
}

impl Drop for Flight {
    fn drop(&mut self) {
        IN_FLIGHT.lock().unwrap_or_else(|p| p.into_inner()).retain(|id| id != &self.0);
    }
}

/// The title of the open main chat that covers `folder`, when it is an existing project
/// (`turn_main::covering_main`, so a group's main chat counts for its repos).
fn existing_main_chat(state: &DaemonState, folder: &Path, asking: &str) -> Option<String> {
    let key = crate::settings::identity::project_key(folder);
    let project = state.settings.snapshot().projects.into_iter().find(|p| crate::settings::identity::project_key(&p.path) == key)?;
    super::turn_main::covering_main(state, &project.id, asking)
}

/// The refusals that can appear while the successor spawned: the chat's own state and a main
/// chat the target project got meanwhile.
fn recheck_after_spawn(state: &DaemonState, chat_id: &str, folder: &Path) -> Result<(), PromoteError> {
    check(state, chat_id, folder)?;
    match existing_main_chat(state, folder, chat_id) {
        Some(title) => Err(refused(format!("That project got a main chat meanwhile, \"{title}\"."))),
        None => Ok(()),
    }
}

/// The chat, its stored choices and the account its successor runs on.
type Admitted = (crate::types::Instance, crate::sessions::chat_config::ChatConfig, Option<String>);

/// Every refusal that needs no I/O, so one changes nothing: the chat's state, the target
/// project's main chat and the account.
fn admit(
    state: &DaemonState,
    chat_id: &str,
    folder: &Path,
    accounts: &[crate::accounts::Account],
) -> Result<Admitted, PromoteError> {
    let inst = check(state, chat_id, folder)?;
    if let Some(title) = existing_main_chat(state, folder, chat_id) {
        return Err(refused(format!(
            "That project already has a main chat, \"{title}\". Pick another folder, or move this chat into that main chat."
        )));
    }
    let inherited = crate::sessions::chat_config::get(chat_id).unwrap_or_default();
    // A main chat never runs on an API-credit account: every sub it starts would spend the credit.
    let account = Some(inherited.account_id.clone()).filter(|a| !a.is_empty()).or_else(|| inst.account_id.clone());
    if let Some(reason) = super::refusal_for_account(account.as_deref(), accounts) {
        return Err(refused(reason));
    }
    Ok((inst, inherited, account))
}

/// Whether the dialog should say the successor starts from a copy of the conversation:
/// the transcript is looked up by id across Claude's project folders, since a chat that
/// was resumed from another folder keeps writing under its first one.
pub fn forks(state: &DaemonState, chat_id: &str) -> bool {
    state.registry.get(chat_id).is_some_and(|i| crate::chat::history::locate_transcript(chat_id, i.cwd.to_str()).is_ok())
}

/// Ends a successor whose child started but whose family never moved.
async fn abandon(state: &Arc<DaemonState>, new_id: &str) {
    let _ = lifecycle::end_session(&state.sessions, new_id).await;
    crate::sessions::chat_config::set_subchats_on(new_id, false);
}

/// One move per chat and per folder at a time. Two chats turned into one new folder at once
/// would both pass `admit` (it has no main chat yet) and leave a second, unpointed main chat.
fn flights(chat_id: &str, folder: &Path) -> Result<(Flight, Flight), PromoteError> {
    let chat = Flight::take(chat_id).ok_or_else(|| refused("This chat is already being turned into a project."))?;
    let folder = Flight::take(&format!("folder:{}", crate::settings::identity::project_key(folder)))
        .ok_or_else(|| refused("Another chat is being turned into a project in that folder."))?;
    Ok((chat, folder))
}

/// Turns `chat_id` into a project's main chat. `folder` is an absolute path; it is
/// created when missing and registered as a project when new. `fresh`: see [`handoff`].
/// A chat that is still working reads as a main chat from now and moves once it is free.
pub async fn promote_to_project(
    state: &Arc<DaemonState>,
    chat_id: &str,
    folder: &Path,
    fresh: bool,
) -> Result<Outcome, PromoteError> {
    let _flights = flights(chat_id, folder)?;
    let accounts = crate::accounts::load_registry();
    let admitted = admit(state, chat_id, folder, &accounts)?;
    // A switch waiting in its own folder is replaced by this one; a second move is not.
    if super::pending_main::waiting(&admitted.0).is_some_and(|t| t.folder.is_some()) {
        return Err(refused("This chat is already being turned into a project."));
    }
    super::pending_main::forget_failure(state, chat_id).await;
    let done = crate::daemon::session_registration::ensure_project_folder(state, folder).await.map_err(refused)?;
    if !super::pending_main::must_wait(state, &admitted.0, true).await {
        if let Switched::Done(promoted) = switch(state, chat_id, folder, fresh, &done.project_id, admitted, false).await? {
            super::pending_main::call_off(state, chat_id);
            return Ok(Outcome::Done(promoted));
        }
    }
    wait_for_the_chat(state, chat_id, folder, &done.project_id, fresh);
    Ok(Outcome::Waiting { project_path: folder.to_string_lossy().into_owned() })
}

/// The chat reads as the project's main chat from here; `pending_main` moves it later.
fn wait_for_the_chat(state: &Arc<DaemonState>, chat_id: &str, folder: &Path, project_id: &str, fresh: bool) {
    let was_main = super::main_pointer::mode_on().contains(chat_id);
    // This move's own choice replaces a hand-off the chat was asked for and not yet told about.
    super::turn_main::withdraw_hand_off(state, chat_id);
    crate::sessions::chat_config::set_hand_off_owed(chat_id, false);
    let name = state.settings.snapshot().projects.into_iter().find(|p| p.id == project_id).map(|p| p.name);
    let switch = TurningMain {
        folder: Some(folder.to_string_lossy().into_owned()),
        project_id: project_id.to_string(),
        project_name: name.unwrap_or_else(|| project_name(folder)),
        hand_off: fresh,
        was_main,
        failed: None,
    };
    super::pending_main::begin(state, chat_id, switch);
    // The chat may have come free while this was being written, with no turn end left to see it.
    super::pending_main::nudge(state, chat_id);
}

/// The waiting move, now that the chat looks free. Another move holding the chat or the
/// folder is a reason to wait, not to fail.
pub(super) async fn carry_out(state: &Arc<DaemonState>, chat_id: &str, folder: &Path, fresh: bool) -> Result<Switched, PromoteError> {
    let Ok(_flights) = flights(chat_id, folder) else { return Ok(Switched::Busy) };
    let admitted = admit(state, chat_id, folder, &crate::accounts::load_registry())?;
    let done = crate::daemon::session_registration::ensure_project_folder(state, folder).await.map_err(refused)?;
    switch(state, chat_id, folder, fresh, &done.project_id, admitted, true).await
}

/// Spawns the successor and hands the chat over to it. `waited`: this is a waiting move,
/// which Joe can still call off while the successor starts.
async fn switch(
    state: &Arc<DaemonState>,
    chat_id: &str,
    folder: &Path,
    fresh: bool,
    project_id: &str,
    (inst, inherited, account): Admitted,
    waited: bool,
) -> Result<Switched, PromoteError> {
    let forked = forks(state, chat_id);
    // Before anything is written, so a refusal leaves no mode or child behind.
    let routed = route_successor(state, folder, &inherited, &inst, account.as_deref(), forked)?;
    let account = routed.as_ref().and_then(|r| r.account_id.clone()).or(account);
    let new_id = uuid::Uuid::new_v4().to_string();
    // Before the child exists: spawn reads the mode when it builds argv, and a flip
    // made after would leave the successor without the main chat's prompt.
    crate::sessions::chat_config::set_subchats_on(&new_id, true);
    // An unrecorded pair falls back to the spawn default like every respawn does; the
    // spawn refuses an empty model.
    let registry = crate::accounts::load_registry();
    let (model, effort) = match routed {
        Some(r) => super::main_launch_on(account.as_deref(), &registry, &r.model, &r.effort),
        None => super::main_launch_on(
            account.as_deref(),
            &registry,
            &Some(pick(&inherited.model, &inst.model)).filter(|m| !m.is_empty()).unwrap_or_else(|| lifecycle::SPAWN_DEFAULT_MODEL.to_string()),
            &pick(&inherited.effort, &inst.effort),
        ),
    };
    let params = StartSessionParams {
        cwd: folder.to_path_buf(),
        model,
        effort,
        resume_id: forked.then(|| chat_id.to_string()),
        account_id: account.clone(),
        fork: forked,
        new_session_id: Some(new_id.clone()),
    };
    let session = match lifecycle::spawn_session(state, params).await {
        Ok(s) => s,
        Err(e) => {
            crate::sessions::chat_config::set_subchats_on(&new_id, false);
            return Err(PromoteError::Failed(e.to_string()));
        }
    };
    // A chat closed or put away during the spawn is no failed switch: it keeps waiting.
    if waited && state.registry.get(chat_id).is_some_and(|i| super::pending_main::set_aside(state, &i)) {
        abandon(state, &new_id).await;
        return Ok(Switched::Busy);
    }
    // The awaits above can outlast the chat's idleness: a sub finishing wakes it, and
    // ending a busy chat would cut its turn after the fork was taken.
    if let Err(e) = recheck_after_spawn(state, chat_id, folder) {
        abandon(state, &new_id).await;
        return Err(e);
    }
    let Some(now) = state.registry.get(chat_id) else {
        abandon(state, &new_id).await;
        return Err(refused("This chat has ended."));
    };
    if waited && super::pending_main::waiting(&now).is_none() {
        abandon(state, &new_id).await;
        return Err(refused("The switch was called off."));
    }
    if super::pending_main::must_wait(state, &now, true).await {
        abandon(state, &new_id).await;
        return Ok(Switched::Busy);
    }
    let moved = preview(state, chat_id);
    let text = handoff(folder, &project_name(folder), &moved, forked, fresh);
    let send = {
        let session = session.clone();
        async move {
            // The handoff the old chat wrote for its successor, not Joe's words.
            crate::daemon::provenance::announce_source(&session.session_id, &text, crate::daemon::provenance::Source::Brief);
            lifecycle::send_message(&session, &text, false).await.map_err(|e| e.to_string())
        }
    };
    let ctx = Handover { chat_id, new_id: &new_id, folder, project_id, forked, owes_hand_off: fresh && forked, model: &session.model(), effort: &session.effort(), account_id: &session.account_id };
    match hand_over(state, &inst, &ctx, moved, send).await {
        Ok(promoted) => Ok(Switched::Done(promoted)),
        Err(PromoteError::Busy) => Ok(Switched::Busy),
        Err(e) => Err(e),
    }
}

/// The routing rules (`crate::routing`) for the successor, the same call `spawn_chat` makes
/// for a main chat's successor (`route_started`, kind `main_chat`, a `respawn`'s shape: the
/// chat's own model and effort are kept, a rule moves the account). `None` when no rule
/// exists, or when the rule's account would strand the fork: the old transcript sits under
/// the old account's config dir, so a different account could not resume it.
///
/// A main chat never runs on an API-credit account, and a rule never names a Google one
/// (`routing::drop_unroutable`): the routed account passes the refusal `admit` applied to the
/// chat's own, so the text is the same.
fn route_successor(
    state: &Arc<DaemonState>,
    folder: &Path,
    inherited: &crate::sessions::chat_config::ChatConfig,
    inst: &crate::types::Instance,
    account: Option<&str>,
    forked: bool,
) -> Result<Option<crate::daemon::methods::spawn_chat::PlainRoute>, PromoteError> {
    let chat = crate::sessions::chat_config::ChatConfig {
        model: pick(&inherited.model, &inst.model),
        effort: pick(&inherited.effort, &inst.effort),
        account_id: account.unwrap_or_default().to_string(),
        ..inherited.clone()
    };
    let kind = crate::daemon::methods::spawn_chat::plain_kind(true);
    let Some(routed) = crate::daemon::methods::spawn_chat::route_started(state, folder, kind, &chat, None, None, None, true) else {
        return Ok(None);
    };
    let moved = routed.account_id.as_deref().is_some_and(|id| Some(id) != account);
    if moved && forked {
        return Ok(None);
    }
    if let Some(reason) = super::refusal_for_account(routed.account_id.as_deref(), &crate::accounts::load_registry()) {
        return Err(refused(reason));
    }
    Ok(Some(routed))
}

/// The chat's own choice, else the registry row's.
fn pick(stored: &str, row: &str) -> String {
    if stored.is_empty() { row.to_string() } else { stored.to_string() }
}

struct Handover<'a> {
    chat_id: &'a str,
    new_id: &'a str,
    folder: &'a Path,
    project_id: &'a str,
    forked: bool,
    /// The successor is asked to hand off, so its one `respawn` must be allowed.
    owes_hand_off: bool,
    model: &'a str,
    effort: &'a str,
    /// The account the child actually runs on, which the row must record too: a later
    /// respawn reads it back, and an empty string is not an account.
    account_id: &'a str,
}

/// Everything after the successor's child exists: its row, the family, the first
/// message, the link, the old chat's close. Split from the spawn so the order and the
/// failed-send undo can be tested without a real `claude`.
async fn hand_over(
    state: &Arc<DaemonState>,
    old: &crate::types::Instance,
    c: &Handover<'_>,
    moved: Moved,
    first_send: impl std::future::Future<Output = Result<(), String>>,
) -> Result<Promoted, PromoteError> {
    let now = chrono::Utc::now().to_rfc3339();
    let inherited = crate::sessions::chat_config::get(c.chat_id).unwrap_or_default();
    let character = state.settings.snapshot().session_characters.get(c.chat_id).cloned();
    crate::daemon::session_registration::register_new_session(
        state,
        c.new_id,
        c.folder,
        c.model,
        c.effort,
        c.account_id,
        &now,
        inherited.auto_accept,
        character.as_deref(),
        false,
    );
    if let Some(name) = old.name.clone().filter(|n| !n.trim().is_empty()) {
        state.registry.set_name(c.new_id, name);
    }
    // Before the first send, which asks for it.
    if c.owes_hand_off {
        crate::sessions::chat_config::set_hand_off_owed(c.new_id, true);
    }
    // This move's own choice replaces a hand-off the old chat was asked for and not yet told
    // about; taken out before `move_family`, which would carry the note to the successor.
    let queued_hand_off = super::turn_main::withdraw_hand_off(state, c.chat_id);
    // The mode is already on in chat-config; clients hold the set in memory.
    super::publish_mode_changed(state);
    closing::carry_window_stores(state, c.chat_id, c.new_id);
    closing::move_family(state, c.chat_id, c.new_id).await;

    if let Err(e) = first_send.await {
        undo_hand_over(state, c, queued_hand_off, end_child(state, c.new_id)).await;
        return Err(PromoteError::Failed(e));
    }
    // The spawn and the send are awaits: a message Joe sent to the old chat meanwhile would be
    // cut off when it ends below, and a question it asked would be lost with it. Nothing but
    // the successor's first message has gone out, so the move is put back like a failed send
    // and tried again once the chat is free.
    if let Some(now) = state.registry.get(c.chat_id) {
        if super::pending_main::must_wait(state, &now, true).await {
            undo_hand_over(state, c, queued_hand_off, end_child(state, c.new_id)).await;
            return Err(PromoteError::Busy);
        }
    }

    // The old chat ends here, and one reopened from History must not still hold the pass.
    if inherited.hand_off_until_ms != 0 {
        crate::sessions::chat_config::set_hand_off_owed(c.chat_id, false);
    }
    if state.draft_store.move_held(c.chat_id, c.new_id) > 0 {
        crate::daemon::methods::drafts::sync_held_count(state, c.chat_id);
        crate::daemon::methods::drafts::sync_held_count(state, c.new_id);
    }
    // The pane follows this link, and `live_successor` is what lets the close below
    // settle the family onto the successor instead of moving the subs to the sidebar.
    state.registry.set_successor_of(c.new_id, c.chat_id);
    // A fork already holds the whole conversation; a predecessor link would make the
    // history continue into the old transcript and show it twice.
    if !c.forked {
        crate::sessions::chat_config::set_predecessor(c.new_id, c.chat_id);
    }
    state.registry.set_awaiting(c.new_id, None);
    state.registry.set_busy(c.new_id, true);
    crate::sessions::chat_state::set_busy(c.new_id, true);
    crate::daemon::subchats::joe_message::forget(c.new_id);
    // The old chat ends: its conversation lives on in the fork, and a chat left open in
    // the No project folder would be a second copy of the same work.
    closing::complete(state, c.chat_id).await;
    super::main_pointer::reconcile(state);
    Ok(Promoted {
        project_id: c.project_id.to_string(),
        project_path: c.folder.to_string_lossy().into_owned(),
        successor_id: c.new_id.to_string(),
        forked: c.forked,
        stays_behind: stays_behind(&moved, c.forked),
        moved,
    })
}

/// The successor's child, ended. A future, so `undo_hand_over` runs it last and a test can
/// look at the state it runs in.
async fn end_child(state: &Arc<DaemonState>, id: &str) {
    let _ = lifecycle::end_session(&state.sessions, id).await;
}

/// Puts a move that went wrong back: the family goes back before the successor goes, so
/// nothing is ever left pointing at a row that is ending. The successor stops being live, a
/// main chat and pointed to BEFORE its child is ended: `end_session` polls for up to 3 s, and
/// for that window a new chat Joe starts in the project could land on a successor still
/// live, mode-on and pointed to.
async fn undo_hand_over(state: &Arc<DaemonState>, c: &Handover<'_>, queued_hand_off: bool, ending: impl std::future::Future<Output = ()>) {
    closing::move_family(state, c.new_id, c.chat_id).await;
    closing::carry_window_stores(state, c.new_id, c.chat_id);
    crate::sessions::chat_config::set_subchats_on(c.new_id, false);
    state.registry.mark_ended(c.new_id, crate::types::EndReason::Manual, &chrono::Utc::now().to_rfc3339());
    super::publish_mode_changed(state);
    crate::daemon::machines::publish_instances_changed(state);
    crate::sessions::persistence::save_snapshot_default(&state.registry);
    ending.await;
    if queued_hand_off {
        super::turn_main::ask_for_hand_off(state, c.chat_id);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::daemon::session::new_session_map;
    use crate::daemon::settings_cache::SettingsCache;
    use crate::daemon::subchats::{store_sub_brief, TempDataDir};
    use crate::settings::identity::test_support::non_ephemeral_tempdir;
    use crate::types::Settings;

    const AT: &str = "2026-11-22T09:00:00Z";

    fn state() -> Arc<DaemonState> {
        DaemonState::new(new_session_map(), SettingsCache::new(Settings::default()))
    }

    /// The "No project" chat's folder: a folder named like the vault, which is all
    /// `main_pointer::is_no_project_dir` reads. Made once and kept for the whole test run.
    fn vault() -> std::path::PathBuf {
        static VAULT: std::sync::OnceLock<(tempfile::TempDir, std::path::PathBuf)> = std::sync::OnceLock::new();
        VAULT
            .get_or_init(|| {
                let dir = non_ephemeral_tempdir();
                let path = dir.path().join("Documents").join("ObsidianVault");
                std::fs::create_dir_all(&path).unwrap();
                (dir, path)
            })
            .1
            .clone()
    }

    /// A real project folder with an open main chat `id`, named "Project main".
    fn covered_project(st: &DaemonState, id: &str) -> (tempfile::TempDir, String) {
        let dir = non_ephemeral_tempdir();
        let (project, _) = crate::daemon::session_registration::register_project(st, dir.path(), AT);
        st.registry.upsert_interactive(id, dir.path(), &project, AT);
        st.registry.set_name(id, "Project main".to_string());
        crate::sessions::chat_config::set_subchats_on(id, true);
        st.settings.set_project_main_chat(&project, Some(id));
        (dir, project)
    }

    /// A main chat in the vault project with two subs, one finished.
    fn scratch_family(st: &DaemonState, id: &str) -> (String, Vec<String>) {
        let (vault_project, _) = crate::daemon::session_registration::register_project(st, &vault(), AT);
        st.registry.upsert_interactive(id, &vault(), &vault_project, AT);
        st.registry.set_name(id, "Scratch work".to_string());
        crate::sessions::chat_config::set_subchats_on(id, true);
        st.settings.set_project_main_chat(&vault_project, Some(id));
        let mut subs = Vec::new();
        for (n, finished) in [("a", false), ("b", true)] {
            let sid = format!("{id}-{n}");
            st.registry.upsert_interactive(&sid, &vault(), &vault_project, AT);
            st.registry.set_subchat_of(&sid, Some(id.to_string()));
            st.registry.set_subchat_finished(&sid, finished);
            store_sub_brief(&sid, id);
            subs.push(sid);
        }
        (vault_project, subs)
    }

    fn handover<'a>(chat: &'a str, new: &'a str, folder: &'a Path, project: &'a str) -> Handover<'a> {
        Handover { chat_id: chat, new_id: new, folder, project_id: project, forked: true, owes_hand_off: false, model: "sonnet", effort: "high", account_id: "acct" }
    }

    fn pointer(st: &DaemonState, project: &str) -> Option<String> {
        st.settings.snapshot().projects.into_iter().find(|p| p.id == project).and_then(|p| p.main_chat_id)
    }

    #[tokio::test]
    async fn the_family_the_stores_and_the_pointer_follow_the_chat_into_the_new_project() {
        let _data = TempDataDir::new();
        let st = state();
        let (vault_project, subs) = scratch_family(&st, "pj-main");
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-main").unwrap();

        // The caller switches the mode on before the spawn (the child reads it for its prompt).
        crate::sessions::chat_config::set_subchats_on("pj-next", true);
        let done = hand_over(&st, &old, &handover("pj-main", "pj-next", folder.path(), "ignored"), preview(&st, "pj-main"), async { Ok(()) })
            .await
            .unwrap();

        assert_eq!(done.moved.subs, 2);
        for s in &subs {
            assert_eq!(st.registry.get(s).unwrap().subchat_of.as_deref(), Some("pj-next"), "{s} reports to the successor");
        }
        let new_row = st.registry.get("pj-next").unwrap();
        assert_eq!(new_row.name.as_deref(), Some("Scratch work"), "the pane shows the same title");
        assert_ne!(new_row.project_id, vault_project, "the successor lives in the new project");
        assert_eq!(new_row.successor_of.as_deref(), Some("pj-main"), "the pane follows the link");
        assert_eq!(new_row.account_id.as_deref(), Some("acct"), "the row records the account the child runs on");
        assert_eq!(crate::sessions::chat_config::predecessor_of("pj-next"), None, "a fork holds the history: no continuation link");
        assert!(st.registry.get("pj-main").unwrap().ended_at.is_some(), "the old chat ends: its work lives in the fork");
        assert_eq!(pointer(&st, &new_row.project_id).as_deref(), Some("pj-next"), "the new project's main chat is the successor");
        assert_ne!(pointer(&st, &vault_project).as_deref(), Some("pj-main"), "the vault no longer points at an ended chat");
    }

    #[tokio::test]
    async fn a_fresh_start_successor_continues_its_history_from_the_old_chat() {
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-fresh");
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-fresh").unwrap();
        crate::sessions::chat_config::set_subchats_on("pj-fresh-next", true);
        let mut c = handover("pj-fresh", "pj-fresh-next", folder.path(), "p");
        c.forked = false;
        hand_over(&st, &old, &c, Moved::default(), async { Ok(()) }).await.unwrap();
        assert_eq!(crate::sessions::chat_config::predecessor_of("pj-fresh-next").as_deref(), Some("pj-fresh"));
    }

    #[tokio::test]
    async fn a_fresh_successor_may_respawn_though_it_is_already_a_main_chat() {
        use crate::daemon::subchats::put_away::{is_project_main_chat, refuse_respawn};
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-owes");
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-owes").unwrap();
        crate::sessions::chat_config::set_subchats_on("pj-owes-next", true);
        let mut c = handover("pj-owes", "pj-owes-next", folder.path(), "p");
        c.owes_hand_off = true;
        hand_over(&st, &old, &c, Moved::default(), async { Ok(()) }).await.unwrap();
        assert!(is_project_main_chat(&st, "pj-owes-next"), "the case a plain main chat is refused in");
        assert!(refuse_respawn(&st, "pj-owes-next").is_ok());
    }

    #[tokio::test]
    async fn a_move_replaces_the_hand_off_the_old_chat_was_still_waiting_for() {
        use crate::daemon::subchats::turn_main::{ask_for_hand_off, withdraw_hand_off};
        use crate::sessions::chat_config::{hand_off_owed, set_hand_off_owed};
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-queued");
        set_hand_off_owed("pj-queued", true);
        ask_for_hand_off(&st, "pj-queued");
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-queued").unwrap();
        crate::sessions::chat_config::set_subchats_on("pj-queued-next", true);

        hand_over(&st, &old, &handover("pj-queued", "pj-queued-next", folder.path(), "p"), Moved::default(), async { Ok(()) })
            .await
            .unwrap();

        assert!(!withdraw_hand_off(&st, "pj-queued-next"), "the note did not follow a move with the hand-off off");
        assert!(!hand_off_owed("pj-queued-next"), "nor did the pass");
        assert!(!hand_off_owed("pj-queued"), "and the ended chat holds none");
    }

    #[tokio::test]
    async fn a_failed_move_gives_the_old_chat_its_queued_hand_off_back() {
        use crate::daemon::subchats::turn_main::{ask_for_hand_off, withdraw_hand_off};
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-requeue");
        crate::sessions::chat_config::set_hand_off_owed("pj-requeue", true);
        ask_for_hand_off(&st, "pj-requeue");
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-requeue").unwrap();
        crate::sessions::chat_config::set_subchats_on("pj-requeue-next", true);

        hand_over(&st, &old, &handover("pj-requeue", "pj-requeue-next", folder.path(), "p"), Moved::default(), async {
            Err("the child died".to_string())
        })
        .await
        .unwrap_err();

        assert!(crate::sessions::chat_config::hand_off_owed("pj-requeue"));
        assert!(withdraw_hand_off(&st, "pj-requeue"), "still queued for it");
    }

    #[tokio::test]
    async fn the_decisions_log_moves_with_the_family() {
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-stores");
        let root = crate::settings::paths::data_dir().unwrap().join("subchats");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("pj-stores.decisions.md"), "- D1 use sqlite\n").unwrap();
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-stores").unwrap();

        hand_over(&st, &old, &handover("pj-stores", "pj-stores-next", folder.path(), "p"), Moved::default(), async { Ok(()) })
            .await
            .unwrap();

        assert!(root.join("pj-stores-next.decisions.md").exists(), "the decisions log follows");
        assert!(!root.join("pj-stores.decisions.md").exists());
    }

    #[tokio::test]
    async fn a_failed_first_send_puts_everything_back_and_ends_the_successor() {
        let _data = TempDataDir::new();
        let st = state();
        let (vault_project, subs) = scratch_family(&st, "pj-fail");
        let root = crate::settings::paths::data_dir().unwrap().join("subchats");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("pj-fail.decisions.md"), "- D1 keep\n").unwrap();
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-fail").unwrap();
        // The caller switches the mode on before the spawn; the undo must switch it off.
        crate::sessions::chat_config::set_subchats_on("pj-fail-next", true);

        let e = hand_over(&st, &old, &handover("pj-fail", "pj-fail-next", folder.path(), "p"), preview(&st, "pj-fail"), async {
            Err("the child died".to_string())
        })
        .await
        .unwrap_err();

        assert!(matches!(e, PromoteError::Failed(_)), "{e:?}");
        for s in &subs {
            assert_eq!(st.registry.get(s).unwrap().subchat_of.as_deref(), Some("pj-fail"), "{s} is back under the old chat");
        }
        assert!(root.join("pj-fail.decisions.md").exists(), "the decisions log is back");
        assert!(st.registry.get("pj-fail").unwrap().ended_at.is_none(), "the old chat is untouched");
        let next = st.registry.get("pj-fail-next").unwrap();
        assert!(next.ended_at.is_some(), "the successor does not linger");
        assert_ne!(pointer(&st, &next.project_id).as_deref(), Some("pj-fail-next"), "the new project does not point at the ended successor");
        // The link is set only after the send, so a failed one never moved it ahead.
        assert_eq!(next.successor_of, None, "the pane is not told to follow a successor that ended");
        assert!(crate::daemon::subchats::main_pointer::is_no_project_main(&st, "pj-fail"), "the old chat is still the No project main chat");
        let _ = vault_project;
        assert!(!crate::sessions::chat_config::get("pj-fail-next").is_some_and(|c| c.subchats_on), "the successor is not left a main chat");
    }

    #[tokio::test]
    async fn only_an_open_chat_in_another_folder_can_be_turned_into_a_project_busy_or_not() {
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-check");
        let elsewhere = non_ephemeral_tempdir();

        assert!(check(&st, "pj-check", elsewhere.path()).is_ok());
        let same = check(&st, "pj-check", &vault()).unwrap_err().to_string();
        assert!(same.contains("already runs in"), "{same}");
        let sub = check(&st, "pj-check-a", elsewhere.path()).unwrap_err().to_string();
        assert!(sub.contains("sub"), "{sub}");
        assert!(check(&st, "ghost", elsewhere.path()).is_err());
        let (_proj, _project_id) = covered_project(&st, "pj-inproject");
        let outside = check(&st, "pj-inproject", elsewhere.path()).unwrap_err().to_string();
        assert!(outside.contains("No project folder"), "the menu offers this only in the No project folder, and the daemon holds to it: {outside}");
        st.registry.set_busy("pj-check", true);
        st.registry.set_turn_activity("pj-check", crate::sessions::registry_turn::TurnActivity::Working);
        assert!(check(&st, "pj-check", elsewhere.path()).is_ok(), "a working chat is moved later, not refused");
        st.registry.set_busy("pj-check", false);
        st.registry.mark_ended("pj-check", crate::types::EndReason::Manual, AT);
        assert!(check(&st, "pj-check", elsewhere.path()).is_err(), "an ended chat has nothing to promote");
    }

    #[tokio::test]
    async fn a_put_away_main_chat_is_refused() {
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-away");
        super::super::put_away::put_away(&st, "pj-away", Vec::new(), AT).unwrap();
        let e = check(&st, "pj-away", non_ephemeral_tempdir().path()).unwrap_err().to_string();
        assert!(e.starts_with(super::super::put_away::REFUSAL_PREFIX), "{e}");
    }

    #[test]
    fn a_second_promote_of_the_same_chat_is_refused_while_the_first_runs() {
        let first = Flight::take("fl-chat").unwrap();
        assert!(Flight::take("fl-chat").is_none());
        assert!(Flight::take("fl-other").is_some(), "another chat is free");
        drop(first);
        assert!(Flight::take("fl-chat").is_some(), "the slot opens when the first ends, however it ended");
    }

    #[tokio::test]
    async fn a_project_that_already_has_a_live_main_chat_is_refused_and_one_without_is_not() {
        let _data = TempDataDir::new();
        let st = state();
        let (vault_project, _) = scratch_family(&st, "pj-vault-main");
        let (project, _) = covered_project(&st, "pj-has");
        assert_eq!(existing_main_chat(&st, project.path(), "other").as_deref(), Some("Project main"));
        st.registry.upsert_interactive("pj-visitor", &vault(), &vault_project, AT);
        let refusal = admit(&st, "pj-visitor", project.path(), &[]).unwrap_err().to_string();
        assert!(refusal.contains("already has a main chat"), "{refusal}");
        let other = non_ephemeral_tempdir();
        assert_eq!(existing_main_chat(&st, other.path(), "other"), None, "a folder that is no project yet has none");
        // The No project folder has one main chat per chat, so no chat of it covers the folder:
        // the refusal above can only ever name a real project's main chat.
        assert_eq!(existing_main_chat(&st, &vault(), "other"), None, "a No project main chat covers nothing");
        st.registry.mark_ended("pj-has", crate::types::EndReason::Manual, AT);
        assert_eq!(existing_main_chat(&st, project.path(), "other"), None, "an ended main chat does not count");
    }

    #[tokio::test]
    async fn an_api_credit_chat_is_refused_before_anything_starts() {
        use crate::accounts::{Account, AccountKind};
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-credit");
        st.registry.set_account("pj-credit", "credit");
        let account = |kind| Account { harness: None,
            id: "credit".into(),
            label: "credit".into(),
            colour: "#fff".into(),
            icon: "key".into(),
            config_dir: std::path::PathBuf::from("C:/home/.claude-x"),
            chrome_profile_dir: std::path::PathBuf::from("C:/appdata/chrome-profiles/x"),
            email: String::new(),
            org_uuid: "ORG".into(),
            subscription_tier: String::new(),
            created_at: "2026-11-04T00:00:00Z".into(),
            fleet_eligible: false,
            kind,
            endpoint: None,
        };
        let elsewhere = non_ephemeral_tempdir();
        let refusal = admit(&st, "pj-credit", elsewhere.path(), &[account(AccountKind::ApiCredit)]).unwrap_err().to_string();
        assert!(refusal.contains("API-credit"), "{refusal}");
        assert!(admit(&st, "pj-credit", elsewhere.path(), &[account(AccountKind::Subscription)]).is_ok());
    }

    fn sub_draft<'a>(origin: &'a str, main: &'a str) -> crate::sessions::message_drafts::NewDraft<'a> {
        crate::sessions::message_drafts::NewDraft {
            topic: "From a sub",
            recipient: "Bruno",
            body: "hello",
            brief: "",
            receipts: Vec::new(),
            origin_session_id: origin,
            origin_label: "sub a",
            origin_main_session_id: Some(main),
            turn: None,
            person: None,
            platform: None,
            target: None,
        }
    }

    #[tokio::test]
    async fn the_drafts_a_sub_wrote_move_into_the_new_projects_store() {
        use crate::sessions::message_drafts::{add, list};
        let _data = TempDataDir::new();
        let st = state();
        let (vault_project, _) = scratch_family(&st, "pj-drafts");
        let written = add(&vault_project, sub_draft("pj-drafts-a", "pj-drafts")).unwrap();
        let mut own_draft = sub_draft("pj-drafts", "x");
        own_draft.origin_main_session_id = None;
        let own = add(&vault_project, own_draft).unwrap();
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-drafts").unwrap();
        crate::sessions::chat_config::set_subchats_on("pj-drafts-next", true);

        hand_over(&st, &old, &handover("pj-drafts", "pj-drafts-next", folder.path(), "p"), Moved::default(), async { Ok(()) })
            .await
            .unwrap();

        let new_project = st.registry.get("pj-drafts-next").unwrap().project_id;
        let listed = list(&new_project);
        assert_eq!(listed.len(), 1, "the successor's project lists the sub's draft");
        assert_eq!((listed[0].id.as_str(), listed[0].origin_main_session_id.as_deref()), (written.id.as_str(), Some("pj-drafts-next")));
        let left: Vec<String> = list(&vault_project).into_iter().map(|d| d.id).collect();
        assert_eq!(left, vec![own.id], "the chat's own draft stays where it was written");
    }

    #[tokio::test]
    async fn a_failed_send_puts_the_drafts_back_in_the_old_projects_store() {
        use crate::sessions::message_drafts::{add, list};
        let _data = TempDataDir::new();
        let st = state();
        let (vault_project, _) = scratch_family(&st, "pj-dback");
        let written = add(&vault_project, sub_draft("pj-dback-a", "pj-dback")).unwrap();
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-dback").unwrap();
        crate::sessions::chat_config::set_subchats_on("pj-dback-next", true);

        hand_over(&st, &old, &handover("pj-dback", "pj-dback-next", folder.path(), "p"), Moved::default(), async {
            Err("the child died".to_string())
        })
        .await
        .unwrap_err();

        let back = list(&vault_project);
        assert_eq!(back.len(), 1);
        assert_eq!((back[0].id.as_str(), back[0].origin_main_session_id.as_deref()), (written.id.as_str(), Some("pj-dback")));
        let new_project = st.registry.get("pj-dback-next").unwrap().project_id;
        assert!(list(&new_project).is_empty(), "nothing stays behind in the ended successor's project");
    }

    #[tokio::test]
    async fn the_successor_stops_being_live_and_pointed_to_before_its_child_is_ended() {
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-order");
        let folder = non_ephemeral_tempdir();
        crate::daemon::session_registration::register_new_session(&st, "pj-order-next", folder.path(), "sonnet", "high", "acct", AT, false, None, false);
        crate::sessions::chat_config::set_subchats_on("pj-order-next", true);
        super::super::publish_mode_changed(&st);
        let project = st.registry.get("pj-order-next").unwrap().project_id;
        assert_eq!(pointer(&st, &project).as_deref(), Some("pj-order-next"), "the successor is live and pointed to before the undo");

        // `end_session` polls for up to 3 s: what a new chat in the project would find while it does.
        let seen = Arc::new(Mutex::new(None));
        let spy = {
            let (st, seen, project) = (st.clone(), seen.clone(), project.clone());
            async move {
                let row = st.registry.get("pj-order-next").unwrap();
                let on = crate::sessions::chat_config::get("pj-order-next").is_some_and(|c| c.subchats_on);
                *seen.lock().unwrap() = Some((row.ended_at.is_some(), on, pointer(&st, &project)));
            }
        };
        undo_hand_over(&st, &handover("pj-order", "pj-order-next", folder.path(), &project), false, spy).await;

        let (ended, mode_on, pointed) = seen.lock().unwrap().clone().expect("the child was ended");
        assert!(ended, "the row is ended before the child is");
        assert!(!mode_on, "and no longer a main chat");
        assert_ne!(pointed.as_deref(), Some("pj-order-next"), "and the project no longer points at it");
    }

    #[tokio::test]
    async fn a_chat_that_got_busy_during_the_move_is_put_back_and_waits_for_its_turn() {
        let _data = TempDataDir::new();
        let st = state();
        let (_, subs) = scratch_family(&st, "pj-busy");
        let folder = non_ephemeral_tempdir();
        let old = st.registry.get("pj-busy").unwrap();
        crate::sessions::chat_config::set_subchats_on("pj-busy-next", true);

        // A message Joe sends to the old chat while the first send is under way.
        let sending = {
            let st = st.clone();
            async move {
                st.registry.set_busy("pj-busy", true);
                Ok(())
            }
        };
        let e = hand_over(&st, &old, &handover("pj-busy", "pj-busy-next", folder.path(), "p"), Moved::default(), sending)
            .await
            .unwrap_err();

        assert!(matches!(e, PromoteError::Busy), "{e:?}");
        assert!(st.registry.get("pj-busy").unwrap().ended_at.is_none(), "the busy chat is not ended under its turn");
        for s in &subs {
            assert_eq!(st.registry.get(s).unwrap().subchat_of.as_deref(), Some("pj-busy"), "{s} is back under the old chat");
        }
        let next = st.registry.get("pj-busy-next").unwrap();
        assert!(next.ended_at.is_some() && next.successor_of.is_none(), "the successor is ended and was never linked");
    }

    #[test]
    fn one_folder_takes_one_move_at_a_time_and_a_refused_second_leaves_no_slot_behind() {
        let folder = non_ephemeral_tempdir();
        let _first = flights("fl-first", folder.path()).ok().expect("the first move holds both slots");
        let refusal = flights("fl-second", folder.path()).err().expect("a second chat in the same folder is refused").to_string();
        assert!(refusal.contains("Another chat"), "{refusal}");
        assert!(Flight::take("fl-second").is_some(), "the refusal gave the second chat's own slot back");
        let again = flights("fl-first", folder.path()).err().expect("the same chat twice").to_string();
        assert!(again.contains("already being turned"), "{again}");
    }

    #[tokio::test]
    async fn a_main_chat_the_project_got_during_the_spawn_refuses_the_move() {
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-late");
        let (project, _) = covered_project(&st, "pj-late-main");
        let e = recheck_after_spawn(&st, "pj-late", project.path()).unwrap_err().to_string();
        assert!(e.contains("got a main chat meanwhile") && e.contains("Project main"), "{e}");
        let free = non_ephemeral_tempdir();
        assert!(recheck_after_spawn(&st, "pj-late", free.path()).is_ok());
        st.registry.mark_ended("pj-late", crate::types::EndReason::Manual, AT);
        assert!(recheck_after_spawn(&st, "pj-late", free.path()).is_err(), "a chat ended during the spawn refuses it too");
    }

    fn routed_state(rule: crate::types::RouteRule) -> Arc<DaemonState> {
        let mut settings = Settings::default();
        settings.routing = crate::types::RoutingConfig { groups: [("personal".to_string(), [("main_chat".to_string(), rule)].into())].into() };
        DaemonState::new(new_session_map(), SettingsCache::new(settings))
    }

    fn save_accounts() {
        let sub = |id: &str| {
            let mut a = crate::daemon::lifecycle::provider_gate_tests::endpoint_account();
            a.id = id.into();
            a.kind = crate::accounts::AccountKind::Subscription;
            a.endpoint = None;
            a
        };
        crate::accounts::store::save(&crate::settings::paths::accounts_file().unwrap(), &[sub("max-1"), sub("max-2")]).unwrap();
    }

    /// The successor reads the `main_chat` rule like `spawn_chat`'s respawn does (todo pc-1993 b).
    #[tokio::test]
    async fn the_successor_follows_the_main_chat_rule_for_its_account_and_keeps_its_own_model() {
        let _data = TempDataDir::new();
        save_accounts();
        let st = routed_state(crate::types::RouteRule { account_id: Some("max-2".into()), model: Some("haiku".into()), ..Default::default() });
        scratch_family(&st, "pj-rule");
        st.registry.set_account("pj-rule", "max-1");
        let inst = st.registry.get("pj-rule").unwrap();
        let inherited = crate::sessions::chat_config::ChatConfig { model: "opus".into(), effort: "high".into(), account_id: "max-1".into(), ..Default::default() };
        let folder = non_ephemeral_tempdir();

        let moved = route_successor(&st, folder.path(), &inherited, &inst, Some("max-1"), false).unwrap().expect("a rule applied");
        assert_eq!(moved.account_id.as_deref(), Some("max-2"), "no transcript to fork: the rule's account is used");
        assert_eq!(moved.model, "opus", "the chat keeps the model it was running, as a respawn does");
        // A fork reads the old transcript under the old account's config dir.
        assert!(route_successor(&st, folder.path(), &inherited, &inst, Some("max-1"), true).unwrap().is_none(), "a fork stays on its account");
        // The rule's own account is no move: the fork may take it.
        let same = crate::sessions::chat_config::ChatConfig { account_id: "max-2".into(), ..inherited.clone() };
        assert!(route_successor(&st, folder.path(), &same, &inst, Some("max-2"), true).unwrap().is_some());
    }

    #[tokio::test]
    async fn with_no_main_chat_rule_the_successor_starts_as_it_always_did() {
        let _data = TempDataDir::new();
        let st = state();
        scratch_family(&st, "pj-norule");
        let inst = st.registry.get("pj-norule").unwrap();
        let folder = non_ephemeral_tempdir();
        assert!(route_successor(&st, folder.path(), &Default::default(), &inst, None, false).unwrap().is_none());
    }

    #[test]
    fn the_handoff_names_the_project_the_old_folder_and_what_moved() {
        let moved = Moved { subs: 2, remote_subs: 1, cards: 4 };
        let text = handoff(Path::new("C:/code/shop"), "shop", &moved, true, false);
        assert!(text.contains("\"shop\"") && text.contains("C:/code/shop"), "{text}");
        assert!(text.contains("3 subs"), "{text}");
        assert!(text.contains("No project folder"), "{text}");
        let plain = handoff(Path::new("C:/code/shop"), "shop", &Moved::default(), false, true);
        assert!(!plain.contains("moved to you") && plain.contains("no conversation yet"), "{plain}");
        assert!(!plain.contains("`respawn`"), "an empty chat has nothing to hand off: {plain}");
    }

    #[test]
    fn a_fresh_continuation_asks_the_copy_to_hand_off_instead_of_carrying_on() {
        let text = handoff(Path::new("C:/code/shop"), "shop", &Moved::default(), true, true);
        assert!(text.contains("`respawn`") && !text.contains("Carry on from where it stopped"), "{text}");
    }

    #[test]
    fn what_stays_behind_is_named_and_a_sub_less_chat_says_nothing_about_subs() {
        let with_subs = stays_behind(&Moved { subs: 1, remote_subs: 0, cards: 0 }, true).join(" ");
        assert!(with_subs.contains("transcript stays") && with_subs.contains("own folder"), "{with_subs}");
        let none = stays_behind(&Moved::default(), false).join(" ");
        assert!(!none.contains("sub") && none.contains("no conversation yet"), "{none}");
    }
}
