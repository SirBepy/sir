use super::*;

#[derive(Debug, Deserialize)]
pub(super) struct SubSpawn {
    /// Minted by the home, so its records and this machine's row share one id.
    sub_id: String,
    /// The main chat on the home; never in this machine's registry.
    main_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    repo: RepoSel,
    /// A read-only research sub the home placed here without a project: it runs in an empty
    /// scratch folder under this machine's own home (`scratch`), `repo` is unused, and a
    /// writing sub is refused.
    #[serde(default)]
    scratch: bool,
    /// With `scratch`, an offloaded test sub: `bundle` carries one parentless commit
    /// (`base`), unpacked into the scratch folder as a throwaway copy (`snapshot`).
    #[serde(default)]
    copy: bool,
    /// The home commit a writing sub's tree starts from and the branch its commits
    /// merge into there. Both are required for a writing sub, unused otherwise.
    #[serde(default)]
    base: String,
    #[serde(default)]
    target: String,
    /// The commits this clone lacks, base64 (`git_sync::encode`); absent when it
    /// already has `base`.
    #[serde(default)]
    bundle: Option<String>,
    brief: SubchatBrief,
    first_message: String,
    model: String,
    effort: String,
    /// Register the sub without starting it (an `after` chain): the home starts it later.
    #[serde(default)]
    hold: bool,
}

/// A conservative branch name: it only reaches a system prompt and the facts, but
/// it comes from another machine.
pub(super) fn plain_ref_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'/' | b'-'))
        // What git itself refuses in a branch name, and what could read as an option.
        && !name.starts_with(['-', '/', '.'])
        && !name.ends_with(['/', '.'])
        && !name.contains("..")
        && !name.contains("//")
        && !name.ends_with(".lock")
        // Per component, as git checks them.
        && name.split('/').all(|c| !c.starts_with('.') && !c.ends_with(".lock"))
}

/// The longest stored brief a peer may hand over, all its text fields together.
pub(super) const MAX_BRIEF_BYTES: usize = 100_000;

/// Sub ids being spawned right now, so a second call for the same id cannot race
/// the first one's existence check (the loser's cleanup would take the winner's ref).
pub(super) static IN_FLIGHT: std::sync::Mutex<Option<std::collections::HashSet<String>>> = std::sync::Mutex::new(None);

pub(super) struct InFlight(String);

impl InFlight {
    pub(super) fn claim(sub_id: &str) -> Option<InFlight> {
        let mut guard = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
        guard.get_or_insert_with(Default::default).insert(sub_id.to_string()).then(|| InFlight(sub_id.to_string()))
    }
}

impl Drop for InFlight {
    fn drop(&mut self) {
        if let Some(set) = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            set.remove(&self.0);
        }
    }
}

/// [`resolve_repo`] off the async worker: it runs a git process per registered project.
pub(super) async fn resolve_blocking(state: &Arc<DaemonState>, sel: RepoSel) -> Result<PathBuf, String> {
    let state = state.clone();
    tokio::task::spawn_blocking(move || resolve_repo(&state, &sel)).await.map_err(|e| e.to_string())?
}

pub(super) fn validate(req: &SubSpawn) -> Result<(String, String), String> {
    validate_shape(req)?;
    // The tier rules are the home's, but a peer's call is not trusted to have applied them.
    crate::daemon::subchats::spawn::resolve_tier(Some(&req.model), Some(&req.effort), req.brief.writes)
}

/// The model, effort and account a visiting sub runs on. A `google` brief names a provider
/// kind and nothing else: this machine maps it to its own first Google account and that
/// account's default model, whatever model the home sent (its tiers mean nothing here), and
/// an account id from a peer is never read (the struct has none).
pub(super) fn launch_for(req: &SubSpawn, accounts: &[crate::accounts::Account]) -> Result<(String, String, Option<String>), String> {
    if req.brief.provider.as_deref() == Some("google") {
        validate_shape(req)?;
        let (model, effort, account_id) = crate::daemon::subchats::spawn::google_default_launch(accounts)?;
        return Ok((model, effort, Some(account_id)));
    }
    let (model, effort) = validate(req)?;
    Ok((model, effort, None))
}

