import { escapeHtml } from "../../../../shared/escape-html";
import { showToast } from "../../../../shared/toast";
import { api } from "../../../../shared/api";
import type { Account } from "../../../../shared/api";
import { accountIconBadgeHtml, isApiCreditAccount } from "../../../../shared/account-chip";
import { invoke } from "../../../../shared/ipc";
import { updateSettings } from "../../../../shared/settings-update";
import { kToTokens, readAutoCompact, tokensToK, withAutoCompact } from "../../../../shared/auto-compact";
import type { AutoCompact } from "../../../../shared/auto-compact";
import { forgetTicketTracker, normalizeTrelloBoard } from "../../../../shared/chat/ticket-refs";
import type { CleanupReport, TrackerInfo } from "../../../../types/ipc.generated";
import { formatBytes } from "../../../../shared/formatters";
import { isRemote } from "../../../../shared/transport";
import { defaultSource, groupOfProject, listCachedRepoGroups } from "../../../../shared/repo-groups";
import { browserLabel, browserOptions, defaultBrowserId, listBrowsers } from "../../../../shared/browsers";
import type { GroupDefaultField } from "../../../../shared/repo-groups";
import type { ProjectConfig } from "../../../../types/ipc.generated";
import type { ProjectCfg } from "./project-cfg";
import type { CcSelectEl } from "../../../settings/ui";
import "../../../../shared/cc-select/cc-select";
import "../../../../shared/account-chip.css";

/** Which account new chats in this project spawn under (multi-account
 * milestone 04): the project's own binding if set, else the global default,
 * shown here only as the "Default (X)" option label - not resolved to an id.
 */
export async function renderAccountRow(cwd: string): Promise<void> {
  const control = document.getElementById("projectAccountControl");
  if (!cwd || !control) return;

  let accounts: Account[] = [];
  let projects: ProjectCfg[] = [];
  let defaultAccountId: string | null = null;
  try {
    [accounts, projects] = await Promise.all([
      api.listAccounts(),
      api.listProjects() as unknown as Promise<ProjectCfg[]>,
    ]);
    // An API-credit account is never a project binding (update_project refuses to save one).
    accounts = accounts.filter((a) => !isApiCreditAccount(a));
    const settings = await api.getSettings();
    defaultAccountId = (settings?.["default_account_id"] as string | null | undefined) ?? null;
  } catch (e) {
    console.error("[project-settings] account row load failed", e);
  }

  if (accounts.length === 0) {
    control.innerHTML = `<span class="acc-row-empty-hint">No accounts yet: add one in Settings &gt; Accounts.</span>`;
    return;
  }

  const proj = projects.find((p) => p.path === cwd);
  // Backend-normalized override: resolves worktree/casing cases the raw
  // find() above misses. On throw (e.g. remote transport, no mirror yet)
  // fall back to the raw match's own field.
  let resolvedAccountId: string | null | undefined;
  try {
    resolvedAccountId = await api.resolveProjectAccount(cwd);
  } catch {
    resolvedAccountId = undefined;
  }
  // A repo with no account of its own in a group that sets one runs on the group's: the
  // blank option then names the group, so "from group" reads off the select itself.
  const group = proj ? groupOfProject(listCachedRepoGroups(), proj.id) : null;
  const groupAccount =
    proj && group && defaultSource(proj as unknown as Pick<ProjectConfig, GroupDefaultField>, group, "preferred_account_id") === "group"
      ? (accounts.find((a) => a.id === group.defaults.preferred_account_id) ?? null)
      : null;
  const currentId = groupAccount ? "" : ((resolvedAccountId !== undefined ? resolvedAccountId : proj?.preferred_account_id) ?? "");
  const defaultAccount = accounts.find((a) => a.id === defaultAccountId) ?? null;
  const defaultLabel = groupAccount && group
    ? `${group.name} group (${groupAccount.label})`
    : defaultAccount ? `Default (${defaultAccount.label})` : "Default";
  const current = groupAccount ?? accounts.find((a) => a.id === currentId) ?? null;

  control.innerHTML = `
    ${current ? accountIconBadgeHtml(current) : `<i class="ph ph-user-circle" style="font-size:20px"></i>`}
    <cc-select id="projectAccountSelect" class="inline-select" aria-label="Account">
      <option value="">${escapeHtml(defaultLabel)}</option>
      ${accounts.map((a) => `<option value="${escapeHtml(a.id)}"${a.id === currentId ? " selected" : ""}>${escapeHtml(a.label)}</option>`).join("")}
    </cc-select>
  `;

  const select = document.getElementById("projectAccountSelect") as CcSelectEl | null;
  if (select) {
    select.onchange = () => {
      void (async () => {
        select.disabled = true;
        try {
          let id = proj?.id;
          if (!id) {
            const ensured = await api.ensureProject(cwd);
            id = ensured.id;
          }
          await api.updateProject(id, { preferred_account_id: select.value || null });
          showToast("Account updated.");
        } catch (e) {
          console.error("[project-settings] update account binding failed", e);
          showToast(`Could not update account: ${e}`);
        } finally {
          await renderAccountRow(cwd);
        }
      })();
    };
  }
}

