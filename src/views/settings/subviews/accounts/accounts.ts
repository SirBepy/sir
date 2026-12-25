// Settings > Accounts: every account a chat can run on, in one flat list with
// the default on top, and the one Add account button (add-account-modal.ts).
// Rows are markup from account-list-rows.ts in a keyed list, so a refresh leaves
// an unchanged row alone and a new or removed one folds in or out. Menu items are
// handled by one delegate on the list; an API credit's items are bound per row.
// Which account each job runs on is its own page (models-providers/models-page.ts).

import { html, render } from "lit-html";
import { api } from "../../../../shared/api";
import type { Account, AccountIdentity, AuthState } from "../../../../shared/api";
import type { UsageRecord } from "../../../../shared/usage-history";
import { isApiCreditAccount, isCodexAccount, isEndpointAccount, isHarnessAccount, isPlanAccount } from "../../../../shared/account-chip";
import { openAddAccountModal } from "./add-account-modal";
import { openEditAccountModal } from "./edit-account-modal";
import { ensureCreditWatch, resetCreditRows, wireConnectConsoleLink, wireCreditRowMenus } from "./api-credit-rows";
import { accountListRowHtml, loadingRowsHtml, sortAccounts } from "./account-list-rows";
import { metersHtml, planMeters } from "./account-meters";
import { askConfirm } from "../../../../shared/confirm";
import { showToast } from "../../../../shared/toast";
import { wireKebabMenu, closeKebabMenu } from "../../../../shared/kebab-menu";
import { buildIdentitySurface, LOGIN_POLL_INTERVAL_MS, type IdentitySurfaceView } from "./wizard-logic";
import { visibleInterval } from "../../../../shared/visible-interval";
import { settingsHeader } from "../../ui";
import { isRemote } from "../../../../shared/transport";
import { patchKeyedList } from "../models-providers/keyed-list";
import { ensureProviderUsage, stopProviderUsage, wirePlanUsageSwitch } from "../models-providers/provider-usage-rows";
import { openEditEndpointModal, openReplaceEndpointKeyModal } from "../models-providers/provider-modals";
import "../../../../shared/account-chip.css";
import "../../../../shared/billing-chip.css";
import "../../../../shared/kebab-menu.css";
import "../models-providers/models-providers.css";
import "./accounts.css";

/** Each drawn row's kebab wiring, undone when the keyed list drops or redraws the row. */
let kebabDisposers = new Map<HTMLElement, () => void>();
// Only a refresh after the list has already loaded once (a user-triggered
// action) gets a toast on failure - the very first load shows the inline
// error card instead, so a broken backend doesn't double-surface.
let hasLoadedOnce = false;
/** Whether `#acc-list` holds keyed rows, or the loading, empty or error card that a row patch must clear first. */
let listHoldsRows = false;
let lastAccounts: Account[] = [];
let lastUsage: Record<string, UsageRecord> = {};
/** Counts refreshes and page cleanups: a read that comes back
 * behind a newer one, or after the page closed, is dropped, so it never paints
 * old rows or restarts the watches cleanup stopped. */
let refreshSeq = 0;
// Reauth spawns a detached /login terminal and returns immediately - nothing
// tells this view when the user finishes typing into it, so without a
// poller the list stays stale until the next manual refresh (the exact "I
// had to leave and come back" bug). One timer per account id, keyed so a
// second Reauth click on the same row replaces rather than stacks.
const REAUTH_POLL_TIMEOUT_MS = 5 * 60 * 1000;
let reauthPollers: Map<string, () => void> = new Map();

const LEDE_DESKTOP = "Every account a chat can run on, the default on top. Its picture is yours to set; the line under its name says which company it is.";
// The phone adds and lists only Claude's kinds: an API key never crosses that link.
const LEDE_PHONE = "Every account a chat can run on, the default on top. Accounts of other companies are added on the PC.";

function errorStateHtml(): string {
  return `
    <div class="v-empty">
      <i class="ph ph-warning v-empty-icon"></i>
      <div class="v-empty-title">Couldn't load accounts</div>
      <div class="v-empty-hint">Something went wrong talking to the backend.</div>
      <button class="btn-secondary" id="acc-retry-btn">Retry</button>
    </div>
  `;
}