fn validate_shape(req: &SubSpawn) -> Result<(), String> {
    if uuid::Uuid::parse_str(&req.sub_id).is_err() {
        return Err("sub_id is not a session id".to_string());
    }
    if !plain_id(&req.main_id) {
        return Err("main_id is not a chat id".to_string());
    }
    if req.scratch && req.brief.writes {
        return Err("a sub that edits files needs a project here, so it cannot run in a scratch folder".to_string());
    }
    if req.copy && (!req.scratch || !git_sync::is_commit_id(&req.base) || req.bundle.as_deref().is_none_or(str::is_empty)) {
        return Err("a copy of a project comes with scratch, base and bundle".to_string());
    }
    if req.brief.gate {
        return Err("A gate sub always runs on the machine its main chat is on: it pushes from that checkout.".to_string());
    }
    if req.first_message.trim().is_empty() || req.first_message.len() > MAX_FIRST_MESSAGE {
        return Err("first_message must be the sub's brief, not empty and not over 200000 bytes".to_string());
    }
    if req.name.len() > MAX_NAME {
        return Err("name is too long".to_string());
    }
    if req.brief.writes {
        if !git_sync::is_commit_id(&req.base) {
            return Err("a writing sub needs base, the full id of the commit its tree starts from".to_string());
        }
        if !plain_ref_name(&req.target) {
            return Err("a writing sub needs target, the name of the branch its commits merge into on its main chat's machine".to_string());
        }
    }
    Ok(())
}

/// What is made on disk for a spawn, so a failure later can take it back.
pub(super) struct Made {
    repo: PathBuf,
    sub_id: String,
    /// The commit the tree starts at, which is also the tip of its branch until the
    /// sub commits: nothing has run in the tree when a spawn is taken back.
    base: String,
    import_ref: Option<String>,
    tree: Option<crate::daemon::subchats::WorktreeInfo>,
}

impl Made {
    pub(super) fn undo(self) {
        if let Some(info) = &self.tree {
            // Not `worktree::discard`: it checks the branch against the HOME's target
            // name, which is no branch of this clone, so it would call the fresh
            // branch unmerged and keep the tree. The scratch ref at the base is the
            // target the tree is measured against, as for a landed sub.
            if !worktree::remove_landed(&self.sub_id, info, &self.base) {
                log::warn!("subchats: could not take back the worktree {} of the refused sub {}", info.path, self.sub_id);
            }
        }
        if let Some(name) = &self.import_ref {
            git_sync::delete_ref(&self.repo, name);
        }
    }
}

