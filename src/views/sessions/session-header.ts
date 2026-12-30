import { escapeHtml } from "../../shared/escape-html";
import { typeSwap } from "../../shared/title-typewriter";
import { chatModelLabel } from "../../shared/model-name";
import { hydrateProjectTechIcons, renderGroupFace } from "../../shared/projects";
import { groupOfMainChat, isProjectMainChat, movingTo, onProjectMainChatsChange } from "./project-main-chats";
import { state } from "./state";
import { getCachedAccount, listCachedAccounts, setCachedAccounts } from "../../shared/accounts-cache";
import { headerAccountChipHtml } from "./header-account-chip";
import { isCodexAccount, isHarnessAccount } from "../../shared/account-chip";
import { chatListIconHtml } from "./chat-kind-glyph";
import { chatSlotOf } from "./chats-by-project-model";
import { hasChatName, projectName, sessionSubtitle } from "./sessions-helpers";
import { syncJarvisVoiceNote } from "../../shared/mobile/voice-note-button";
import type { Instance } from "../../types/ipc.generated";

/** The mark in the header's round slot: the icon the project lists give this chat (its type icon while it works, a
 *  state icon otherwise), and a chat the lists leave out draws its type icon. */
export function headerIconHtml(sess: Instance | undefined, sessionId: string | null, name: string): string {
  return chatListIconHtml(sess ? chatSlotOf(sess, state.sessions) : null, sessionId, name, !!sess?.subchat_of);
}

// Phone effort label: 3-4 letters because the header row has no room for the word.
const EFFORT_SHORT: Record<string, string> = { low: "low", medium: "mid", high: "high", xhigh: "xhi", max: "max" };

export interface SessionHeaderBindOpts {
  sessionId: string;
  readOnly: boolean;
  /** The status ring class of the header's avatar; absent leaves the avatar as it is. */
  status?: string;
  cwd?: string | null;
  /** Set only for a session mirrored in from a paired peer machine (multi-
   *  machine federation); undefined/null for every locally-hosted session. */
  machineId?: string | null;
  autoAcceptOn?: boolean;
}

/**
 * The session pane header - avatar and title/meta. A draft is deleted from the
 * view-more menu's "Delete draft", not from here (Joe, 2026-10-23: no quick X).
 * Code mode lives in the chat FAB menu. The per-session more-btn moved to the top-right
 * view-more menu ("This chat" section).
 */
/** The header's project-name click for a started chat. None for a chat
 *  mirrored from a paired machine: its folder is on that machine, which this
 *  daemon's dashboard cannot read. Loaded lazily: the dashboard page imports
 *  the chat-pane modules that build this header. */
export function projectDashboardOpener(sess: { cwd: unknown, project_id?: string | null, machine?: unknown }): (() => void) | null {
  // A chat waiting to move reads as the target project's main chat, so its name opens that one.
  const moving = movingTo(sess as Instance);
  const cwd = moving?.folder ?? (sess.cwd ? String(sess.cwd) : "");
  if (!cwd || sess.machine) return null;
  return () => {
    void import("./project-page").then((m) => m.openProjectPage(cwd, moving?.project_id ?? sess.project_id ?? null));
  };
}

/** A project's face before it is hydrated (`hydrateProjectTechIcons` fills in its icon, else a monogram of `name`). */
export function projectFaceHtml(folder: string | null, name: string, machineId: string | null): string {
  if (!folder) return `<span class="proj-face"><i class="ph ph-folder"></i></span>`;
  const machine = machineId ? ` data-proj-face-machine="${escapeHtml(machineId)}"` : "";
  return `<span class="proj-face" data-proj-face="${escapeHtml(folder)}" data-proj-mono="${escapeHtml(name)}"${machine}><i class="ph ph-folder"></i></span>`;
}

/** What decides which face and name a chat's header draws: empty for a plain chat. */
function placeKey(sess: Instance | undefined): string {
  return sess && isProjectMainChat(sess, state.sessions) ? `main:${movingTo(sess)?.folder ?? ""}` : "";
}

const JARVIS_TITLE = "Jarvis";

/** A chat Claude has not named yet is titled by its project, with no project line beside it:
 *  the "New chat" it would read otherwise says nothing (Joe, 2026-12-26). Once it is named, the
 *  title is the chat's name and the project line is back. `headerEl` is any pane header. */
