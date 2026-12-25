// Add-account wizard modal (multi-account milestone 01 frontend).
// Create -> CLI login (a /login terminal, spawned on demand; only a check when
// the profile dir already holds credentials) -> Finalize. Plan limits are read
// through Claude Code's own login, so there is no claude.ai browser step.
// Drives the backend IPC in src-tauri/src/ipc/accounts/wizard.rs:
// add_account_create -> optional add_account_start_cli_login + poll
// add_account_check_login -> add_account_finalize, with add_account_cancel on
// any bail-out. See docs/multi-account/01-account-identity.md.
//
// `openAddAccountWizard` itself is a thin orchestrator: create a `WizardCtx`
// (state + overlay + resolve), wire it up, and hand rendering off to the rest
// of this file's module-level functions - all keyed off that ctx rather than
// closing over locals inside one giant function. The per-step render + DOM
// wiring pairs live in add-account-wizard-steps.ts (one pair per wizard
// step, keyed off `state` the same way).

import { escapeHtml } from "../../../../shared/escape-html";
import { api } from "../../../../shared/api";
import type { Account } from "../../../../shared/api";
import { askConfirm } from "../../../../shared/confirm";
import { registerOverlayBack } from "../../../../shared/back-button";
import "./add-account-wizard.css";
import {
  ICON_POOL,
  COLOUR_POOL,
  LOGIN_POLL_INTERVAL_MS,
  pickAvailableIcon,
  prefillLabel,
  isLoginTimedOut,
  describeLoginOutcome,
} from "./wizard-logic";
import {
  renderCreateStep,
  renderLoginStep,
  renderFinalizeStep,
  wireCreateStep,
  wireLoginStep,
  wireFinalizeStep,
  type Step,
  type WizardState,
  type WizardCallbacks,
} from "./add-account-wizard-steps";
import { visibleInterval } from "../../../../shared/visible-interval";

/** The name, icon and colour the Add account modal already took. With one the
 * wizard skips its own name step and pickers: it creates the profile at once
 * and saves the account the moment the login is verified. */
export interface WizardPreset {
  label: string;
  icon: string;
  colour: string;
}

/** Everything one wizard run needs, in place of the pile of closure locals
 * the pre-split version carried. `onKey` is filled in right after
 * construction (it needs to close over `ctx` itself to call `requestClose`). */
interface WizardCtx {
  state: WizardState;
  overlay: HTMLDivElement;
  usedIcons: string[];
  preset: WizardPreset | null;
  resolve: (result: Account | null) => void;
  onKey: (e: KeyboardEvent) => void;
  /** Disposer for the back-button.ts overlay-stack registration (phone
   * hardware-back). Filled in right after construction alongside `onKey`. */
  disposeBack: () => void;
}

function createInitialState(): WizardState {
  return {
    step: "create",
    busy: false,
    error: null,

    nameInput: "",

    sessionId: null,
    adoptedExisting: false,
    existingIdentity: null,
    hasCredentials: false,
    configDir: "",

    verifiedIdentity: null,

    terminalTitle: null,
    misdirected: null,
    credentialsNoProfile: false,
    manualCheckPending: false,
    pollTimer: null,
    loginStartedAt: 0,
    elapsedMs: 0,
    loginFailure: null,

    label: "",
    icon: "",
    colour: COLOUR_POOL[0]!,
  };
}

function stopPolling(ctx: WizardCtx): void {
  if (ctx.state.pollTimer !== null) {
    ctx.state.pollTimer();
    ctx.state.pollTimer = null;
  }
}

async function cancelSession(ctx: WizardCtx): Promise<void> {
  if (!ctx.state.sessionId) return;
  try { await api.addAccountCancel(ctx.state.sessionId); }
  catch (e) { console.error("[add-account-wizard] cancel failed", e); }
}

function close(ctx: WizardCtx, result: Account | null): void {
  stopPolling(ctx);
  ctx.disposeBack();
  ctx.overlay.remove();
  document.removeEventListener("keydown", ctx.onKey);
  ctx.resolve(result);
}

/** Close via X / Escape. Past step 1 there is real progress (a profile dir,
 * possibly a login) - confirm before discarding it. */
function requestClose(ctx: WizardCtx): void {
  void (async () => {
    if (ctx.state.step !== "create") {
      const ok = await askConfirm(
        "Discard this account setup?\nProgress so far (logins included) will be thrown away.",
        { confirmLabel: "Discard", cancelLabel: "Keep going" },
      );
      if (!ok) return;
    }
    stopPolling(ctx);
    void cancelSession(ctx).then(() => close(ctx, null));
  })();
}

function stepNumber(s: Step): number {
  return { create: 1, login: 2, finalize: 3 }[s];
}