interface ProjectBooleanToggleRow {
  toggleId: string;
  field: "claude_ai_connectors";
  onToast: string;
  offToast: string;
  /** Names the setting in the failure log and toast. */
  what: string;
}

/** A checkbox bound to one boolean on this project's config. A project with
 *  no config yet is created on first change via `ensureProject`. */
async function renderProjectBooleanToggleRow(cwd: string, row: ProjectBooleanToggleRow): Promise<void> {
  const toggle = document.getElementById(row.toggleId) as HTMLInputElement | null;
  if (!cwd || !toggle) return;
  const projects = (await api.listProjects()) as unknown as ProjectCfg[];
  const proj = projects.find((p) => p.path === cwd);
  toggle.checked = !!proj?.[row.field];
  toggle.onchange = () => {
    void (async () => {
      toggle.disabled = true;
      try {
        const id = proj?.id ?? (await api.ensureProject(cwd)).id;
        await api.updateProject(id, { [row.field]: toggle.checked });
        showToast(toggle.checked ? row.onToast : row.offToast);
      } catch (e) {
        console.error(`[project-settings] update ${row.what} failed`, e);
        showToast(`Could not update ${row.what}: ${e}`);
      } finally {
        toggle.disabled = false;
        await renderProjectBooleanToggleRow(cwd, row);
      }
    })();
  };
}

/** Opt-in for the account's claude.ai connectors (Google Drive etc.) in
 * this project's chats. Takes effect on the next turn's spawn. */
export function renderConnectorsRow(cwd: string): Promise<void> {
  return renderProjectBooleanToggleRow(cwd, {
    toggleId: "connectorsEnabled",
    field: "claude_ai_connectors",
    onToast: "Connectors on for new turns.",
    offToast: "Connectors off for new turns.",
    what: "connectors",
  });
}

/** Compaction of this project's main chats: a switch and a size in K tokens.
 *  Stored in the settings' `autoCompact.projects[<project id>]`, which overrides
 *  Settings > Chat defaults field by field, so each field shows the value in
 *  force (this project's, else the global one). A project with no config yet is
 *  created on first change via `ensureProject`. */
