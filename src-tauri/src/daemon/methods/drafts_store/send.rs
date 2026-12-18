//! `send_message_draft`: Joe's click on a Feed draft card's Send posts the shown wording as a comment on
//! its ticket (a Shortcut story or a Linear issue) through the API broker. The click is the approval: the
//! request is built here, in the daemon, from the stored draft (never from text the page sends), and runs
//! through `Engine::call` marked `approved_by_click`, which skips the policy row and the owner check for a
//! new comment and nothing else. The broker masks everything that comes back and this file turns an answer
//! into a fixed sentence, so no token, response body or upstream text reaches the page or a log.
//!
//! Who may call: only `Transport::Local` (the desktop pipe) and `Transport::Phone` (Joe's own paired phone).
//! A chat has no route to this method (the MCP tools never name it), and a paired peer machine is refused
//! here as well as by `TRANSPORT_TABLE` (`P`, never `M`): a peer must not post as Joe.
//!
//! A repeated `client_msg_id` answers what the first one answered and posts nothing; a second send of the
//! same wording while one is on its way is refused. A failed post leaves the draft unsent and says so. The
//! one answer that cannot promise nothing went out (a timeout or a server error after the request left)
//! says to check the ticket before sending again.

use super::people_resolve::target_of;
use super::{draft_project, list_for, publish_changed, resolve_id};
use crate::daemon::broker::engine::{BrokerError, BrokerResponse};
use crate::daemon::broker::services::Service;
use crate::daemon::broker::session::{Role, SessionClaims};
use crate::daemon::rpc::Transport;
use crate::daemon::state::DaemonState;
use crate::sessions::message_drafts::{self as store, DraftService, DraftTarget};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::Path;
use std::sync::{Arc, Mutex};

/// How many finished sends the ledger remembers; the oldest goes first.
const LEDGER_CAP: usize = 256;

#[derive(Clone)]
pub(super) enum Slot {
    /// The first copy is still posting.
    Posting,
    /// What the first copy answered.
    Done(Result<Value, String>),
}

#[derive(Default)]
pub(super) struct Ledger {
    pub(super) by_msg: HashMap<String, Slot>,
    pub(super) order: VecDeque<String>,
    /// `draft id / variant`: one post at a time per wording, whatever the message ids say.
    busy: HashSet<String>,
    /// `draft id / variant / version / hash of the trimmed words` of comments that landed on the ticket without the
    /// store taking the sent mark (the mark failed, or the task died before it): another press of that wording would
    /// post it twice, so a press refuses it until the daemon restarts. A revised or re-edited wording is a new key
    /// and is not held back.
    posted: HashSet<String>,
}

/// Memory only. A daemon restart forgets it, which is why a posted variant is also marked sent in the store.
static LEDGER: Mutex<Option<Ledger>> = Mutex::new(None);

fn with_ledger<T>(f: impl FnOnce(&mut Ledger) -> T) -> T {
    let mut guard = LEDGER.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(Ledger::default))
}

/// Forgets the oldest finished presses past the cap.
pub(super) fn trim(l: &mut Ledger) {
    while l.order.len() > LEDGER_CAP {
        let Some(old) = l.order.pop_front() else { break };
        // A press still posting keeps its slot: forgetting it would let its message id post twice.
        if matches!(l.by_msg.get(&old), Some(Slot::Posting)) {
            l.order.push_back(old);
            break;
        }
        l.by_msg.remove(&old);
    }
}

/// Releases the wording's lock and records the answer on every way out, a dropped future included.
pub(super) struct Claim {
    msg: String,
    wording: String,
    answered: bool,
    /// The posted wording's key (version and words) once the ticket accepted the comment: from then on a cut-off
    /// task still counts as posted.
    landed: Option<String>,
}

/// A wording is its version AND its words: a user edit amends the current version in place and keeps its number.
pub(super) fn posted_key(wording: &str, version: u32, body: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    // Trimmed, so an edit that only adds trailing whitespace is not mistaken for a new comment.
    body.trim().hash(&mut h);
    format!("{wording}/v{version}/{:016x}", h.finish())
}