const EMPTY_HTML = `
  <div class="v-empty">
    <i class="ph ph-user-circle-plus v-empty-icon"></i>
    <div class="v-empty-title">No accounts yet</div>
    <div class="v-empty-hint">Add one with the button above to start chats on it.</div>
  </div>`;

function wireRow(row: HTMLElement, root: HTMLElement): void {
  const btn = row.querySelector<HTMLButtonElement>(".acc-btn-kebab");
  const popover = row.querySelector<HTMLElement>(".menu-popover");
  if (btn && popover) kebabDisposers.set(row, wireKebabMenu(btn, popover));
  wireCreditRowMenus(row, root);
}

function unwireRow(row: HTMLElement): void {
  kebabDisposers.get(row)?.();
  kebabDisposers.delete(row);
}

function clearRows(list: HTMLElement): void {
  kebabDisposers.forEach((dispose) => dispose());
  kebabDisposers = new Map();
  list.innerHTML = "";
}

/** The plan rows' meters, repainted in place after each usage poll. */
function paintPlanUsage(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>(".acc-use[data-plan-for]").forEach((el) => {
    const id = el.dataset["planFor"];
    if (id) el.innerHTML = metersHtml(planMeters(lastUsage[id]));
  });
}

async function refreshList(root: HTMLElement): Promise<void> {
  const list = root.querySelector<HTMLElement>("#acc-list");
  if (!list) return;
  const seq = ++refreshSeq;

  let accounts: Account[] = [];
  let defaultAccountId: string | null = null;
  let identities: Record<string, AccountIdentity | null> = {};
  let authStates: Record<string, AuthState> = {};
  let loadError = false;
  try {
    accounts = await api.listAccounts();
    const settings = await api.getSettings();
    defaultAccountId = (settings?.["default_account_id"] as string | null | undefined) ?? null;
    // An API-credit, Endpoint or Google/ChatGPT account has no Claude login to
    // read an identity from, and the phone may not read one at all (the remote
    // transport refuses get_account_identity): asking would reject and turn the
    // list into the error card. A plan row with no identity reads its stored tier.
    const readIdentity = (a: Account): Promise<AccountIdentity | null> | null =>
      isPlanAccount(a) && !isRemote() ? api.getAccountIdentity(a.id) : null;
    const [fetched, authStateMap, usage] = await Promise.all([
      Promise.all(accounts.map(readIdentity)),
      api.getAuthStateMap(),
      api.getUsageMap(),
    ]);
    if (seq !== refreshSeq) return;
    identities = Object.fromEntries(accounts.map((a, i) => [a.id, fetched[i] ?? null]));
    authStates = authStateMap;
    lastUsage = usage;
  } catch (e) {
    if (seq !== refreshSeq) return;
    console.error("[settings-accounts] refreshList failed", e);
    loadError = true;
    if (hasLoadedOnce) showToast("Couldn't refresh accounts - see the console.");
  }

  list.removeAttribute("aria-busy");
  if (loadError) {
    // A failed refresh after a good load keeps the rows it already shows.
    if (hasLoadedOnce && listHoldsRows) return;
    clearRows(list);
    listHoldsRows = false;
    list.innerHTML = errorStateHtml();
    list.querySelector<HTMLButtonElement>("#acc-retry-btn")?.addEventListener("click", () => void refreshList(root));
    return;
  }
  const animate = hasLoadedOnce && listHoldsRows;
  hasLoadedOnce = true;
  lastAccounts = accounts;

  // The phone has no Endpoint or Google/ChatGPT path, so it never lists one even when the PC has some.
  const shown = sortAccounts(isRemote() ? accounts.filter((a) => !isEndpointAccount(a) && !isHarnessAccount(a)) : accounts, defaultAccountId);
  if (shown.length === 0) {
    clearRows(list);
    listHoldsRows = false;
    list.innerHTML = EMPTY_HTML;
  } else {
    if (!listHoldsRows) clearRows(list);
    listHoldsRows = true;
    const surfaces: Record<string, IdentitySurfaceView> = Object.fromEntries(
      shown.filter(isPlanAccount).map((a) => [a.id, buildIdentitySurface(a, identities[a.id] ?? null, authStates[a.id])]),
    );
    patchKeyedList(
      list,
      shown.map((a) => ({ key: a.id, html: accountListRowHtml(a, { defaultAccountId, surface: surfaces[a.id], usage: lastUsage[a.id] }) })),
      { onRow: (row) => wireRow(row, root), onGone: unwireRow },
      animate,
    );
  }
  ensureCreditWatch(root, accounts);
  if (!isRemote()) ensureProviderUsage(root, accounts);
}