pub(super) async fn spawn(state: &Arc<DaemonState>, start: &Starter, ctx: &ConnectionContext, req: SubSpawn) -> Result<Value, RpcError> {
    let from = peer_of(ctx, "sub_spawn")?;
    let (model, effort, account_id) = launch_for(&req, &crate::accounts::load_registry()).map_err(RpcError::invalid_params)?;
    // The home's main chat is never a chat of this machine: a peer that names one of
    // ours would make its sub part of that chat's family (its cap, its wakes, its sends).
    if state.registry.get(&req.main_id).is_some() {
        return Err(RpcError::invalid_params("main_id names a chat on this machine, not on the machine that sent the call"));
    }
    if serde_json::to_string(&req.brief).map_or(true, |b| b.len() > MAX_BRIEF_BYTES) {
        return Err(RpcError::invalid_params("the brief is over 100000 bytes"));
    }
    let Some(_in_flight) = InFlight::claim(&req.sub_id) else {
        return Err(RpcError::invalid_params(format!("{} is already being spawned", req.sub_id)));
    };
    if state.registry.get(&req.sub_id).is_some() || crate::sessions::chat_config::get(&req.sub_id).is_some() {
        return Err(RpcError::invalid_params(format!("{} already exists on this machine", req.sub_id)));
    }
    // A scratch sub names no project: its folder is made below, once the start cap has passed.
    let repo = if req.scratch { None } else { Some(resolve_blocking(state, req.repo).await.map_err(RpcError::invalid_params)?) };
    // A rolling cap on chats started by chats, like a local `spawn_chat`: a loop on
    // the other machine must not start subs here without end.
    // Every sub here is registered as a held row and started by `held::launch_claimed`,
    // which counts the start, so counting it here as well would spend two slots.
    if let Err(refused) = crate::daemon::spawn_rate::check("sub_spawn", true) {
        return Err(RpcError::invalid_params(refused.text));
    }
    let repo = match repo {
        Some(repo) => repo,
        None => {
            // The free-space read lists every disk, which can block.
            let sub_id = req.sub_id.clone();
            tokio::task::spawn_blocking(move || super::super::scratch::create(&sub_id))
                .await
                .map_err(|e| RpcError::invalid_params(format!("scratch folder task failed: {e}")))?
                .map_err(RpcError::invalid_params)?
        }
    };
    // A test sub works in the copy of the project, inside its scratch folder.
    let repo = if req.copy {
        let (tree, sub_id, base) = (super::super::scratch::tree_in(&repo), req.sub_id.clone(), req.base.clone());
        let text = req.bundle.clone().unwrap_or_default();
        let unpacked = tokio::task::spawn_blocking(move || super::super::snapshot::unpack(&tree, &sub_id, &git_sync::decode(&text)?, &base).map(|()| tree))
            .await
            .map_err(|e| e.to_string())
            .and_then(|r| r);
        match unpacked {
            Ok(tree) => tree,
            Err(e) => {
                super::super::scratch::remove(&req.sub_id);
                return Err(RpcError::invalid_params(e));
            }
        }
    } else {
        repo
    };
    let job = TreeJob {
        repo: repo.clone(),
        sub_id: req.sub_id.clone(),
        writes: req.brief.writes,
        base: req.base.clone(),
        target: req.target.clone(),
        bundle: req.bundle.clone().filter(|_| !req.copy),
    };
    let (made, prepared) = tokio::task::spawn_blocking(move || make_tree(job))
        .await
        .map_err(|e| RpcError::internal(e.to_string()))?
        .map_err(RpcError::invalid_params)?;
    let cwd = prepared.as_ref().map(|p| PathBuf::from(&p.info.cwd)).unwrap_or_else(|| repo.clone());

    let mut brief = req.brief;
    brief.parent = req.main_id.clone();
    brief.home = Some(HomeRef { machine_id: from.clone(), main_id: req.main_id.clone() });
    brief.worktree_at = prepared.as_ref().map(|p| p.info.clone());
    brief.git_head_at_spawn = None;
    brief.upstream_at_spawn = None;
    let mut first_message = req.first_message;
    if let Some(p) = &prepared {
        first_message.push_str(&worktree::first_message_note(p));
    }
    if req.copy {
        first_message.push_str(&super::super::snapshot::first_message_note(&cwd));
    } else if req.scratch {
        first_message.push_str(&super::super::scratch::first_message_note(&cwd));
    }
    // A sub that waits on its home (an `after` chain) says what for; the names are the
    // home's words, kept short and on one line.
    let reason = match (req.hold, brief.after.as_deref().map(str::trim).filter(|a| !a.is_empty())) {
        (true, Some(after)) => format!("{}{}", held::WAITING_ON_HOME, crate::util::text::flat_clip(&after.replace('\n', ", "), 120)),
        _ if prepared.is_some() => worktree::SETUP_TEXT.to_string(),
        _ => "starting".to_string(),
    };
    let mut plan = SubPlan::visiting(req.main_id.clone(), brief, first_message.clone(), model.clone(), effort.clone());
    let spec = held::LaunchSpec { cwd, model, effort, account_id, first_message };
    let name = Some(req.name.trim()).filter(|n| !n.is_empty());
    let registered = held::register_held_row(
        state,
        &req.main_id,
        name,
        &crate::sessions::chat_config::ChatConfig::default(),
        spec,
        &mut plan,
        req.sub_id.clone(),
        reason,
        None,
    );
    if let Err(e) = registered {
        // The row and brief may exist already (the failure can be the hold's store). The
        // tree is taken by `made.undo()` below, so the row is only ended here: ending it
        // through `end_sub` would start a second remover on the same folder.
        if state.registry.get(&req.sub_id).is_some() {
            held::release(state, &req.sub_id);
            state.registry.mark_ended(&req.sub_id, crate::types::EndReason::Manual, &chrono::Utc::now().to_rfc3339());
            crate::sessions::chat_config::set_subchat(&req.sub_id, None);
        }
        made.undo();
        if req.scratch {
            super::super::scratch::remove(&req.sub_id);
        }
        return Err(RpcError::invalid_params(e));
    }
    // So `peer_scope` lets the home drive it, as for any chat a peer starts.
    crate::sessions::chat_config::set_started_by_machine(&req.sub_id, &from);
    if !req.hold {
        start(state, &req.sub_id);
    }
    log::info!("subchats: sub {} from {from} registered on {}{}{}", req.sub_id, repo.display(), if req.scratch { " (scratch)" } else { "" }, if req.hold { " (held)" } else { "" });
    let mut out = json!({ "ok": true, "session_id": req.sub_id, "held": req.hold });
    if req.scratch {
        out["scratch"] = json!(true);
    }
    if let Some(p) = &prepared {
        out["branch"] = json!(p.info.branch);
    }
    Ok(out)
}

