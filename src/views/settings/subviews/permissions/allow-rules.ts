import { html, render, nothing } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { invoke } from "../../../../shared/ipc";

/**
 * The `claude` CLI's own `permissions.allow` list (daemon `cli_permissions_*`), the one its auto mode
 * checker and tool prompts read. Not the remembered "Always Allow" rules below it, which only
 * Conductor's own permission card consults. "global" is `~/.claude/settings.json`, a project is that
 * folder's uncommitted `.claude/settings.local.json`.
 */

export interface ProjectChoice {
  path: string;
  name: string;
}

interface ScopeView {
  path: string;
  rules: string[];
  error?: string;
}

interface AllowState {
  global: ScopeView;
  projects: Record<string, ScopeView>;
}

const GLOBAL = "";

/** The exit lasts one frame of the row's own opacity transition, then the daemon rewrites the file. */
const LEAVE_MS = 150;

function messageOf(e: unknown): string {
  const raw = e instanceof Error ? e.message : typeof e === "string" ? e : "";
  return raw || "That did not save.";
}

function scopeArgs(cwd: string): { scope: "global" | "project"; cwd?: string } {
  return cwd === GLOBAL ? { scope: "global" } : { scope: "project", cwd };
}

export async function mountAllowRules(host: HTMLElement, projects: ProjectChoice[]): Promise<() => void> {
  let data: AllowState | null = null;
  let loadError = "";
  let error = "";
  let disposed = false;

  const nameOf = (cwd: string) => projects.find((p) => p.path === cwd)?.name ?? cwd;

  function ruleRow(cwd: string, rule: string) {
    return html`
      <div class="perm-rule perm-allow__rule" data-cwd="${cwd}" data-rule="${rule}">
        <span class="perm-rule__label"><code>${rule}</code></span>
        <button class="perm-rule__rm" data-act="remove-allow" title="Remove rule" aria-label="Remove rule ${rule}"><i class="ph ph-trash"></i></button>
      </div>
    `;
  }

  function block(cwd: string, view: ScopeView) {
    if (cwd !== GLOBAL && view.rules.length === 0 && !view.error) return nothing;
    const title = cwd === GLOBAL ? "All projects" : nameOf(cwd);
    return html`
      <div class="perm-project perm-allow__block" data-cwd="${cwd}">
        <span class="perm-project__cwd" title="${view.path}">${title} - ${view.path}</span>
        ${view.error ? html`<span class="perm-allow__err">${view.error}</span>` : nothing}
        <div class="perm-allow__list">
          ${view.rules.length === 0 && !view.error
            ? html`<span class="perm-rule__any">No rules yet.</span>`
            : repeat(view.rules, (r) => r, (r) => ruleRow(cwd, r))}
        </div>
      </div>
    `;
  }

  function template() {
    const body = loadError
      ? html`<span class="perm-allow__err">${loadError}</span>`
      : data === null
        ? html`<span class="perm-rule__any">Loading rules...</span>`
        : html`
            ${block(GLOBAL, data.global)}
            ${projects.map((p) => block(p.path, data!.projects[p.path] ?? { path: p.path, rules: [] }))}
          `;
    return html`
      <div class="kit-section-title">Allow rules</div>
      <p class="perm-hint">
        Tools Claude may use without asking, read by the auto mode checker and by every chat. When a refusal says
        "add a permission rule for mcp__server__tool", add exactly that name here. A pattern looks like Bash(git status*).
      </p>
      <form class="perm-add" autocomplete="off">
        <input class="kit-input perm-add__rule" name="rule" type="text" placeholder="mcp__cc_conductor__spawn_chat" aria-label="Rule" spellcheck="false" />
        <select class="kit-select perm-add__scope" name="scope" aria-label="Where it applies">
          <option value="${GLOBAL}">All projects</option>
          ${projects.map((p) => html`<option value="${p.path}">${p.name}</option>`)}
        </select>
        <button type="submit" class="kit-btn-primary perm-add__go"><i class="ph ph-plus"></i> Add rule</button>
      </form>
      <div class="perm-add__msg" role="status" aria-live="polite">${error}</div>
      ${body}
    `;
  }

  function paint() {
    if (disposed) return;
    render(template(), host);
  }

  async function load() {
    try {
      const got = await invoke<AllowState>("cli_permissions_get", { cwds: projects.map((p) => p.path) });
      data = got;
      loadError = "";
    } catch (e) {
      console.warn("[permissions] cli_permissions_get failed:", e);
      loadError = messageOf(e);
    }
    paint();
  }

  function adopt(cwd: string, view: ScopeView) {
    if (!data) return;
    if (cwd === GLOBAL) data = { ...data, global: view };
    else data = { ...data, projects: { ...data.projects, [cwd]: view } };
  }

  async function onSubmit(ev: Event) {
    ev.preventDefault();
    const form = ev.target as HTMLFormElement | null;
    if (!form || !data) return;
    const input = form.elements.namedItem("rule") as HTMLInputElement;
    const cwd = (form.elements.namedItem("scope") as HTMLSelectElement).value;
    const rule = input.value.trim();
    if (!rule) {
      error = "Type a tool name first.";
      paint();
      input.focus();
      return;
    }
    try {
      adopt(cwd, await invoke<ScopeView>("cli_permissions_add", { ...scopeArgs(cwd), rule }));
      error = "";
      input.value = "";
    } catch (e) {
      error = messageOf(e);
    }
    paint();
    input.focus();
  }

  async function onClick(ev: Event) {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-act="remove-allow"]');
    const row = btn?.closest<HTMLElement>(".perm-allow__rule");
    if (!btn || !row) return;
    const { cwd = GLOBAL, rule } = row.dataset;
    if (!rule) return;
    row.classList.add("is-leaving");
    await new Promise((r) => setTimeout(r, LEAVE_MS));
    try {
      adopt(cwd, await invoke<ScopeView>("cli_permissions_remove", { ...scopeArgs(cwd), rule }));
      error = "";
    } catch (e) {
      error = messageOf(e);
      row.classList.remove("is-leaving");
    }
    paint();
  }

  host.addEventListener("submit", onSubmit);
  host.addEventListener("click", onClick);
  paint();
  void load();

  return () => {
    disposed = true;
    host.removeEventListener("submit", onSubmit);
    host.removeEventListener("click", onClick);
  };
}