/** One delegate for every row's menu items, so a row the keyed list kept keeps working. */
async function runMenuItem(root: HTMLElement, item: HTMLElement): Promise<void> {
  const id = item.dataset["id"];
  const account = lastAccounts.find((a) => a.id === id);
  if (!id || !account) return;
  const act = item.dataset["act"];
  const has = (cls: string): boolean => item.classList.contains(cls);
  try {
    if (has("acc-menu-edit")) {
      if (await openEditAccountModal(account)) await refreshList(root);
    } else if (has("acc-menu-default")) {
      await api.setDefaultAccount(id);
      await refreshList(root);
    } else if (has("acc-menu-logout")) {
      await api.logoutAccount(id);
      await refreshList(root);
    } else if (has("acc-menu-reauth")) {
      const before = await api.getAccountIdentity(id).catch(() => null);
      await api.reauthAccount(id);
      showToast("A terminal opened for /login - this screen will refresh itself once you finish.");
      startReauthPoll(root, id, before?.tokenExpiresAt ?? null);
    } else if (has("acc-menu-remove")) {
      const prompt = isApiCreditAccount(account)
        ? `Remove ${account.label}? Chats can no longer be started on it.`
        : `Remove ${account.label}? This deletes its profile folder (and its browser/cookie login) - it never touches ~/.claude.`;
      if (!(await askConfirm(prompt, { confirmLabel: "Remove" }))) return;
      await api.removeAccount(id);
      await refreshList(root);
    } else if (act === "edit") {
      if (await openEditEndpointModal(account)) await refreshList(root);
    } else if (act === "key") {
      if (await openReplaceEndpointKeyModal(account)) showToast("API key replaced.");
    } else if (act === "remove" && isHarnessAccount(account)) {
      const codex = isCodexAccount(account);
      const text = `Remove ${account.label}? Chats on it can no longer be started. Your ${codex ? "Codex" : "Antigravity"} sign-in stays as it is.`;
      if (!(await askConfirm(text, { confirmLabel: "Remove" }))) return;
      await (codex ? api.harnessRemoveCodex() : api.harnessRemoveGoogle());
      await refreshList(root);
    } else if (act === "remove") {
      const text = `Remove ${account.label}? Its stored key is deleted. A role that uses it goes back to the default.`;
      if (!(await askConfirm(text, { confirmLabel: "Remove" }))) return;
      await api.removeAccount(id);
      await refreshList(root);
    }
  } catch (e) {
    console.error("[settings-accounts] menu action failed", item.className, act, e);
    showToast(e instanceof Error ? e.message : String(e));
  }
}

/** Polls an account's identity (whileHidden: true - the whole point is
 * noticing while the user is over in the spawned /login terminal, not this
 * window) until its token is refreshed, then auto-refreshes the list in
 * place. Self-disposes on success, timeout, or a repeat Reauth click. */
function startReauthPoll(root: HTMLElement, accountId: string, baselineTokenExpiresAt: bigint | null): void {
  reauthPollers.get(accountId)?.();

  const startedAt = Date.now();
  const dispose = visibleInterval(
    () => {
      void (async () => {
        if (Date.now() - startedAt > REAUTH_POLL_TIMEOUT_MS) {
          dispose();
          reauthPollers.delete(accountId);
          return;
        }
        let identity: AccountIdentity | null = null;
        try { identity = await api.getAccountIdentity(accountId); }
        catch { return; }
        if (!identity || identity.tokenExpiresAt == null || identity.tokenExpiresAt === baselineTokenExpiresAt) return;
        dispose();
        reauthPollers.delete(accountId);
        await refreshList(root);
        showToast("Logged in - identity refreshed.");
      })();
    },
    LOGIN_POLL_INTERVAL_MS,
    { whileHidden: true, reason: "detect /login completion in the spawned reauth terminal while this window is unfocused" },
  );
  reauthPollers.set(accountId, dispose);
}