/// True when this wording (version and words) is already on the ticket but was never marked sent.
pub(super) fn was_posted(wording: &str, version: u32, body: &str) -> bool {
    with_ledger(|l| l.posted.contains(&posted_key(wording, version, body)))
}

impl Claim {
    /// The ticket accepted the comment of `version` with these `body` words.
    pub(super) fn landed(&mut self, version: u32, body: &str) {
        self.landed = Some(posted_key(&self.wording, version, body));
    }

    pub(super) fn finish(mut self, result: Result<Value, String>) -> Result<Value, String> {
        self.answered = true;
        with_ledger(|l| {
            l.busy.remove(&self.wording);
            l.by_msg.insert(self.msg.clone(), Slot::Done(result.clone()));
            if !l.order.contains(&self.msg) {
                l.order.push_back(self.msg.clone());
            }
            trim(l);
        });
        result
    }

    /// The comment is on the ticket but the store would not take the sent mark.
    pub(super) fn note_unmarked(&self) {
        if let Some(key) = &self.landed {
            with_ledger(|l| {
                l.posted.insert(key.clone());
            });
        }
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        if !self.answered {
            // The task was cut off before it answered. A comment that already landed is remembered as posted (a panic
            // after the post must not make the next press post it again); otherwise nothing is remembered, so Joe can
            // press Send again.
            self.note_unmarked();
            with_ledger(|l| {
                l.busy.remove(&self.wording);
                l.by_msg.remove(&self.msg);
                l.order.retain(|m| m != &self.msg);
            });
        }
    }
}

/// An id the page made for this click: 1 to 64 characters of `[A-Za-z0-9_-]`.
fn valid_msg_id(id: &str) -> bool {
    (1..=64).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub(super) fn claim(msg: &str, wording: &str) -> Result<Result<Claim, Result<Value, String>>, String> {
    with_ledger(|l| match l.by_msg.get(msg) {
        Some(Slot::Done(r)) => Ok(Err(r.clone())),
        Some(Slot::Posting) => Err("this send is already on its way".to_string()),
        None if l.busy.contains(wording) => Err("this wording is already being sent".to_string()),
        None => {
            l.busy.insert(wording.to_string());
            l.by_msg.insert(msg.to_string(), Slot::Posting);
            l.order.push_back(msg.to_string());
            Ok(Ok(Claim { msg: msg.to_string(), wording: wording.to_string(), answered: false, landed: None }))
        }
    })
}

pub(super) struct SendParams {
    pub session_id: String,
    pub id: String,
    pub recipient: String,
    pub version: u32,
    pub client_msg_id: String,
    /// The ticket key the card showed when Joe pressed (`sc-56117`): a draft whose target changed under the hold
    /// is not posted on the new ticket.
    pub ticket: String,
}

/// The wording a press names, read fresh from the store.
pub(super) fn read_wording(root: Option<&Path>, project_id: &str, id: &str, recipient: &str) -> Result<(store::MessageDraft, store::DraftVariant), String> {
    let full = resolve_id(root, project_id, id)?;
    let draft = list_for(root, project_id).into_iter().find(|d| d.id == full).ok_or_else(|| format!("no such draft: {id}"))?;
    let wanted = recipient.trim().to_lowercase();
    let variant = match (wanted.is_empty(), draft.variants.as_slice()) {
        (true, [only]) => only.clone(),
        (true, _) => return Err("recipient is required: this draft has more than one wording".to_string()),
        (false, vs) => vs.iter().find(|v| v.recipient.trim().to_lowercase() == wanted).cloned().ok_or_else(|| format!("no wording for {recipient}"))?,
    };
    Ok((draft, variant))
}

fn broker_service(s: DraftService) -> Service {
    match s {
        DraftService::Shortcut => Service::Shortcut,
        DraftService::Linear => Service::Linear,
    }
}

/// What the broker is asked: the call a comment on `target` needs, or why the target cannot take one.
pub(super) fn comment_call(target: &DraftTarget, body: &str) -> Result<(&'static str, String, Option<Value>), String> {
    match target.service {
        DraftService::Shortcut => {
            if target.id.is_empty() || !target.id.bytes().all(|b| b.is_ascii_digit()) {
                return Err(format!("{} is not a Shortcut story number. Nothing was sent.", target.key));
            }
            // The card shows the key and the post goes to the id: they must name the same story.
            if target.key.trim().rsplit('-').next() != Some(target.id.as_str()) {
                return Err(format!("{} does not match its story number. Nothing was sent.", target.key));
            }
            Ok(("POST", format!("/api/v3/stories/{}/comments", target.id), Some(json!({ "text": body }))))
        }
        DraftService::Linear => {
            if target.id.is_empty() || !target.id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
                return Err(format!("{} is not a Linear issue. Nothing was sent.", target.key));
            }
            if !target.key.trim().eq_ignore_ascii_case(&target.id) {
                return Err(format!("{} does not match its issue. Nothing was sent.", target.key));
            }
            let query = "mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }";
            let body = json!({ "query": query, "variables": { "input": { "issueId": target.id, "body": body } } });
            Ok(("POST", "/graphql".to_string(), Some(body)))
        }
    }
}

