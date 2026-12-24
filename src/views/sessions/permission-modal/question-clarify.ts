// The clarify column on a question card (docs/design/question-clarify-chat, variant E): a small
// chat beside the card (a sheet on a phone) where Joe says "I do not understand this". What he
// types goes to the chat that asked; that chat answers by asking again with `replaces` and
// `clarify_reply`, so its words land in this thread together with the reworded card.
//
// The thread lives on the daemon's card record (`clarify_thread`), never only here: a reopened
// window, a phone and a peer machine read the same lines. This module keeps only what a redraw
// must not lose: the column's own element (and the box typed into), whether it is open, and
// whether a reply is awaited.

import { escapeHtml } from "../../../shared/escape-html";
import { invoke } from "../../../shared/ipc";
import { renderMarkdown } from "../../../shared/chat/chat-transforms";
import { composerFieldHtml, wireComposerField, type ComposerFieldWiring } from "../../../shared/chat/composer-field";
import { showToast } from "../../../shared/toast";

export interface ClarifyLine {
  from: "joe" | "claude";
  text: string;
}

/** What `clarify_question` answers (daemon/methods/clarify_question.rs). */
interface ClarifyReply {
  ok: boolean;
  error?: string;
  gone?: boolean;
  thread?: ClarifyLine[];
  message?: string;
}

export interface ClarifyInit {
  /** The card's prompt id: the daemon keeps the thread on it. */
  promptId: string;
  /** The chat that asked: the line is sent to it. */
  sessionId: string;
  cwd: string | null;
  /** Lines already on the card (a reworded card carries the thread of the one it replaced). */
  thread: ClarifyLine[];
  /** This card replaced an older one: the column opens on it again and says so. */
  reworded: boolean;
}

export interface ClarifyColumn {
  /** The header control's markup, Minimize's twin. */
  buttonHtml(): string;
  /** Puts the column into the card just drawn and wires the control; called after every render. */
  mount(host: HTMLElement): void;
  isOpen(): boolean;
  /** Closes the column. False when it already was closed, so a back press can fall through. */
  close(): boolean;
  dispose(): void;
}

// Which chats had the column open when their card went away: the reworded card that replaces it
// opens the column again, so the answer shows up where Joe is looking.
const openFor = new Map<string, boolean>();

const ASK_PLACEHOLDER = "Ask about this question...";
const GONE_TEXT = "The chat that asked has finished, so it cannot reply.";

function lineHtml(l: ClarifyLine): string {
  return l.from === "joe"
    ? `<div class="pcl-msg pcl-msg--joe">${escapeHtml(l.text)}</div>`
    : `<div class="pcl-msg pcl-msg--claude">${renderMarkdown(l.text)}</div>`;
}

/** How long "Claude is replying" waits for an answer that may never come. */
const REPLY_WAIT_MS = 2 * 60_000;