export async function renderCompactionRow(cwd: string, knownId?: string): Promise<void> {
  const toggle = document.getElementById("compactOn") as HTMLInputElement | null;
  const sizeInput = document.getElementById("compactK") as HTMLInputElement | null;
  if (!cwd || !toggle || !sizeInput) return;
  const [projects, settings] = await Promise.all([
    api.listProjects() as unknown as Promise<ProjectCfg[]>,
    api.getSettings().then((s) => (s ?? {}) as Record<string, unknown>),
  ]);
  const proj = projects.find((p) => p.path === cwd);
  // A path the list does not match literally (case, slashes, a worktree) is
  // registered under another id by ensureProject; the id it gave last time is
  // passed back so the redraw reads the entry just written, not the global one.
  const projectId = proj?.id ?? knownId ?? null;
  const current = readAutoCompact(settings, projectId);
  toggle.checked = current.on;
  sizeInput.value = String(tokensToK(current.tokens));

  const save = (patch: Partial<AutoCompact>, toast: string): void => {
    void (async () => {
      toggle.disabled = sizeInput.disabled = true;
      let id = projectId;
      try {
        const target = id ?? (await api.ensureProject(cwd)).id;
        id = target;
        await updateSettings((fresh) => withAutoCompact(fresh, target, patch));
        showToast(toast);
      } catch (e) {
        console.error("[project-settings] update compaction failed", e);
        showToast(`Could not update compaction: ${e}`);
      } finally {
        toggle.disabled = sizeInput.disabled = false;
        await renderCompactionRow(cwd, id ?? undefined);
      }
    })();
  };
  toggle.onchange = () => save({ on: toggle.checked }, toggle.checked ? "Main chats here are compacted automatically." : "Main chats here are no longer compacted automatically.");
  sizeInput.onchange = () => {
    const tokens = kToTokens(sizeInput.value);
    if (tokens === null) { sizeInput.value = String(tokensToK(current.tokens)); return; }
    save({ tokens }, "Compaction size updated.");
  };
}

const TRACKER_LABEL: Record<string, string> = { shortcut: "Shortcut", linear: "Linear", trello: "Trello" };

// Trello's field is a board (card numbers only mean something per board), the
// others' is a workspace slug.
const workspacePlaceholder = (kind: string) => (kind === "trello" ? "board id (trello.com/b/<id>)" : "workspace");
const needsWorkspace = (kind: string) => kind === "shortcut" || kind === "linear" || kind === "trello";

/** Where this project's tickets live, so chat mentions link to them. Unset
 *  means "infer from the git remote", shown as that inferred answer. */
export async function renderTrackerRow(cwd: string): Promise<void> {
  const control = document.getElementById("trackerControl");
  if (!cwd || !control) return;
  const projects = (await api.listProjects()) as unknown as ProjectCfg[];
  const proj = projects.find((p) => p.path === cwd);
  const own = proj?.tracker ?? null;
  // No tracker of its own, in a group that sets one: that tracker applies, never the remote's guess.
  const group = proj ? groupOfProject(listCachedRepoGroups(), proj.id) : null;
  const groupTracker = !own ? (group?.defaults.tracker ?? null) : null;
  let inferred: TrackerInfo | null = null;
  if (!own && !groupTracker) inferred = await invoke<TrackerInfo | null>("get_ticket_tracker", { cwd }).catch(() => null);
  const autoLabel = groupTracker && group
    ? `${group.name} group (${TRACKER_LABEL[groupTracker.kind] ?? "None"}${groupTracker.workspace ? `, ${groupTracker.workspace}` : ""})`
    : inferred ? `Auto (${TRACKER_LABEL[inferred.kind]}, ${inferred.workspace})` : "Auto (none found)";
  const kind = own?.kind ?? "";
  const workspace = own?.workspace ?? inferred?.workspace ?? "";
  const opt = (v: string, label: string) => `<option value="${v}"${v === kind ? " selected" : ""}>${escapeHtml(label)}</option>`;
  // Leads with a badge like the Account row's, so the two stacked selects read as siblings.
  control.innerHTML = `
    <span class="account-icon-badge"><i class="ph ph-ticket"></i></span>
    <span class="tracker-fields">
      <cc-select id="trackerKind" class="inline-select" aria-label="Ticket tracker">
        ${opt("", autoLabel)}${opt("shortcut", "Shortcut")}${opt("linear", "Linear")}${opt("trello", "Trello")}${opt("off", "None")}
      </cc-select>
      <input id="trackerWorkspace" class="inline-input" type="text" placeholder="${workspacePlaceholder(kind)}" value="${escapeHtml(workspace)}"${needsWorkspace(kind) ? "" : " hidden"}>
    </span>
  `;
  const select = document.getElementById("trackerKind") as CcSelectEl | null;
  const input = document.getElementById("trackerWorkspace") as HTMLInputElement | null;
  if (!select || !input) return;
  const save = async () => {
    const k = select.value;
    if (needsWorkspace(k) && !input.value.trim()) {
      input.placeholder = workspacePlaceholder(k);
      input.hidden = false;
      input.focus();
      return;
    }
    // A pasted board URL is reduced to its id, and anything else unusable is
    // refused here: saved as-is, every tr-N lookup would fail with no visible cause.
    const board = k === "trello" ? normalizeTrelloBoard(input.value) : null;
    if (k === "trello" && !board) {
      showToast("Trello board id: use the id from trello.com/b/<id>.");
      input.focus();
      return;
    }
    select.disabled = true;
    try {
      const id = proj?.id ?? (await api.ensureProject(cwd)).id;
      const workspace = k === "off" ? "" : (board ?? input.value.trim());
      const tracker = k ? { kind: k, workspace } : null;
      await api.updateProject(id, { tracker });
      forgetTicketTracker(cwd);
      showToast("Ticket links updated for new messages and turns.");
    } catch (e) {
      console.error("[project-settings] update tracker failed", e);
      showToast(`Could not update ticket tracker: ${e}`);
    } finally {
      await renderTrackerRow(cwd);
    }
  };
  select.onchange = () => {
    // A Shortcut/Linear slug is not a Trello board id, so crossing that line drops it.
    if ((select.value === "trello") !== (kind === "trello")) input.value = "";
    void save();
  };
  input.onchange = () => void save();
}