function stepsHtml(state: WizardState): string {
  const order: { key: Step; label: string }[] = [
    { key: "create", label: "Create" },
    { key: "login", label: "CLI login" },
    { key: "finalize", label: "Finalize" },
  ];
  const curNum = stepNumber(state.step);
  return order
    .map((o, i) => {
      const n = stepNumber(o.key);
      // The CLI step gets skipped entirely when credentials already exist -
      // render it as done once we're past it either way.
      const cls = n < curNum ? "done" : n === curNum ? "cur" : "";
      const inner = n < curNum ? `<i class="ph ph-check"></i>` : String(i + 1);
      const line = i < order.length - 1 ? `<span class="line"></span>` : "";
      return `<span class="st ${cls}"><span class="n">${inner}</span> ${escapeHtml(o.label)}</span>${line}`;
    })
    .join("");
}

function bodyHtml(state: WizardState): string {
  switch (state.step) {
    case "create": return renderCreateStep(state);
    case "login": return renderLoginStep(state);
    case "finalize": return renderFinalizeStep(state);
  }
}

function buildCallbacks(ctx: WizardCtx): WizardCallbacks {
  return {
    render: () => render(ctx),
    onCreate: () => void doCreate(ctx),
    onCheckNow: () => {
      ctx.state.manualCheckPending = true;
      void pollLogin(ctx);
    },
    onOpenTerminal: () => void openTerminal(ctx),
    onFinalize: () => void doFinalize(ctx),
  };
}

function render(ctx: WizardCtx): void {
  ctx.overlay.innerHTML = `
    <div class="wizard" role="dialog" aria-modal="true" aria-label="Add a Claude account">
      <div class="wz-head">
        <div class="wz-head-row">
          <div class="t">Add a Claude account</div>
          <button class="icon-btn-sq wz-close" id="aaw-close-btn" title="Close" aria-label="Close"><i class="ph ph-x"></i></button>
        </div>
        <div class="wz-steps">${stepsHtml(ctx.state)}</div>
      </div>
      <div class="wz-body">${bodyHtml(ctx.state)}</div>
    </div>
  `;
  attach(ctx);
}

function attach(ctx: WizardCtx): void {
  ctx.overlay.querySelector<HTMLButtonElement>("#aaw-close-btn")?.addEventListener("click", () => requestClose(ctx));

  const callbacks = buildCallbacks(ctx);
  switch (ctx.state.step) {
    case "create": wireCreateStep(ctx.overlay, ctx.state, callbacks); break;
    case "login": wireLoginStep(ctx.overlay, ctx.state, callbacks); break;
    case "finalize": wireFinalizeStep(ctx.overlay, ctx.state, callbacks); break;
  }
}

async function doCreate(ctx: WizardCtx): Promise<void> {
  const { state } = ctx;
  state.busy = true;
  state.error = null;
  render(ctx);
  try {
    const session = await api.addAccountCreate(state.nameInput.trim(), null);
    state.sessionId = session.session_id;
    state.adoptedExisting = session.adopted_existing;
    state.existingIdentity = session.existing_identity;
    state.hasCredentials = session.has_credentials;
    state.configDir = String(session.config_dir);
    state.busy = false;
    if (state.hasCredentials) {
      // The folder already holds a login: no terminal, just check it.
      state.step = "login";
      startPolling(ctx);
    } else {
      await gotoCliLogin(ctx);
    }
  } catch (e) {
    state.busy = false;
    state.error = e instanceof Error ? e.message : String(e);
    render(ctx);
  }
}

/** The login step's own button: (re)opens a /login terminal for this profile.
 * It is the way out of "credentials exist but no account is recorded", which
 * only a /login writes, and a fresh login clock replaces the old timeout. */
async function openTerminal(ctx: WizardCtx): Promise<void> {
  const { state } = ctx;
  if (!state.sessionId) return;
  try {
    state.terminalTitle = await api.addAccountStartCliLogin(state.sessionId);
  } catch (e) {
    stopPolling(ctx);
    state.loginFailure = { kind: "timeout", message: e instanceof Error ? e.message : String(e) };
    render(ctx);
    return;
  }
  state.credentialsNoProfile = false;
  state.manualCheckPending = false;
  state.loginStartedAt = Date.now();
  state.elapsedMs = 0;
  render(ctx);
}

async function gotoCliLogin(ctx: WizardCtx): Promise<void> {
  const { state } = ctx;
  if (!state.sessionId) return;
  state.step = "login";
  state.loginFailure = null;
  try {
    state.terminalTitle = await api.addAccountStartCliLogin(state.sessionId);
  } catch (e) {
    state.loginFailure = { kind: "timeout", message: e instanceof Error ? e.message : String(e) };
    render(ctx);
    return;
  }
  startPolling(ctx);
}