/// The sentence for a refusal or failure. The engine's text is already masked; nothing else of the answer is used.
fn refused(service: DraftService, e: &BrokerError) -> String {
    let name = service.platform();
    match e.code {
        "no_secret" => format!("{name} has no token stored yet. Nothing was sent: add it with the API keys card, then send again."),
        // On a write, the engine's hint exists only where the request may have left (a timeout, an over-size answer):
        // the comment may be on the ticket.
        _ if e.hint.is_some() => format!("{name} gave no clear answer ({}). The comment may have been posted: check the ticket before sending again.", e.code),
        _ => format!("{name} could not be reached ({}). Nothing was sent.", e.code),
    }
}

fn answered(service: DraftService, r: &BrokerResponse) -> Result<(), String> {
    let name = service.platform();
    match r.status {
        200..=299 => Ok(()),
        s if s >= 500 => Err(format!("{name} answered {s}. The comment may have been posted: check the ticket before sending again.")),
        s => Err(format!("{name} answered {s}. Nothing was sent.")),
    }
}

/// Linear answers 200 with `errors` or `success:false` for a refused mutation.
fn linear_accepted(r: &BrokerResponse) -> bool {
    serde_json::from_str::<Value>(&r.body)
        .ok()
        .is_some_and(|v| v.get("errors").is_none() && v.pointer("/data/commentCreate/success").and_then(Value::as_bool) == Some(true))
}

