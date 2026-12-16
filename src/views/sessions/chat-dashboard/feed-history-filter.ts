// The History tab's filter row (PLAN-topic-cards.md round 5b): one quiet "Filter" button above the lines that
// opens a panel of options in place (kind, status, writer), not a wall of chips. The panel is built once and
// patched, never rebuilt, so a click never loses the button it landed on. The rule is history-filter.ts; the
// choice lives in memory only.

import { TOPIC_KINDS } from "../../../shared/chat/dashboard/topic-kind";
import {
  KIND_OPTION_IDS, NO_FILTER, toggleOption, type HistoryFilter,
} from "../../../shared/chat/dashboard/history-filter";
import { kindIcon, kindWord } from "./feed-card-anatomy";

interface Option {
  id: string;
  icon: string;
  word: string;
}

const GROUPS: { title: string; options: Option[] }[] = [
  { title: "Kind", options: TOPIC_KINDS.map((k, i) => ({ id: KIND_OPTION_IDS[i]!, icon: kindIcon(k), word: kindWord(k) })) },
  {
    title: "Status",
    options: [
      { id: "answered", icon: "ph-check-circle", word: "Answered" },
      { id: "pinned", icon: "ph-push-pin", word: "Pinned" },
      { id: "muted", icon: "ph-bell-slash", word: "Muted" },
    ],
  },
  {
    title: "Written by",
    options: [
      { id: "writer:chat", icon: "ph-chat-circle", word: "This chat" },
      { id: "writer:sub", icon: "ph-git-branch", word: "A sub" },
    ],
  },
];

const optHtml = (o: Option): string =>
  `<button type="button" class="fd-hf-opt" role="menuitemcheckbox" aria-checked="false" data-opt="${o.id}"><i class="ph ${o.icon}" aria-hidden="true"></i><span>${o.word}</span></button>`;

export function filterBarHtml(): string {
  const groups = GROUPS.map((g) => `<div class="fd-hf-g" role="group" aria-label="${g.title}"><span class="fd-hf-gt">${g.title}</span><div class="fd-hf-opts">${g.options.map(optHtml).join("")}</div></div>`).join("");
  return `<div class="fd-hf-row"><button type="button" class="fd-hf-btn" data-act="hf-toggle" aria-expanded="false" aria-controls="fd-hf-panel"><i class="ph ph-funnel-simple" aria-hidden="true"></i><span>Filter</span><span class="fd-hf-n" hidden></span></button>`
    + `<button type="button" class="fd-hf-clear" data-act="hf-clear" hidden>Clear filter</button></div>`
    + `<div class="fd-hf-panel" id="fd-hf-panel"><div class="fd-hf-in">${groups}</div></div>`;
}

export class HistoryFilterBar {
  /** The options panel's host; it also holds the button row until the owner moves `row` elsewhere. */
  readonly el: HTMLElement;
  /** The Filter button and Clear filter: the Feed header carries it on History. */
  readonly row: HTMLElement;
  private readonly panel: HTMLElement;
  private filter: HistoryFilter = NO_FILTER;
  private open = false;

  constructor(private readonly onChange: (f: HistoryFilter) => void) {
    this.el = document.createElement("div");
    this.el.className = "fd-hf";
    this.el.setAttribute("role", "presentation");
    this.el.innerHTML = filterBarHtml();
    this.row = this.el.querySelector<HTMLElement>(".fd-hf-row")!;
    this.panel = this.el.querySelector<HTMLElement>(".fd-hf-panel")!;
    // The row may be moved out of `el` (into the Feed header), so each part listens for itself.
    for (const part of [this.row, this.panel]) {
      part.addEventListener("click", this.onClick);
      part.addEventListener("keydown", this.onKey);
    }
    this.sync();
  }

  dispose(): void {
    for (const part of [this.row, this.panel]) {
      part.removeEventListener("click", this.onClick);
      part.removeEventListener("keydown", this.onKey);
    }
  }

  get value(): HistoryFilter {
    return this.filter;
  }

  /** Back to no filter and a closed panel (another chat). Does not call onChange: the caller redraws. */
  reset(): void {
    this.filter = NO_FILTER;
    this.open = false;
    this.sync();
  }

  private set(next: HistoryFilter): void {
    this.filter = next;
    this.sync();
    this.onChange(next);
  }

  /** Patches the pressed states in place. */
  private sync(): void {
    this.el.classList.toggle("is-open", this.open);
    const btn = this.row.querySelector<HTMLElement>(".fd-hf-btn")!;
    btn.setAttribute("aria-expanded", String(this.open));
    const n = this.filter.size;
    const count = this.row.querySelector<HTMLElement>(".fd-hf-n")!;
    count.hidden = n === 0;
    count.textContent = String(n);
    this.row.querySelector<HTMLElement>(".fd-hf-clear")!.hidden = n === 0;
    for (const o of this.el.querySelectorAll<HTMLElement>(".fd-hf-opt")) o.setAttribute("aria-checked", String(this.filter.has(o.dataset.opt ?? "")));
  }

  private readonly onClick = (e: MouseEvent): void => {
    const t = e.target as HTMLElement;
    const opt = t.closest<HTMLElement>(".fd-hf-opt");
    if (opt?.dataset.opt) {
      this.set(toggleOption(this.filter, opt.dataset.opt));
      return;
    }
    const act = t.closest<HTMLElement>("[data-act^='hf-']")?.dataset.act;
    if (act === "hf-toggle") {
      this.open = !this.open;
      this.sync();
    } else if (act === "hf-clear") this.set(NO_FILTER);
  };

  /** Escape folds an open panel and hands focus back to its button. */
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || !this.open) return;
    e.preventDefault();
    e.stopPropagation();
    this.open = false;
    this.sync();
    this.row.querySelector<HTMLElement>(".fd-hf-btn")?.focus();
  };
}
