// The mode popup: three cards (Normal, Gaming, Sleep), a one-line warning of what the pick pauses,
// and Details that open into two tabs (the chats that pause, the ones that keep going), each chat with
// its state. Built to
// docs/design/jarvis-dashboard/layout-v8-mode-popup.png; the wording of the one-line warning and the
// split of the chats come from the daemon's `mode_preview`, so the popup never decides who pauses.
//
// A DOM overlay like confirm.ts (never window.confirm): it opens from the command palette's "Mode"
// command or the shortcut, on the desktop and on the phone (`get_mode`, `mode_preview` and `set_mode` are phone rows).
import "./mode-popup.css";
import { html, nothing, render, type TemplateResult } from "lit-html";
import { invoke } from "../ipc";
import { lockInputToHost } from "../modal-input-lock";
import { monogramStyle } from "../monogram";
import {
  MODE_CARDS,
  CHAT_STATES,
  badgeLetter,
  chatsByState,
  pickedOf,
  stateOf,
  stateSummary,
  totalChats,
  type ModePreview,
  type PickableMode,
  type PreviewProject,
  type StoredMode,
} from "./mode-popup-model";

/** Badges drawn in the warning row before the rest fold into "+N". */
const BADGE_ROW_MAX = 4;
/** State icons drawn on a project line before "+N" says the rest. */
const CHAT_ICONS_MAX = 5;

interface Model {
  current: PickableMode | null;
  picked: PickableMode | null;
  preview: ModePreview | null;
  detailsOpen: boolean;
  /** The tab Details shows: the chats that pause, or the ones that keep going. */
  tab: "pause" | "keeps";
  /** Project ids whose chat names are showing. */
  open: Set<string>;
  busy: boolean;
  error: string;
  /** A preview is in flight: Apply waits so Joe never switches before he can read what it pauses. */
  loading: boolean;
  previewFailed: boolean;
}

let openPopup: (() => void) | null = null;
/** The mode read is in flight, so a second shortcut press is not a second popup. */
let opening = false;

/** Opens the popup; a second call while it is open closes it (the shortcut toggles). */
export function toggleModePopup(): void {
  if (openPopup) {
    openPopup();
    return;
  }
  void openModePopup();
}

export async function openModePopup(): Promise<void> {
  if (openPopup) return;
  if (opening) return;
  opening = true;
  let stored: StoredMode | null = null;
  let readFailed = false;
  try {
    stored = await invoke<StoredMode>("get_mode");
  } catch {
    readFailed = true;
  } finally {
    opening = false;
  }
  if (openPopup) return;
  // An unreadable mode is "unknown", never Normal: a popup that guessed Normal would disable Apply on Normal
  // while Sleep or Gaming is really on.
  const current = readFailed ? null : pickedOf(stored);
  const m: Model = {
    current,
    picked: current,
    preview: null,
    detailsOpen: false,
    tab: "pause",
    open: new Set(),
    busy: false,
    error: readFailed ? "Could not read the current mode" : "",
    loading: false,
    previewFailed: false,
  };

  const overlay = document.createElement("div");
  overlay.className = "mode-popup-overlay";
  const box = document.createElement("div");
  box.className = "mode-popup";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Mode");
  overlay.append(box);

  const unlock = lockInputToHost(overlay);
  function close(): void {
    document.removeEventListener("keydown", onKey, true);
    unlock();
    overlay.remove();
    openPopup = null;
  }
  function onKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  }
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
  document.addEventListener("keydown", onKey, true);
  openPopup = close;

  // The latest pick wins when two previews are in flight.
  let asked = 0;
  async function pick(id: PickableMode): Promise<void> {
    if (m.busy) return;
    m.picked = id;
    m.detailsOpen = false;
    m.tab = "pause";
    m.open.clear();
    m.error = "";
    const mine = ++asked;
    m.preview = null;
    m.loading = true;
    m.previewFailed = false;
    draw();
    const p = await invoke<ModePreview>("mode_preview", { mode: id }).catch(() => null);
    if (mine !== asked || !openPopup) return;
    m.preview = p;
    m.loading = false;
    m.previewFailed = p === null;
    draw();
  }

  async function apply(): Promise<void> {
    if (!m.picked || m.picked === m.current || m.busy || m.loading) return;
    m.busy = true;
    m.error = "";
    draw();
    try {
      await invoke("set_mode", { mode: m.picked });
      close();
    } catch (err) {
      m.busy = false;
      m.error = err instanceof Error ? err.message : String(err);
      draw();
    }
  }

  function draw(): void {
    render(view(m, { pick, apply, close, draw }), box);
  }

  document.body.appendChild(overlay);
  draw();
  // Opening on the current mode shows what it does now; Apply stays off until the pick differs. Away
  // has no card, so it picks nothing and has nothing to preview.
  if (current) void pick(current);
  overlay.querySelector<HTMLElement>(".mode-card.is-picked, .mode-card")?.focus();
}