export function createClarify(init: ClarifyInit): ClarifyColumn {
  let thread = init.thread.slice();
  let open = init.reworded && openFor.get(init.sessionId) === true;
  let working = false;
  let gone = false;
  let note = init.reworded;
  let disposed = false;
  let field: ComposerFieldWiring | null = null;
  let hostCard: HTMLElement | null = null;
  // The column's own element outlives the card's innerHTML rebuilds: re-parented, never rebuilt, so
  // a half-typed line and the thread's scroll position survive a pick on the card.
  const aside = document.createElement("aside");
  aside.className = "prompt-clarify";
  aside.setAttribute("aria-label", "Ask about this question");
  aside.innerHTML =
    `<div class="pcl-grab" aria-hidden="true"></div>` +
    `<div class="pcl-head"><i class="ph ph-chat-teardrop-dots"></i><span class="pcl-title">Ask about this</span>` +
    `<button type="button" class="icon-btn-sq prompt-icon-btn pcl-close" data-pcl-close title="Close"><i class="ph ph-x"></i></button></div>` +
    `<div class="pcl-sub">Claude, in the chat that asked</div>` +
    `<div class="pcl-thread" role="log"></div>` +
    `<div class="pcl-foot">${composerFieldHtml({ placeholder: ASK_PLACEHOLDER, inputClass: "pcl-input", sendTitle: "Send", rowClass: "pcl-field" })}</div>`;
  const threadEl = aside.querySelector<HTMLElement>(".pcl-thread")!;
  const textarea = aside.querySelector<HTMLTextAreaElement>("textarea")!;
  const row = aside.querySelector<HTMLElement>(".composer-field")!;

  function paintThread(): void {
    const quiet = (cls: string, html: string): string => `<div class="pcl-line ${cls}">${html}</div>`;
    threadEl.innerHTML =
      thread.map(lineHtml).join("") +
      (note ? quiet("pcl-line--note", `<i class="ph ph-arrows-clockwise"></i> Claude reworded the question`) : "") +
      (working ? quiet("pcl-line--working", `<i class="ph ph-circle-notch pcl-spin"></i> Claude is replying`) : "");
    threadEl.scrollTop = threadEl.scrollHeight;
    // The agreed picture puts the line inside the disabled field, not above it.
    textarea.placeholder = gone ? GONE_TEXT : ASK_PLACEHOLDER;
    field?.setDisabled(gone);
    row.classList.toggle("pcl-field--gone", gone);
  }

  /** Adopts what the daemon holds: the thread (a line sent from another window shows up too) and
   *  whether the asker can still answer. */
  function adopt(r: ClarifyReply): void {
    if (Array.isArray(r.thread)) {
      // A line past Joe's own is the asker's answer (or another window's): nothing is pending.
      if (working && r.thread.length > threadLenAtSend) stopWaiting();
      thread = r.thread;
    }
    gone = r.gone === true;
    if (gone) stopWaiting();
  }

  // The asker may never answer (it replied in plain text, its turn was refused, or the message sits
  // behind a long turn): the "replying" line must not spin forever, so it ends after this wait.
  let threadLenAtSend = 0;
  let waitTimer: ReturnType<typeof setTimeout> | null = null;
  function stopWaiting(): void {
    working = false;
    if (waitTimer) clearTimeout(waitTimer);
    waitTimer = null;
  }

  // A look that was in flight when a line went out holds the thread from before it: a send bumps
  // this, and the look then drops its answer instead of erasing Joe's line.
  let epoch = 0;

  async function look(): Promise<void> {
    const mine = epoch;
    try {
      const r = await invoke<ClarifyReply>("clarify_question", { id: init.promptId, sessionId: init.sessionId });
      if (disposed || mine !== epoch || !r?.ok) return;
      adopt(r);
      paintThread();
    } catch (e) {
      // A card the daemon never held (rebuilt from the transcript) has no thread to read.
      console.warn("[clarify] look failed:", e);
    }
  }

  async function send(text: string): Promise<boolean> {
    const line = text.trim();
    if (!line || gone) return false;
    note = false;
    epoch++;
    try {
      const r = await invoke<ClarifyReply>("clarify_question", { id: init.promptId, sessionId: init.sessionId, text: line });
      if (!r?.ok) {
        showToast(r?.error ?? "That did not go through.");
        return false;
      }
      adopt(r);
      if (r.gone || !r.message) {
        paintThread();
        return true;
      }
      working = true;
      threadLenAtSend = thread.length;
      if (waitTimer) clearTimeout(waitTimer);
      waitTimer = setTimeout(() => {
        waitTimer = null;
        if (disposed || !working) return;
        working = false;
        paintThread();
      }, REPLY_WAIT_MS);
      paintThread();
      await invoke("send_message", {
        sessionId: init.sessionId,
        cwd: init.cwd ?? ".",
        blocks: [{ type: "text", text: r.message }],
      });
    } catch (e) {
      stopWaiting();
      paintThread();
      showToast(`Could not reach the chat that asked: ${e}`);
      return false;
    }
    return true;
  }

  field = wireComposerField(row, {
    keepUntilSent: false,
    canSend: () => !gone,
    onSend: (_message, _blocks, typed) => send(typed),
  });
  aside.querySelector<HTMLElement>("[data-pcl-close]")!.addEventListener("click", () => setOpen(false));
  // Escape inside the column closes the column, not the card.
  aside.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.defaultPrevented) { e.stopPropagation(); setOpen(false); }
  });
  paintThread();

  function buttonState(): void {
    const btn = hostCard?.querySelector<HTMLButtonElement>('[data-act="clarify"]');
    btn?.setAttribute("aria-expanded", String(open));
    btn?.classList.toggle("is-on", open);
  }

  function setOpen(v: boolean): void {
    if (open === v) return;
    open = v;
    openFor.set(init.sessionId, v);
    hostCard?.classList.toggle("prompt-card--clarify", v);
    buttonState();
    if (v) {
      paintThread();
      void look();
      field?.textarea.focus();
    }
  }

  return {
    buttonHtml: () =>
      `<button type="button" class="icon-btn-sq prompt-icon-btn" data-act="clarify" aria-expanded="${open}" title="Ask about this question"><i class="ph ph-chat-teardrop-dots"></i></button>`,
    mount(host) {
      hostCard = host.querySelector<HTMLElement>(".prompt-card");
      if (!hostCard) return;
      hostCard.appendChild(aside);
      hostCard.classList.toggle("prompt-card--clarify", open);
      // onclick, not a listener: the header can survive a rebuild (carryHead) and a second listener would toggle twice.
      const btn = hostCard.querySelector<HTMLButtonElement>('[data-act="clarify"]');
      if (btn) btn.onclick = () => setOpen(!open);
      buttonState();
      if (open && !disposed) void look();
    },
    isOpen: () => open,
    close: () => {
      if (!open) return false;
      setOpen(false);
      return true;
    },
    dispose() {
      disposed = true;
      stopWaiting();
      field?.destroy();
      aside.remove();
    },
  };
}