pub(super) struct TreeJob {
    pub(super) repo: PathBuf,
    pub(super) sub_id: String,
    pub(super) writes: bool,
    pub(super) base: String,
    pub(super) target: String,
    pub(super) bundle: Option<String>,
}

/// Everything a writing sub needs on disk: the base commit in this clone (imported
/// from the bundle, or pinned when this clone already has it) under
/// `refs/cc-sub/<id>/target` and the worktree at it. A read-only sub needs none.
pub(super) fn make_tree(job: TreeJob) -> Result<(Made, Option<worktree::Prepared>), String> {
    let TreeJob { repo, sub_id, writes, base, target, bundle } = job;
    let mut made = Made { repo: repo.clone(), sub_id: sub_id.clone(), base: base.clone(), import_ref: None, tree: None };
    if !writes {
        return Ok((made, None));
    }
    let import_ref = format!("refs/cc-sub/{sub_id}/target");
    match bundle.as_deref().filter(|b| !b.is_empty()) {
        Some(text) => {
            let bytes = git_sync::decode(text)?;
            let head = git_sync::import_bundle(&repo, &bytes, &import_ref)?;
            made.import_ref = Some(import_ref.clone());
            if head != base {
                made.undo();
                return Err("the bundle's head is not the base commit named".to_string());
            }
        }
        None => {
            git_sync::pin_commit(&repo, &import_ref, &base).map_err(|e| {
                format!("this clone does not have the commit {} and was sent none: {e}. Fetch the project on this machine first.", &base[..12.min(base.len())])
            })?;
            made.import_ref = Some(import_ref);
        }
    }
    match worktree::prepare_at(&repo, &sub_id, &base, &target) {
        Ok(worktree::Prepare::Ready(p)) => {
            made.tree = Some(p.info.clone());
            Ok((made, Some(p)))
        }
        Ok(worktree::Prepare::Unusable(why)) => {
            made.undo();
            Err(format!("A writing sub needs its own worktree on this machine, and this folder cannot have one: {why}"))
        }
        Err(e) => {
            made.undo();
            Err(e)
        }
    }
}