interface Actions {
  pick(id: PickableMode): Promise<void>;
  apply(): Promise<void>;
  close(): void;
  draw(): void;
}

function view(m: Model, a: Actions): TemplateResult {
  const changed = !!m.picked && m.picked !== m.current;
  return html`
    <div class="mode-popup-head"><i class="ph ph-moon" aria-hidden="true"></i><span>Mode</span></div>
    <div class="mode-cards" role="radiogroup" aria-label="Mode">
      ${MODE_CARDS.map(
        (c) => html`
          <div class="mode-card-wrap">
            <button
              type="button"
              role="radio"
              aria-checked=${c.id === m.picked ? "true" : "false"}
              class="mode-card ${c.id === m.picked ? "is-picked" : ""}"
              data-mode=${c.id}
              @click=${() => void a.pick(c.id)}
            >
              <i class="${c.id === m.picked ? "ph-fill" : "ph"} ${c.icon} mode-card-icon" aria-hidden="true"></i>
              <span class="mode-card-name">${c.name}</span>
            </button>
            <span class="mode-info" tabindex="0" role="note" aria-label=${c.tip} data-mode=${c.id}>
              <i class="ph ph-info" aria-hidden="true"></i>
              <span class="mode-tip" role="tooltip">${c.tip}</span>
            </span>
          </div>
        `,
      )}
    </div>
    ${warning(m, a)}
    ${m.error ? html`<p class="mode-error" role="alert">${m.error}</p>` : nothing}
    <div class="mode-actions">
      <button type="button" class="btn-secondary mode-cancel" @click=${() => a.close()}>Cancel</button>
      <button type="button" class="btn-primary mode-apply" ?disabled=${!changed || m.busy || m.loading} @click=${() => void a.apply()}>Apply</button>
    </div>
  `;
}

/**
 * The box under the cards: the amber warning of a mode that pauses chats (Details opens inside it), or a
 * quiet "nothing changes" of the same height, so the popup does not jump between a pick and its preview.
 */
function warning(m: Model, a: Actions): TemplateResult {
  const p = m.preview;
  if (!p || !p.headline) {
    const text = m.previewFailed
      ? "Could not read what this pauses"
      : !p && m.picked && m.picked !== "normal"
        ? "Looking at your chats"
        : m.picked === null
          ? m.error
            ? "Pick the mode to switch to"
            : "Away is set in Settings"
          : "Nothing changes: chats run as usual";
    return html`<div class="mode-warn mode-warn-quiet"><div class="mode-line"><span>${text}</span></div></div>`;
  }
  // The badges are the projects whose chats pause; the ones that keep going are in Details.
  const shown = p.pause.slice(0, BADGE_ROW_MAX);
  const more = p.pause.length - shown.length;
  const any = p.pause.length + p.keeps.length > 0;
  const open = m.detailsOpen && any;
  return html`
    <div class="mode-warn ${open ? "is-open" : ""}">
      <div class="mode-line">
        <i class="ph-fill ph-warning" aria-hidden="true"></i>
        <span class="mode-line-text">${p.headline}</span>
        ${open ? nothing : html`<span class="mode-badges">${shown.map((b) => badge(b))}${more > 0 ? html`<span class="mode-more">+${more}</span>` : nothing}</span>`}
        ${any
          ? html`<button type="button" class="mode-details-toggle" aria-expanded=${open ? "true" : "false"} @click=${() => { m.detailsOpen = !m.detailsOpen; a.draw(); }}>
              Details <i class="ph ph-caret-${open ? "up" : "down"}" aria-hidden="true"></i>
            </button>`
          : nothing}
      </div>
      ${open ? details(p, m, a) : nothing}
    </div>
  `;
}