function startPolling(ctx: WizardCtx): void {
  const { state } = ctx;
  state.loginStartedAt = Date.now();
  state.elapsedMs = 0;
  state.loginFailure = null;
  render(ctx);
  state.pollTimer = visibleInterval(() => void pollLogin(ctx), LOGIN_POLL_INTERVAL_MS);
  void pollLogin(ctx);
}

async function pollLogin(ctx: WizardCtx): Promise<void> {
  const { state } = ctx;
  if (!state.sessionId) return;
  state.elapsedMs = Date.now() - state.loginStartedAt;
  // No timeout while the "open a /login terminal" escape hatch is the way
  // forward (credentialsNoProfile) - timing out would replace it with a
  // dead-end failure card.
  if (!state.credentialsNoProfile && isLoginTimedOut(state.elapsedMs)) {
    stopPolling(ctx);
    state.loginFailure = { kind: "timeout", message: "Timed out waiting for /login (5 min). Close and try again." };
    render(ctx);
    return;
  }
  try {
    const outcome = await api.addAccountCheckLogin(state.sessionId);
    const view = describeLoginOutcome(outcome);
    if (view.kind === "pending") {
      state.misdirected = view.misdirected;
      state.credentialsNoProfile = view.credentialsNoProfile;
      render(ctx);
      return;
    }
    stopPolling(ctx);
    if (view.kind === "ready") {
      state.verifiedIdentity = view.identity;
      state.step = "finalize";
      seedFinalizeDefaults(ctx);
      // Picked in the Add account modal already: save straight away. A failed save
      // stays on the finalize step, whose pickers show the preset and the error.
      if (ctx.preset) void doFinalize(ctx);
      else render(ctx);
    } else {
      state.loginFailure = { kind: view.kind, message: view.message };
      render(ctx);
    }
  } catch (e) {
    stopPolling(ctx);
    state.loginFailure = { kind: "timeout", message: e instanceof Error ? e.message : String(e) };
    render(ctx);
  }
}

function seedFinalizeDefaults(ctx: WizardCtx): void {
  const { state } = ctx;
  // The account name was already given on step 1 - no second name field on
  // finalize. prefillLabel(identity) only backstops the (unreachable in
  // practice) empty case.
  if (!state.label) state.label = state.nameInput.trim() || (state.verifiedIdentity ? prefillLabel(state.verifiedIdentity) : "");
  if (!state.icon) state.icon = pickAvailableIcon(ICON_POOL, ctx.usedIcons);
  if (!state.colour) state.colour = COLOUR_POOL[0]!;
}

async function doFinalize(ctx: WizardCtx): Promise<void> {
  const { state } = ctx;
  // Two login checks in flight can both read "ready" and each auto-save a preset.
  if (!state.sessionId || state.busy) return;
  state.busy = true;
  state.error = null;
  render(ctx);
  try {
    const account = await api.addAccountFinalize(state.sessionId, state.label.trim(), state.colour, state.icon);
    close(ctx, account);
  } catch (e) {
    state.busy = false;
    state.error = e instanceof Error ? e.message : String(e);
    render(ctx);
  }
}

/**
 * Opens the add-account wizard. `existingAccounts` is used only to steer the
 * icon auto-pick away from icons already in use; `preset` is what the Add
 * account modal already took. Resolves with the newly created `Account` on
 * success, or `null` if the user cancels/closes.
 */
export function openAddAccountWizard(existingAccounts: Account[], preset: WizardPreset | null = null): Promise<Account | null> {
  const usedIcons = existingAccounts.map((a) => a.icon);

  return new Promise<Account | null>((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "aaw-overlay";

    const ctx: WizardCtx = {
      state: createInitialState(),
      overlay,
      usedIcons,
      preset,
      resolve,
      onKey: () => {},
      disposeBack: () => {},
    };
    ctx.onKey = (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        requestClose(ctx);
      }
    };

    // Deliberately NO overlay-click dismiss: a stray click must never nuke a
    // half-done account setup. The X (and Escape) is the only way out, and it
    // confirms first past step 1. Phone hardware-back goes through the same
    // door: register with the back-button.ts overlay stack so back triggers
    // requestClose() too (same confirm-before-abandon rule past step 1).
    document.addEventListener("keydown", ctx.onKey);
    ctx.disposeBack = registerOverlayBack(() => {
      requestClose(ctx);
      return true;
    });

    if (preset) {
      ctx.state.nameInput = preset.label;
      ctx.state.icon = preset.icon;
      ctx.state.colour = preset.colour;
    }
    document.body.appendChild(overlay);
    render(ctx);
    // The name was given in the modal, so the create step runs on its own; a refusal
    // (a name already taken) leaves it on screen with the error and the name to fix.
    if (preset) void doCreate(ctx);
  });
}