export function syncHeaderName(headerEl: HTMLElement, sess: Instance, animate = true): void {
  const titleEl = headerEl.querySelector<HTMLElement>(".title");
  if (!titleEl) return;
  // Jarvis's header reads "Jarvis" once: no avatar, no project chip (session-header.css), whatever
  // the chat is named (Joe, 2026-12-27: "the icon and then Jarvis and Jarvis" is not necessary).
  const jarvis = sess.jarvis === true;
  headerEl.classList.toggle("is-jarvis", jarvis);
  syncJarvisVoiceNote(headerEl, jarvis);
  const named = jarvis || hasChatName(sess);
  headerEl.classList.toggle("is-unnamed", !named);
  typeSwap(titleEl, jarvis ? JARVIS_TITLE : named ? sessionSubtitle(sess) : projectName(sess), animate ? {} : { animate: false });
}

export class SessionHeader {
  readonly el: HTMLElement;

  private readonly _wrap: HTMLElement;
  private readonly _titleEl: HTMLElement;
  private readonly _projEl: HTMLElement;
  /** The group main chat's account chip; empty and hidden on every other header. */
  private readonly _acctEl: HTMLElement;
  private _acctHtml = "";
  private _sessionId: string | null = null;
  private readonly _provEl: HTMLElement;
  private readonly _cfgModelEl: HTMLElement;
  private readonly _cfgModelTextEl: HTMLElement;
  private readonly _cfgSepEl: HTMLElement;
  private readonly _cfgEffortFullEl: HTMLElement;
  private readonly _cfgEffortShortEl: HTMLElement;
  private readonly _cfgEffortEl: HTMLElement;
  /** The project's own name (the constructor's meta, or the last `setMeta`), kept while a group's name stands in its place. */
  private _projName = "";
  private _stopFollow: (() => void) | null = null;
  private _bound: SessionHeaderBindOpts | null = null;
  private _placeKey = "";

  private _onProjectClick: (() => void) | null = null;
  /** Opens the statusbar's model / effort slider popover on the header's own
   *  text. The statusbar owns both popovers and the commit path, so the header
   *  only hands it which one and where to anchor. */
  onConfigClick: ((which: "model" | "effort", anchor: HTMLElement) => void) | null = null;

