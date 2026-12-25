// The live parts of a Settings > Accounts row for the account kind whose chats
// bill the Max plan's monthly API credit (the row itself is account-list-rows.ts).
// They have no OAuth login, so no Reauth and never "default"; the figures come
// from the Console (api-credit-watch.ts), and Connect Console is their one login.

import { escapeHtml } from "../../../../shared/escape-html";
import { api } from "../../../../shared/api";
import type { Account } from "../../../../shared/api";
import { apiCreditLine } from "../../../../shared/api-credit-format";
import { creditMeters, metersHtml } from "./account-meters";
import { ensureApiCreditWatch, type ApiCreditStatusMap } from "../../../../shared/api-credit-watch";
import { showToast } from "../../../../shared/toast";
import type { ApiCreditStatus } from "../../../../types/ipc.generated";
import { openReplaceApiKeyModal } from "./add-api-credit-modal";

/** Latest Console figures per account id, fed by the credit watch. */
let creditStatuses: ApiCreditStatusMap = {};
/** Live subscription to those figures. Started only once an API-credit account
 * is in the list, so a subscription-only setup never asks for them. */
let stopCreditWatch: (() => void) | null = null;
/** Accounts with a Console login window open, so a second click can't open another. */
const connectingConsole = new Set<string>();

/** An API-credit row's lines under its name: which kind it is and its Console
 * figures, the Connect Console fix beside an error, and a warning only when new
 * turns are paused. Repainted in place as figures arrive. */
export function creditStatusHtml(id: string, status: ApiCreditStatus | undefined): string {
  const line = apiCreditLine(status);
  const connect = line.needsConnect
    ? ` <button type="button" class="acc-link-btn acc-credit-connect" data-id="${escapeHtml(id)}">Connect Console</button>`
    : "";
  return [
    `<span class="acc-sub">Claude API credit${line.figures ? ` &middot; ${escapeHtml(line.figures)}` : ""}</span>`,
    line.error ? `<span class="acc-sub">${escapeHtml(line.error)}${connect}</span>` : "",
    line.blockReason ? `<span class="acc-drift-warning"><i class="ph ph-warning"></i> ${escapeHtml(line.blockReason)}</span>` : "",
  ].join("");
}

/** The figures last read for an account, so a list rebuild draws them at once instead of waiting for the next read. */
export function creditStatusNow(id: string): ApiCreditStatus | undefined {
  return creditStatuses[id];
}

/** Repaints the status lines in place: figures arrive on a 5 minute cycle and
 * after each turn, and a full list rebuild would rebuild every row's menu. */
function paintCreditStatuses(root: HTMLElement): void {
  root.querySelectorAll<HTMLElement>(".acc-credit[data-id]").forEach((el) => {
    const id = el.dataset["id"];
    if (id) el.innerHTML = creditStatusHtml(id, creditStatuses[id]);
  });
  root.querySelectorAll<HTMLElement>(".acc-use[data-credit-for]").forEach((el) => {
    const id = el.dataset["creditFor"];
    if (id) el.innerHTML = metersHtml(creditMeters(creditStatuses[id]));
  });
}

async function connectConsole(root: HTMLElement, accountId: string): Promise<void> {
  if (connectingConsole.has(accountId)) return;
  connectingConsole.add(accountId);
  showToast("A browser window opened for platform.claude.com. Sign in there and this row updates itself.");
  try {
    creditStatuses = { ...creditStatuses, [accountId]: await api.connectConsoleLogin(accountId) };
    paintCreditStatuses(root);
  } catch (e) {
    console.error("[settings-accounts] connectConsoleLogin failed", e);
    showToast(e instanceof Error ? e.message : String(e));
  } finally {
    connectingConsole.delete(accountId);
  }
}

async function replaceKey(root: HTMLElement, account: { id: string; label: string }): Promise<void> {
  if (!(await openReplaceApiKeyModal(account))) return;
  showToast("API key replaced");
  void refreshCredit(root, account.id);
}

async function refreshCredit(root: HTMLElement, accountId: string): Promise<void> {
  try {
    creditStatuses = { ...creditStatuses, [accountId]: await api.refreshApiCreditStatus(accountId) };
    paintCreditStatuses(root);
  } catch (e) {
    console.error("[settings-accounts] refreshApiCreditStatus failed", e);
    showToast(e instanceof Error ? e.message : String(e));
  }
}

/** Called after each list rebuild; subscribes once an API-credit account exists. */
export function ensureCreditWatch(root: HTMLElement, accounts: readonly Account[]): void {
  stopCreditWatch = ensureApiCreditWatch(stopCreditWatch, accounts, (map) => {
    creditStatuses = map;
    paintCreditStatuses(root);
  });
}

/** Binds the kebab items of the freshly rebuilt rows. */
export function wireCreditRowMenus(list: HTMLElement, root: HTMLElement): void {
  list.querySelectorAll<HTMLButtonElement>(".acc-menu-connect-console").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.id;
      if (id) void connectConsole(root, id);
    });
  });

  list.querySelectorAll<HTMLButtonElement>(".acc-menu-replace-key").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.id;
      const label = btn.closest(".acc-row")?.querySelector(".acc-name")?.textContent ?? "this account";
      if (id) void replaceKey(root, { id, label });
    });
  });

  list.querySelectorAll<HTMLButtonElement>(".acc-menu-refresh-credit").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.id;
      if (id) void refreshCredit(root, id);
    });
  });
}

/** The inline "Connect Console" link sits inside a status line that is
 * repainted in place, so it is delegated on the stable list rather than bound
 * per render. Returns the disposer. */
export function wireConnectConsoleLink(list: HTMLElement | null, root: HTMLElement): () => void {
  const onConnectClick = (e: MouseEvent) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>(".acc-credit-connect")?.dataset["id"];
    if (id) void connectConsole(root, id);
  };
  list?.addEventListener("click", onConnectClick);
  return () => list?.removeEventListener("click", onConnectClick);
}

/** Drops the live subscription and the cached figures; run on mount and unmount. */
export function resetCreditRows(): void {
  stopCreditWatch?.();
  stopCreditWatch = null;
  creditStatuses = {};
}