/// `root: Some(path)` substitutes a tempdir for the app-data root, the seam hermetic tests use.
pub(super) async fn send_message_draft_in(
    root: Option<&Path>,
    state: &Arc<DaemonState>,
    transport: &Transport,
    p: SendParams,
) -> Result<Value, String> {
    if !matches!(transport, Transport::Local | Transport::Phone) {
        return Err("sending is only for your own desktop or phone".to_string());
    }
    if !valid_msg_id(&p.client_msg_id) {
        return Err("the send needs its own message id".to_string());
    }
    let project_id = draft_project(root, state, &p.session_id, &p.id)?;
    let (named, named_variant) = read_wording(root, &project_id, &p.id, &p.recipient)?;
    let wording = format!("{}/{}", named.id, named_variant.recipient.trim().to_lowercase());
    // The ledger comes first so a repeated message id answers what the first one did, even after the draft is marked sent.
    let mut claim = match claim(&p.client_msg_id, &wording)? {
        Ok(c) => c,
        Err(first) => return first,
    };
    // Read again under the claim: a press that finished between the first read and the claim has marked the
    // wording sent by now, and the first read still says it is not.
    let (draft, variant) = match read_wording(root, &project_id, &p.id, &p.recipient) {
        Ok(found) => found,
        Err(e) => return claim.finish(Err(e)),
    };
    if variant.sent {
        return claim.finish(Err("this wording is already marked sent. Nothing was sent.".to_string()));
    }
    // What Joe saw and clicked is the version he names: a later edit or a newer version is a different wording.
    if variant.current != p.version {
        return claim.finish(Err("the draft changed after you opened it. Nothing was sent, look at it again.".to_string()));
    }
    let Some(body) = variant.versions.iter().find(|v| v.n == p.version).map(|v| v.body.clone()).filter(|b| !b.trim().is_empty()) else {
        return claim.finish(Err("there is nothing to send. Nothing was sent.".to_string()));
    };
    if was_posted(&wording, p.version, &body) {
        return claim.finish(Err("this wording is already on the ticket, only its sent mark is missing. Check the ticket and do not send it again.".to_string()));
    }
    let Some(target) = target_of(&draft, &variant) else {
        return claim.finish(Err("this draft has no ticket to post on. Nothing was sent: copy it instead.".to_string()));
    };
    // The ticket Joe saw on the card is the one that gets the comment.
    if !target.key.trim().eq_ignore_ascii_case(p.ticket.trim()) {
        return claim.finish(Err("the ticket on the draft changed after you opened it. Nothing was sent, look at it again.".to_string()));
    }
    let (method, path, request_body) = match comment_call(&target, &body) {
        Ok(c) => c,
        Err(e) => return claim.finish(Err(e)),
    };
    let engine = match state.broker_engine() {
        Ok(e) => e,
        Err(_) => return claim.finish(Err("the broker is unavailable. Nothing was sent.".to_string())),
    };
    // A session of its own for the audit line; the bound set is the one service this comment goes to.
    let claims = SessionClaims::new(&format!("draft-send:{}", p.session_id), Role::Chat, vec![broker_service(target.service)]);
    let req = claims.request(match target.service { DraftService::Shortcut => "shortcut", DraftService::Linear => "linear" }, method, &path, request_body).approved_by_click();
    // The post, the sent mark and the ledger entry are one spawned task: a caller that goes away mid-post (a phone
    // that lost its link) must not leave a comment on the ticket with the wording still unsent and forgotten.
    let state = state.clone();
    let root = root.map(Path::to_path_buf);
    let service = target.service;
    let version = p.version;
    let task = tokio::spawn(async move {
        let result = match engine.call(req).await {
            Ok(r) => answered(service, &r).and_then(|_| {
                if service == DraftService::Linear && !linear_accepted(&r) {
                    Err("Linear refused the comment. Nothing was sent.".to_string())
                } else {
                    Ok(())
                }
            }),
            Err(e) => Err(refused(service, &e)),
        };
        if let Err(e) = result {
            return claim.finish(Err(e));
        }
        // Posted. From here a task that dies still counts as posted. A failure to mark it is said but never turned
        // into "not sent": the comment is on the ticket.
        claim.landed(version, &body);
        let marked = match &root {
            Some(r) => store::mark_variant_version_sent_at(&store::draft_path(r, &project_id), &draft.id, &variant.recipient, version, &body),
            None => store::mark_variant_version_sent(&project_id, &draft.id, &variant.recipient, version, &body),
        };
        publish_changed(&state, &project_id);
        let answer = match marked {
            Ok(updated) => json!({"ok": true, "sent": true, "draft": updated}),
            Err(_) => {
                claim.note_unmarked();
                json!({"ok": true, "sent": true, "marked": false})
            }
        };
        claim.finish(Ok(answer))
    });
    match task.await {
        Ok(answer) => answer,
        Err(_) => Err(format!("{} gave no answer. The comment may have been posted: check the ticket before sending again.", service.platform())),
    }
}