  /** `unnamed` is a header whose title already is the project (a draft): the project line stays hidden. */
  constructor(opts: { title: string; meta: string; unnamed?: boolean }) {
    const el = document.createElement("header");
    el.className = opts.unnamed ? "session-header is-unnamed" : "session-header";
    // The two slots stay empty on desktop; mobile-header-merge.ts relocates the
    // live back / overflow buttons into them so the phone shows one band rather
    // than a near-empty .view-header stacked above this one.
    el.innerHTML = [
      `<span class="session-header-lead"></span>`,
      `<span class="session-header-avatar-wrap">`,
      `  <div class="session-header-avatar">?</div>`,
      `</span>`,
      `<div class="session-header-text">`,
      `  <span class="title">${escapeHtml(opts.title)}</span>`,
      `  <span class="meta">`,
      `    <span class="meta-proj">${escapeHtml(opts.meta)}</span>`,
      `    <span class="meta-acct" hidden></span>`,
      // The phone's provider mark of a Google chat; desktop shows it on the statusline's model chip.
      `    <i class="meta-prov ph ph-google-logo" title="Google model" hidden></i>`,
      `    <span class="meta-cfg">`,
      // The phone's words; desktop hides them and shows the statusline's model and effort chip.
      `      <span class="meta-cfg-model"><span class="meta-cfg-model-text"></span></span>`,
      `      <span class="meta-cfg-sep" hidden>·</span>`,
      `      <span class="meta-cfg-effort"><span class="meta-cfg-effort-full"></span><span class="meta-cfg-effort-short"></span></span>`,
      `    </span>`,
      `  </span>`,
      `</div>`,
      `<span class="session-header-trail"></span>`,
    ].join("");

    this.el = el;
    this._wrap = el.querySelector(".session-header-avatar-wrap")!;
    this._titleEl = el.querySelector(".title")!;
    this._projEl = el.querySelector(".meta-proj")!;
    this._projName = opts.meta;
    this._acctEl = el.querySelector(".meta-acct")!;
    this._provEl = el.querySelector(".meta-prov")!;
    this._cfgModelEl = el.querySelector(".meta-cfg-model")!;
    this._cfgModelTextEl = el.querySelector(".meta-cfg-model-text")!;
    this._cfgSepEl = el.querySelector(".meta-cfg-sep")!;
    this._cfgEffortFullEl = el.querySelector(".meta-cfg-effort-full")!;
    this._cfgEffortShortEl = el.querySelector(".meta-cfg-effort-short")!;
    this._cfgEffortEl = el.querySelector(".meta-cfg-effort")!;

    // Delegated on the header element, so repainted children need no new listener.
    el.addEventListener("click", (e) => {
      if (this._onProjectClick && (e.target as Element).closest(".meta-proj")) {
        this._onProjectClick();
        return;
      }
      const cfg = (e.target as Element).closest<HTMLElement>(".meta-cfg-btn");
      if (cfg) {
        // Same stop as the statusline chips: the popover shell closes on a
        // document-level click, which would fight the toggle below.
        e.stopPropagation();
        this.onConfigClick?.(cfg === this._cfgModelEl ? "model" : "effort", cfg);
        return;
      }
    });

    el.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      if (this._onProjectClick && (e.target as Element).closest(".meta-proj")) {
        e.preventDefault();
        this._onProjectClick();
        return;
      }
      const cfg = (e.target as Element).closest<HTMLElement>(".meta-cfg-btn");
      if (!cfg) return;
      e.preventDefault();
      this.onConfigClick?.(cfg === this._cfgModelEl ? "model" : "effort", cfg);
    });
  }

  /** Left of the avatar: the header's one back arrow, a level up (subchat-view.ts). On Jarvis the phone app's voice note button (mobile/voice-note-button.ts), else empty. */
  get leadSlot(): HTMLElement { return this.el.querySelector<HTMLElement>(".session-header-lead")!; }

  /** Right end of the header: the sub count on a main chat. The phone's live ⋮
   *  joins it. On desktop it is hidden only while the dashboard is drawn (the dashboard lists the subs
   *  itself); in Messages view the count stays as the way into the sub list. */
  get trailSlot(): HTMLElement { return this.el.querySelector<HTMLElement>(".session-header-trail")!; }

  /** Sets the title outright. Goes through the typewriter module so a swap still
   *  typing on this element is cancelled instead of painting over the new text. */
  setTitle(text: string): void { typeSwap(this._titleEl, text, { animate: false }); }

  /** Fades the title and project line in again. A draft calls it as it becomes
   *  its chat, so the project name it opened on hands over to the chat's name. */
  playTextSwap(): void {
    this.el.classList.remove("is-swapping");
    // Restarts the animation if a swap is still running.
    void this.el.offsetWidth;
    this.el.classList.add("is-swapping");
    this._titleEl.addEventListener("animationend", () => this.el.classList.remove("is-swapping"), { once: true });
  }
  setMeta(text: string): void {
    this._projName = text;
    // A group's name stays on screen while the group's face is up; the project name waits behind it.
    if (!this.el.classList.contains("is-group-main")) this._projEl.textContent = text;
  }

  /** Makes the project name a button (opens the project's dashboard page). A
   *  draft leaves it plain: its pane already shows that dashboard. */
  set onProjectClick(fn: (() => void) | null) {
    this._onProjectClick = fn;
    this._projEl.classList.toggle("is-link", !!fn);
    if (fn) {
      this._projEl.setAttribute("role", "button");
      this._projEl.tabIndex = 0;
      this._projEl.title = "Project dashboard (Ctrl+Shift+D)";
    } else {
      this._projEl.removeAttribute("role");
      this._projEl.removeAttribute("tabindex");
      this._projEl.removeAttribute("title");
    }
  }

  /** Model and effort at the far right of the phone's header, as words, each its
   *  own hit target opening the statusbar's slider popover: the model name and a
   *  3-4 letter effort word. The spans are
   *  built once in the constructor and only ever have their text swapped: the
   *  statusbar re-emits config on every render, and replacing the nodes would
   *  detach a popover the user still has open. */
  setConfig(model: string | null, effort: string, effortEditable = true): void {
    // chatModelLabel keeps a foreign endpoint id verbatim ("k3.1-pro");
    // modelLabel would pretty-print it into "K3.1.pro".
    const modelText = model ? chatModelLabel(model) : "";
    this._cfgModelTextEl.textContent = modelText;
    this._cfgModelEl.hidden = !modelText;
    this.setConfigPart(this._cfgModelEl, !!modelText, `${modelText}: change model`, modelText);
    this._cfgEffortFullEl.textContent = effort;
    this._cfgEffortShortEl.textContent = EFFORT_SHORT[effort] ?? effort;
    this._cfgEffortEl.hidden = !effort;
    this._cfgEffortEl.dataset.effort = effort;
    this.setConfigPart(this._cfgEffortEl, !!effort && effortEditable, `Effort ${effort}: change effort`, effort ? `Effort ${effort}` : "");
    this._cfgSepEl.hidden = !(modelText && effort);
  }

  /** Shows the provider's mark (Google's or OpenAI's) beside the project name (phone only, via CSS) while the chat runs on a harness account. */
  setProvider(accountId: string | null): void {
    const account = getCachedAccount(accountId);
    const codex = isCodexAccount(account);
    this._provEl.hidden = !isHarnessAccount(account);
    this._provEl.classList.toggle("ph-open-ai-logo", codex);
    this._provEl.classList.toggle("ph-google-logo", !codex);
    this._provEl.title = codex ? "ChatGPT model" : "Google model";
  }

  private setConfigPart(el: HTMLElement, clickable: boolean, title: string, lockedTitle: string): void {
    el.classList.toggle("meta-cfg-btn", clickable);
    el.title = clickable ? title : lockedTitle;
    if (clickable) {
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
    } else {
      el.removeAttribute("role");
      el.removeAttribute("tabindex");
    }
  }

  /** The round slot left of the title: the chat type icon alone, centred inside the status ring.
   *  No mark rides its corner; the project is the header's own text. A header with no chat yet
   *  (a draft) draws a plain bubble. */
  setAvatar(status: string): void {
    const sess = this._sessionId ? state.sessions.find((s) => s.session_id === this._sessionId) : undefined;
    const name = sess ? sessionSubtitle(sess) : this._sessionId ? this._titleEl.textContent ?? "" : "";
    this._wrap.innerHTML = `<div class="session-header-avatar ${escapeHtml(status)}">${headerIconHtml(sess, this._sessionId, name)}</div>`;
  }

  /** A project's main chat is the project itself: the chat heads draw it as the project's face,
   *  and its name would only say "main chat of <project>", so the header
   *  shows the project's face and name and nothing else. The title stays in the DOM, hidden
   *  (session-header.css), so the title updates that run on every chat still have a target. */
  private showAsProjectMain(cwd: string | null, machineId: string | null, groupName: string | null = null): void {
    this.el.classList.add("is-project-main");
    // `_projName` holds the project's own name, so a deleted group can put it back.
    this.el.classList.toggle("is-group-main", !!groupName);
    this.paintAccount(groupName ? this._sessionId : null);
    if (groupName) {
      // A group's main chat: the group's mark and name stand where the home repo's would. No
      // "group" tag, repo count or "runs in <repo>" line: the heads and the git chip say the rest.
      this._projEl.textContent = groupName;
      this._wrap.innerHTML = `<span class="session-header-project-face" aria-hidden="true">${renderGroupFace({ path: cwd }, { machineId, className: "is-group" })}</span>`;
      // A group list that arrives late repaints this face after the pane was hydrated.
      void hydrateProjectTechIcons(this._wrap);
      return;
    }
    const sess = state.sessions.find((s) => s.session_id === this._sessionId);
    const moving = sess ? movingTo(sess) : null;
    const name = moving?.project_name ?? this._projName;
    const folder = moving?.folder ?? cwd;
    this._projEl.textContent = name;
    this._wrap.innerHTML = `<span class="session-header-project-face" aria-hidden="true">${projectFaceHtml(folder, name, machineId)}</span>`;
    // A repaint after the pane was hydrated (the pointers or groups re-read) swaps in a fresh
    // folder placeholder that nothing else would fill, so the face asks for its own icon.
    void hydrateProjectTechIcons(this._wrap);
  }

  /** A group main chat's header names the account its turns bill, so it is always on screen
   *  (Joe, 2026-11-30: "you're not showing me my payment account"). Painted for any number of
   *  accounts; session-header.css hides it while the statusline names the account too. */
  private paintAccount(sessionId: string | null): void {
    const sess = sessionId ? state.sessions.find((s) => s.session_id === sessionId) : undefined;
    const html = headerAccountChipHtml(sess ? getCachedAccount(sess.account_id ?? null) : null);
    // Rewritten only on change: a new node would replay the chip's fade on every pointer repaint.
    if (html !== this._acctHtml) this._acctEl.innerHTML = this._acctHtml = html;
    this._acctEl.hidden = !html;
    // A cold boot opens the chat before anything has loaded the accounts; fetch them once and repaint.
    if (sess && !html && sess.account_id && listCachedAccounts().length === 0) {
      void import("../../shared/api").then(async ({ api }) => {
        setCachedAccounts(await api.listAccounts());
        if (this.el.classList.contains("is-group-main") && this._sessionId === sessionId) this.paintAccount(sessionId);
      }).catch((err) => console.warn("[session-header] account list failed", err));
    }
  }

  /** The group list can arrive after the header bound (a cold boot) or change under an open chat,
   *  so a project's main chat header re-decides group or project face whenever the pointers or
   *  groups repaint. The header is rebuilt per session: it unsubscribes once it is out of the page. */
  private followGroup(sessionId: string, cwd: string | null, machineId: string | null): void {
    this._stopFollow?.();
    let wasConnected = this.el.isConnected;
    const stop = onProjectMainChatsChange(() => {
      // A header bound but not yet inserted waits; one that was in the page and left is done.
      if (!this.el.isConnected) { if (wasConnected) stop(); return; }
      wasConnected = true;
      const sess = state.sessions.find((s) => s.session_id === sessionId);
      if (!sess) return;
      if (!isProjectMainChat(sess, state.sessions)) {
        // No longer the project's main chat: never keep the group's face on it.
        if (this.el.classList.contains("is-group-main")) this.showAsProjectMain(cwd, machineId, null);
        stop();
        return;
      }
      this.showAsProjectMain(cwd, machineId, groupOfMainChat(sess, state.sessions)?.name ?? null);
    });
    this._stopFollow = stop;
  }

  /**
   * Upgrade from draft to live session.
   * More-btn and changes-btn are in the phone's sheet; nothing to show here.
   */
  bindSession(opts: SessionHeaderBindOpts): void {
    this._sessionId = opts.sessionId;
    this._bound = opts;
    const sess = state.sessions.find((s) => s.session_id === opts.sessionId);
    this._placeKey = placeKey(sess);
    if (sess && isProjectMainChat(sess, state.sessions)) {
      this.showAsProjectMain(opts.cwd ?? null, opts.machineId ?? null, groupOfMainChat(sess, state.sessions)?.name ?? null);
      this.followGroup(opts.sessionId, opts.cwd ?? null, opts.machineId ?? null);
      return;
    }
    if (opts.status !== undefined) this.setAvatar(opts.status);
  }

  /** The open chat became or stopped being a main chat, or its wait to move into another folder
   *  started or ended: face, name and project link follow in place, the pane is not rebuilt. */
  syncPlace(sess: Instance): void {
    if (!this._bound || sess.session_id !== this._sessionId || placeKey(sess) === this._placeKey) return;
    this._stopFollow?.();
    this.el.classList.remove("is-project-main", "is-group-main");
    this._acctEl.hidden = true;
    this._projEl.textContent = this._projName;
    this.onProjectClick = projectDashboardOpener(sess);
    this.bindSession({ ...this._bound, cwd: sess.cwd ? String(sess.cwd) : null, status: this._bound.status ?? "" });
  }

  /**
   * Append a kebab (⋮) button to the header - the Jarvis detached window's
   * only menu affordance (it has no view-level header of its own to hold one,
   * unlike the main window). The caller gates when this is invoked (only for
   * a jarvis-flagged session inside a detached window - see
   * `active-session.ts`'s `selectSession`); this method itself has no opinion
   * on that and will happily add the button to any header.
   */
  addKebabButton(onClick: (btn: HTMLButtonElement) => void): void {
    if (this.el.querySelector(".jarvis-kebab-btn")) return;
    const btn = document.createElement("button");
    btn.className = "icon-btn more-btn jarvis-kebab-btn";
    btn.title = "More options";
    btn.innerHTML = `<i class="ph ph-dots-three-vertical"></i>`;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      onClick(btn);
    });
    this.el.appendChild(btn);
  }
}