function badge(p: PreviewProject): TemplateResult {
  return html`<span class="mode-badge" style=${monogramStyle(p.project_id)} title=${p.name}>${badgeLetter(p.name)}</span>`;
}

/**
 * Details: two tabs, each with the number of chats in it, then one line per project with a strip of chat state
 * icons, so Joe sees what a pick interrupts before he applies it without a list as long as his chats.
 */
function details(p: ModePreview, m: Model, a: Actions): TemplateResult {
  const tabs = [
    { id: "pause" as const, label: "Will pause", projects: p.pause },
    { id: "keeps" as const, label: "Keeps going", projects: p.keeps },
  ];
  const shown = tabs.find((t) => t.id === m.tab)!.projects;
  return html`
    <div class="mode-details">
      <div class="mode-tabs" role="tablist">
        ${tabs.map(
          (t) => html`<button type="button" role="tab" class="mode-tab ${t.id === m.tab ? "is-on" : ""}" data-tab=${t.id} aria-selected=${t.id === m.tab ? "true" : "false"}
            @click=${() => { m.tab = t.id; a.draw(); }}>${t.label}<span class="mode-tab-n">${totalChats(t.projects)}</span></button>`,
        )}
      </div>
      <div class="mode-tab-body" role="tabpanel">
        ${shown.length
          ? shown.map((r) => project(r, m, a))
          : html`<p class="mode-tab-empty">${m.tab === "keeps" ? "Every chat pauses." : "No chat pauses."}</p>`}
      </div>
    </div>
  `;
}

/**
 * One line per project, the same shape as the dashboard's: the badge on the left, and on the right a "+N" for
 * the chats past the icons (a project can hold dozens), then the strip of state icons. Only the "+N" opens the
 * chat names, so a project whose chats all show as icons has nothing to open. A keeps-going project says why
 * after its badge.
 */
function project(r: PreviewProject, m: Model, a: Actions): TemplateResult {
  const open = m.open.has(r.project_id);
  const sorted = chatsByState(r.chats);
  const shown = sorted.slice(0, CHAT_ICONS_MAX);
  const more = sorted.length - shown.length;
  return html`
    <div class="mode-proj">
      <div class="mode-proj-row" title=${[stateSummary(r.chats), r.note].filter(Boolean).join(" - ")}>
        ${badge(r)}
        <span class="mode-proj-note">${r.note}</span>
        ${more > 0
          ? html`<button type="button" class="mode-proj-more" aria-expanded=${open ? "true" : "false"} aria-label=${`${more} more chats, ${open ? "hide" : "show"} the list`}
              @click=${() => { if (open) m.open.delete(r.project_id); else m.open.add(r.project_id); a.draw(); }}>+${more}</button>`
          : nothing}
        <span class="mode-proj-strip">
          ${shown.map((c) => { const st = stateOf(c); return html`<i class="ph ${CHAT_STATES[st].icon} is-${st}" title=${`${c.name} - ${CHAT_STATES[st].word}`}></i>`; })}
        </span>
      </div>
      ${open
        ? html`<ul class="mode-chats">
            ${sorted.map((c) => {
              const st = stateOf(c);
              return html`<li class="mode-chat is-${st}"><i class="ph ${CHAT_STATES[st].icon}" aria-hidden="true"></i><span class="mode-chat-name">${c.name}</span><span class="mode-chat-state">${CHAT_STATES[st].word}</span></li>`;
            })}
          </ul>`
        : nothing}
    </div>
  `;
}