/** Which of Joe's browser profiles this project's chats drive in My browser
 *  mode. The row stays away where there is none to pick (the phone). */
export async function renderBrowserRow(cwd: string): Promise<void> {
  const field = document.getElementById("browserField");
  const control = document.getElementById("browserControl");
  if (!cwd || !field || !control) return;
  const [browsers, projects, settings] = await Promise.all([
    listBrowsers(),
    api.listProjects() as unknown as Promise<ProjectCfg[]>,
    api.getSettings().then((s) => (s ?? {}) as Record<string, unknown>),
  ]);
  const proj = projects.find((p) => p.path === cwd);
  const own = proj?.browser ?? "";
  field.hidden = !browsers.length && !own;
  if (field.hidden) return;
  const group = proj ? groupOfProject(listCachedRepoGroups(), proj.id) : null;
  // The blank choice saves no value, which inherits the group's even over an own pick.
  const groupBrowser = group?.defaults.browser ?? null;
  const blank = groupBrowser && group
    ? `${group.name} group (${browserLabel(browsers, groupBrowser)})`
    : `Default (${browserLabel(browsers, defaultBrowserId(settings))})`;
  const option = (id: string, label: string) => `<option value="${escapeHtml(id)}"${id === own ? " selected" : ""}>${escapeHtml(label)}</option>`;
  control.innerHTML = `
    <span class="account-icon-badge"><i class="ph ph-globe"></i></span>
    <cc-select id="projectBrowserSelect" class="inline-select" aria-label="Browser">
      ${option("", blank)}${browserOptions(browsers, own).map((o) => option(o.id, o.label)).join("")}
    </cc-select>
  `;
  const select = document.getElementById("projectBrowserSelect") as CcSelectEl | null;
  if (!select) return;
  select.onchange = () => {
    void (async () => {
      select.disabled = true;
      try {
        const id = proj?.id ?? (await api.ensureProject(cwd)).id;
        await api.updateProject(id, { browser: select.value || null });
        showToast("Browser updated for chats that have not opened a page yet.");
      } catch (e) {
        console.error("[project-settings] update browser failed", e);
        showToast(`Could not update the browser: ${e}`);
      } finally {
        await renderBrowserRow(cwd);
      }
    })();
  };
}

