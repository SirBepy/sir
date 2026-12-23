import type { SlashEntry, SlashSource } from "../../../../types/ipc.generated";
import { invoke } from "../../../ipc";
import { getTransport } from "../../../transport";
import { setSlashEntries, skillDetailTarget, slashEntryQualifiedName } from "../../slash-registry";
import { readProjectDir, type ProjectDir } from "../../session-folder";
import { insertAtCaret } from "../insert-at-caret";
import { match } from "../match";
import type { SuggestProvider } from "../types";
import { PROVIDER_META } from "../../../provider-meta";
import { serviceMarkHtml } from "../../../service-mark";
import { allProviderCommands, onProviderCommands, providerCommands, type SlashProviderId } from "../../provider-commands";

export class SlashProvider implements SuggestProvider<SlashEntry> {
  triggerChar = "/";
  private cache: SlashEntry[] = [];
  private unlisten: (() => void) | null = null;
  private offCommands: (() => void) | null = null;
  private notify: (() => void) | null = null;
  private chat: () => { provider: SlashProviderId; sessionId: string | null } = () => ({ provider: "claude", sessionId: null });
  private projectDir: ProjectDir = null;
  private fetchSeq = 0;
  private stopped = false;

  async start(projectDir: ProjectDir): Promise<void> {
    this.projectDir = projectDir;
    this.stopped = false;
    // A Google chat's command list lands after the box opens: an open popup re-reads it.
    this.offCommands?.();
    // A Google chat re-reads for its own session only; a Claude chat lists every Google session's commands.
    this.offCommands = onProviderCommands((sessionId) => {
      const c = this.chat();
      if (c.provider === "google" && c.sessionId !== sessionId) return;
      // A ChatGPT chat lists no commands of its own, but the other providers' (dimmed) like a Claude chat.
      this.notify?.();
    });
    await this.refetch();
    const off = await getTransport().listen("slash-commands-changed", () => {
      void this.refetch();
    });
    // stop() ran while the fetch and the listen were in flight: nothing would
    // ever call this listener's unlisten, so it would outlive its provider.
    if (this.stopped) off();
    else this.unlisten = off;
  }

  stop(): void {
    this.stopped = true;
    this.unlisten?.();
    this.unlisten = null;
    this.offCommands?.();
    this.offCommands = null;
  }

  shouldTrigger({ textBefore }: { textBefore: string; caretPos: number }): boolean {
    return /(^|\s)\/[^\s]*$/.test(textBefore);
  }

  /** The last fetched list, off-here and menu-hidden entries included. */
  entries(): readonly SlashEntry[] {
    return this.cache;
  }

  async refresh(): Promise<void> {
    await this.refetch();
  }

  query(token: string): SlashEntry[] {
    // The list depends on the project's PLAN.md too (/pickup only shows while
    // it has something to pick), which no watcher reports, so each fresh "/"
    // re-reads it; the keystrokes after it see the result.
    if (token === "/") void this.refetch();
    const hits = match(this.listed().filter((e) => !e.menu_hidden), token.slice(1));
    // Usable first; skills scoped to other projects stay findable after them, and
    // the other provider's own commands (dimmed, never hidden) come last.
    return [
      ...hits.filter((e) => !this.isForeign(e) && !e.off_here),
      ...hits.filter((e) => !this.isForeign(e) && e.off_here),
      ...hits.filter((e) => this.isForeign(e)),
    ];
  }

  /** Tells the provider which chat it serves, so a Google chat lists agy's own commands and
   *  the popup can tell the other provider's built-ins from its own. Unset = a Claude chat. */
  setChat(fn: () => { provider: SlashProviderId; sessionId: string | null }): void {
    this.chat = fn;
  }

  onReady(notify: () => void): void {
    this.notify = notify;
  }

  /** A command only the other provider answers is shown dimmed and cannot be picked. */
  canPick(e: SlashEntry): boolean {
    return !this.isForeign(e);
  }

  private isForeign(e: SlashEntry): boolean {
    return !!e.provider && e.provider !== this.chat().provider;
  }

  /** The daemon's list plus the provider commands this chat can see. A shared entry (a skill
   *  both providers run) of the same name wins over a provider's own: agy lists the skills in
   *  ~/.gemini/skills as commands too. */
  private listed(): SlashEntry[] {
    const { provider, sessionId } = this.chat();
    // A Codex chat has no own commands (see SlashProviderId); it lists the others' like a Claude chat does.
    const extra = provider === "google" ? providerCommands(sessionId) : allProviderCommands();
    if (!extra.length) return this.cache;
    const shared = new Set(this.cache.filter((e) => !e.provider).map((e) => e.name));
    return [...this.cache, ...extra.filter((e) => !shared.has(e.name))];
  }