/** Opens the Add account modal; the list refreshes once an account was added. */
async function addAccount(root: HTMLElement): Promise<void> {
  const remote = isRemote();
  const [accounts, codexInstalled, agyInstalled] = await Promise.all([
    api.listAccounts(),
    remote ? false : api.harnessCodexInstalled().catch(() => false),
    remote ? false : api.harnessAgyInstalled().catch(() => false),
  ]);
  const created = await openAddAccountModal({ accounts, remote, codexInstalled, agyInstalled });
  if (created) await refreshList(root);
}

// ── Page ──────────────────────────────────────────────────────────────────

export async function renderAccountsSettingsView(root: HTMLElement): Promise<() => void> {
  const remote = isRemote();
  hasLoadedOnce = false;
  listHoldsRows = false;
  lastAccounts = [];
  lastUsage = {};
  render(template(remote), root);
  const list = root.querySelector<HTMLElement>("#acc-list")!;
  // Quiet placeholder rows until the first read lands, so the page is never blank.
  list.innerHTML = loadingRowsHtml();

  wirePlanUsageSwitch(list, (message) => showToast(message));

  // One Add open at a time: a second click while the modal is up would stack two.
  let adding = false;
  const addBtn = root.querySelector<HTMLButtonElement>("#acc-add-btn");
  addBtn?.addEventListener("click", () => {
    if (adding) return;
    adding = true;
    void addAccount(root)
      .catch((err) => {
        console.error("[settings-accounts] add account failed", err);
        showToast(err instanceof Error ? err.message : String(err));
      })
      .finally(() => { adding = false; });
  });

  list.addEventListener("click", (e) => {
    const item = (e.target as HTMLElement).closest<HTMLElement>(".menu-item");
    if (!item || item.matches(".acc-menu-connect-console, .acc-menu-replace-key, .acc-menu-refresh-credit")) return;
    list.querySelectorAll<HTMLElement>(".menu-popover:not(.hidden)").forEach((p) => closeKebabMenu(p));
    void runMenuItem(root, item);
  });

  // Outside-click/Escape/arrow-key handling is each row's own wireKebabMenu
  // instance; this capture listener only adds one-open-at-a-time - it closes
  // every other row's popover before a kebab's own bubble-phase click handler
  // (set by wireKebabMenu) toggles it.
  const onKebabClickCapture = (e: MouseEvent) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>(".acc-btn-kebab");
    if (!btn) return;
    const thisMenu = btn.nextElementSibling as HTMLElement | null;
    list.querySelectorAll<HTMLElement>(".menu-popover:not(.hidden)").forEach((menu) => {
      if (menu !== thisMenu) closeKebabMenu(menu);
    });
  };
  list.addEventListener("click", onKebabClickCapture, true);

  resetCreditRows();
  stopProviderUsage();
  const unwireConnectLink = wireConnectConsoleLink(list, root);
  // Plan meters follow each usage poll without rebuilding any row.
  const unlistenUsage = api.onUsageUpdated(() => {
    void api.getUsageMap({ background: true }).then((map) => { lastUsage = map; paintPlanUsage(root); });
  });

  try { await refreshList(root); }
  catch (e) { console.error("[settings-accounts] initial render failed", e); }

  return () => {
    refreshSeq++;
    list.removeEventListener("click", onKebabClickCapture, true);
    unwireConnectLink();
    unlistenUsage();
    resetCreditRows();
    stopProviderUsage();
    kebabDisposers.forEach((dispose) => dispose());
    kebabDisposers = new Map();
    reauthPollers.forEach((dispose) => dispose());
    reauthPollers = new Map();
  };
}

function template(remote: boolean) {
  return html`
    <div class="view view-settings-accounts view-settings-models-providers">
      <div class="mp-page" id="mp-page">
        ${settingsHeader("Accounts")}
        <div class="view-body">
          <div class="view-body-inner mp-inner">
            <div class="acc-toprow">
              <p class="acc-explainer">${remote ? LEDE_PHONE : LEDE_DESKTOP}</p>
              <button type="button" class="btn-primary acc-add-btn" id="acc-add-btn"><i class="ph ph-plus"></i> Add account</button>
            </div>
            <div id="acc-list" class="acc-list" aria-busy="true" aria-label="Accounts"></div>
          </div>
        </div>
      </div>
    </div>
  `;
}