const TREE_CAP_DEFAULT = 4;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** What "Clean up now" did, as one line. */
export function cleanupSummary(r: CleanupReport): string {
  const left = `${plural(r.live_trees, "worktree")} left, ${formatBytes(r.real_bytes)} on disk.`;
  if (r.removed_trees === 0 && r.freed_bytes === 0) return `Nothing to clean up. ${left}`;
  const removed = r.removed_trees ? ` (${plural(r.removed_trees, "worktree")} removed)` : " (build folders)";
  return `Freed ${formatBytes(r.freed_bytes)}${removed}. ${left}`;
}

/** The project's worktree cap, and a "Clean up now" that removes the idle merged ones past it
 *  (and the aged ones) and says how much disk that gave back. The cleanup is a desktop-only
 *  daemon method, so the button is not drawn on the phone. */
export async function renderWorktreesRow(cwd: string): Promise<void> {
  const capInput = document.getElementById("treeCap") as HTMLInputElement | null;
  const button = document.getElementById("treeCleanup") as HTMLButtonElement | null;
  const result = document.getElementById("treeCleanupResult");
  if (!cwd || !capInput || !button || !result) return;
  // A figure from before a re-render (another cap, another project) no longer holds; a run
  // in flight keeps its place and writes its own line when it ends.
  if (!button.disabled) {
    result.hidden = true;
    result.textContent = "";
  }
  // The project this panel shows now: a run of another project that ends later stays silent.
  result.dataset.cwd = cwd;
  const projects = (await api.listProjects()) as unknown as ProjectCfg[];
  const proj = projects.find((p) => p.path === cwd);
  capInput.value = proj?.sub_tree_cap == null ? "" : String(proj.sub_tree_cap);
  capInput.placeholder = String(TREE_CAP_DEFAULT);
  capInput.onchange = () => {
    const raw = capInput.value.trim();
    const cap = raw === "" ? null : Number(raw);
    if (cap !== null && (!Number.isInteger(cap) || cap < 0 || cap > 99)) {
      capInput.value = proj?.sub_tree_cap == null ? "" : String(proj.sub_tree_cap);
      showToast("Worktrees to keep: a whole number from 0 to 99.");
      return;
    }
    void (async () => {
      capInput.disabled = true;
      try {
        const id = proj?.id ?? (await api.ensureProject(cwd)).id;
        await api.updateProject(id, { sub_tree_cap: cap });
        showToast(cap === 0 ? "Worktrees are no longer capped." : "Worktree cap updated.");
      } catch (e) {
        console.error("[project-settings] update worktree cap failed", e);
        showToast(`Could not update the worktree cap: ${e}`);
      } finally {
        capInput.disabled = false;
        await renderWorktreesRow(cwd);
      }
    })();
  };

  button.hidden = isRemote();
  const icon = button.querySelector("i");
  const label = button.querySelector(".ps-add-text");
  const showResult = (text: string, isError = false) => {
    if (result.dataset.cwd !== cwd) return;
    result.hidden = false;
    result.textContent = text;
    result.classList.toggle("is-error", isError);
  };
  button.onclick = () => {
    void (async () => {
      button.disabled = true;
      icon?.setAttribute("class", "ph ph-spinner-gap ps-spin");
      if (label) label.textContent = "Cleaning up...";
      result.hidden = true;
      try {
        showResult(cleanupSummary(await invoke<CleanupReport>("clean_up_worktrees", { cwd })));
      } catch (e) {
        console.error("[project-settings] clean up worktrees failed", e);
        showResult(`Could not clean up: ${e}`, true);
      } finally {
        button.disabled = false;
        icon?.setAttribute("class", "ph ph-broom");
        if (label) label.textContent = "Clean up now";
      }
    })();
  };
}