  renderRow(e: SlashEntry, selected: boolean): HTMLElement {
    const foreign = this.isForeign(e);
    const row = document.createElement("div");
    row.className = [selected ? "row selected" : "row", e.off_here ? "off-here" : "", foreign ? "foreign" : ""].join(" ").trim();
    if (foreign) {
      row.setAttribute("aria-disabled", "true");
      row.dataset.tip = e.provider === "google" ? "Only for Google models" : e.provider === "codex" ? "Only for ChatGPT models" : "Only for Claude models";
    }

    const head = document.createElement("div");
    head.className = "head";
    const fullName = slashEntryQualifiedName(e) ?? e.name;
    head.textContent = e.args ? `/${fullName} ${e.args}` : `/${fullName}`;
    if (e.provider === "claude" || e.provider === "google" || e.provider === "codex") {
      // A provider's own command wears that provider's coloured mark, after the name.
      const holder = document.createElement("span");
      holder.className = "prov-mark";
      holder.style.color = PROVIDER_META[e.provider].colour;
      holder.innerHTML = serviceMarkHtml(e.provider);
      head.appendChild(holder);
    }
    if (e.off_here) {
      const tag = document.createElement("span");
      tag.className = "off-here-tag";
      tag.textContent = "off in this project";
      head.appendChild(tag);
    }

    const meta = document.createElement("div");
    meta.className = "meta";
    const kind = (e.source as { kind: string }).kind;
    // Only project-local kinds get a badge; everything else (builtin, user,
    // plugin) renders quietly with just the description.
    if (kind === "project-skill" || kind === "project-command") {
      const badge = document.createElement("span");
      badge.className = `badge ${kind}`;
      badge.textContent = sourceLabel(e.source);
      meta.appendChild(badge);
    }
    if (e.description) {
      meta.append(e.description);
    }

    row.appendChild(head);
    row.appendChild(meta);
    // A row click means "pick", so the way into a skill's detail is its own
    // control. Commands and builtins have no detail page and get none.
    const target = skillDetailTarget(e.name, e.source);
    if (target) {
      row.classList.add("has-info");
      row.appendChild(infoButton(target));
    }
    return row;
  }

  onPick(e: SlashEntry, ta: HTMLTextAreaElement, [start, end]: [number, number]): void {
    const insert = `/${slashEntryQualifiedName(e) ?? e.name} `;
    insertAtCaret(ta, insert, start, end);
    ta.focus();
  }

  // A failed refetch keeps the list it had: a "/" can refetch on any
  // keystroke, so one dropped call must not empty the menu. Only the newest
  // call's answer is kept, since two can be in flight at once.
  private async refetch(): Promise<void> {
    const mine = ++this.fetchSeq;
    let entries: SlashEntry[];
    try {
      entries = await invoke<SlashEntry[]>("list_slash_commands", {
        projectDir: readProjectDir(this.projectDir),
      });
    } catch (e) {
      console.error("[SlashProvider] list_slash_commands failed", e);
      return;
    }
    // An answer that is no list counts as a failed refetch.
    if (mine !== this.fetchSeq || !Array.isArray(entries)) return;
    this.cache = entries;
    setSlashEntries(this.cache);
  }
}

function infoButton(skill: string): HTMLButtonElement {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "skill-info";
  btn.dataset.noPick = "";
  btn.title = "Open skill details";
  btn.setAttribute("aria-label", `Open details for ${skill}`);
  btn.innerHTML = `<i class="ph ph-info"></i>`;
  // Not a click on the row: the popup picks on mousedown, and the click that
  // follows a touch tap must not reach anything else either.
  btn.addEventListener("click", (ev) => {
    ev.stopPropagation();
    // Lazy: navigation.ts touches `window` at import, and this provider is
    // also loaded by code that runs without a DOM.
    void import("../../../open-skill-detail").then((m) => m.openSkillDetail(skill));
  });
  return btn;
}

function sourceLabel(s: SlashSource): string {
  const k = (s as { kind: string }).kind;
  switch (k) {
    case "builtin":
      return "built";
    case "user-command":
      return "cmd";
    case "project-command":
      return "local";
    case "user-skill":
      return "skill";
    case "project-skill":
      return "local";
    case "plugin-skill":
      return `plugin:${(s as { plugin: string }).plugin}`;
    case "plugin-command":
      return `plugin:${(s as { plugin: string }).plugin}`;
    default:
      return k;
  }
}
