// One row of the flat Settings > Accounts list, for every kind of account: the
// avatar its owner picked, the name (and "default"), one line saying which
// company it is, a warning only when a sign-in is about to break, the usage
// meters and the menu. Pure markup: accounts.ts owns the wiring and puts each
// row in the keyed list (models-providers/keyed-list.ts), which wraps it.
//
// Menu items keep the hooks the page already wires: a Claude plan's and an API
// credit's items by class, an Endpoint's or a Google/ChatGPT account's by
// `data-act` through one delegate. "Edit" (name, icon and colour) is the same
// class on every kind.

import type { Account } from "../../../../shared/api";
import type { UsageRecord } from "../../../../shared/usage-history";
import { tierLabel, type IdentitySurfaceView } from "./wizard-logic";
import { escapeHtml } from "../../../../shared/escape-html";
import { accountIconBadgeHtml, isApiCreditAccount, isCodexAccount, isEndpointAccount, isHarnessAccount, isPlanAccount } from "../../../../shared/account-chip";
import { accountLook, PROVIDER_META } from "../../../../shared/provider-meta";
import { harnessMetersHtml, providerUsageSlotHtml } from "../models-providers/provider-usage-rows";
import { creditStatusHtml, creditStatusNow } from "./api-credit-rows";
import { creditMeters, metersHtml, planMeters } from "./account-meters";

/** The host of a base URL, for an Endpoint row's line; the whole string when it does not parse. */
export function hostOf(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

export interface RowCtx {
  defaultAccountId: string | null;
  /** A Claude plan's live identity read (email, tier, warning). */
  surface?: IdentitySurfaceView;
  /** A Claude plan's latest usage read. */
  usage?: UsageRecord;
}

/** The default first, then the rest in the order they were added. */
export function sortAccounts<T extends { id: string }>(accounts: readonly T[], defaultAccountId: string | null): T[] {
  const first = accounts.filter((a) => a.id === defaultAccountId);
  return [...first, ...accounts.filter((a) => a.id !== defaultAccountId)];
}

/** The line under the name: which company and plan it is. An API-credit row's line is its repainted figures instead. */
export function companyLine(a: Account, surface?: IdentitySurfaceView): string {
  const { plan, email } = companyParts(a, surface);
  return email ? `${plan} · ${email}` : plan;
}

/** The same line as markup: a plan's email sits in its own span, which the phone drops for room. */
function companyLineHtml(a: Account, surface?: IdentitySurfaceView): string {
  const { plan, email } = companyParts(a, surface);
  return escapeHtml(plan) + (email ? `<span class="acc-email"> · ${escapeHtml(email)}</span>` : "");
}

function companyParts(a: Account, surface?: IdentitySurfaceView): { plan: string; email: string | null } {
  if (isHarnessAccount(a)) {
    const tier = a.harness?.tier ? ` ${a.harness.tier}` : "";
    return { plan: isCodexAccount(a) ? `ChatGPT${tier}, through Codex` : `Google${tier}, through Antigravity`, email: null };
  }
  if (isEndpointAccount(a)) {
    const name = PROVIDER_META[a.endpoint?.preset ?? "custom"].label;
    return { plan: a.endpoint?.base_url ? `${name} · ${hostOf(a.endpoint.base_url)}` : name, email: null };
  }
  const tier = surface?.tierLabel;
  return {
    plan: tier && tier !== tierLabel(null) ? `Claude ${tier}` : "Claude plan",
    email: (surface?.loggedInAsEmail ?? a.email) || null,
  };
}

function item(cls: string, icon: string, text: string, id: string, act?: string, danger = false): string {
  const actAttr = act ? ` data-act="${act}"` : "";
  return `<button class="menu-item${danger ? " danger" : ""}${cls ? ` ${cls}` : ""}"${actAttr} data-id="${id}"><i class="ph ${icon}"></i> ${text}</button>`;
}

const SEP = `<div class="menu-sep"></div>`;

function menuHtml(a: Account, isDefault: boolean): string {
  const id = escapeHtml(a.id);
  const edit = item("acc-menu-edit", "ph-pencil-simple", "Edit", id);
  if (isApiCreditAccount(a)) {
    return edit
      + item("acc-menu-connect-console", "ph-link", "Connect Console", id)
      + item("acc-menu-replace-key", "ph-key", "Replace API key", id)
      + item("acc-menu-refresh-credit", "ph-arrow-clockwise", "Refresh balance", id)
      + SEP + item("acc-menu-remove", "ph-trash", "Remove", id, undefined, true);
  }
  if (isEndpointAccount(a)) {
    return edit
      + item("", "ph-plugs-connected", "Connection", id, "edit")
      + item("", "ph-key", "Replace API key", id, "key")
      + SEP + item("", "ph-trash", "Remove", id, "remove", true);
  }
  if (isHarnessAccount(a)) return edit + SEP + item("", "ph-trash", "Remove", id, "remove", true);
  return edit
    + (isDefault ? "" : item("acc-menu-default", "ph-star", "Set as default", id))
    + item("acc-menu-reauth", "ph-arrow-clockwise", "Reauth", id)
    + SEP
    + item("acc-menu-logout", "ph-sign-out", "Log out", id)
    + item("acc-menu-remove", "ph-trash", "Remove", id, undefined, true);
}

/** The meters slot. Google, ChatGPT and API-credit slots are repainted in place as their figures arrive. */
function metersSlotHtml(a: Account, ctx: RowCtx): string {
  const id = escapeHtml(a.id);
  if (isApiCreditAccount(a)) return `<span class="acc-use" data-credit-for="${id}">${metersHtml(creditMeters(creditStatusNow(a.id)))}</span>`;
  if (isHarnessAccount(a)) {
    const provider = isCodexAccount(a) ? "codex" : "google";
    return `<span class="acc-use" data-harness-for="${id}" data-provider="${provider}">${harnessMetersHtml(a.id, provider)}</span>`;
  }
  if (isPlanAccount(a)) return `<span class="acc-use" data-plan-for="${id}">${metersHtml(planMeters(ctx.usage))}</span>`;
  // An Endpoint's figures are a balance or a key cap, told in words on its line.
  return `<span class="acc-use"></span>`;
}

export function accountListRowHtml(a: Account, ctx: RowCtx): string {
  const id = escapeHtml(a.id);
  const isDefault = isPlanAccount(a) && a.id === ctx.defaultAccountId;
  const label = escapeHtml(a.label);
  const lines = isApiCreditAccount(a)
    ? `<span class="acc-credit" data-id="${id}">${creditStatusHtml(a.id, creditStatusNow(a.id))}</span>`
    : `<span class="acc-sub">${companyLineHtml(a, ctx.surface)}</span>`
      + (isEndpointAccount(a) ? providerUsageSlotHtml(a) : "")
      + (ctx.surface?.warningMessage ? `<span class="acc-drift-warning"><i class="ph ph-warning"></i> ${escapeHtml(ctx.surface.warningMessage)}</span>` : "");
  return `<div class="acc-row" data-id="${id}" style="--acc:${escapeHtml(accountLook(a).colour)}">
    ${accountIconBadgeHtml(a)}
    <span class="acc-info">
      <span class="acc-label"><span class="acc-name">${label}</span>${isDefault ? `<span class="acc-default-badge">default</span>` : ""}</span>
      ${lines}
    </span>
    ${metersSlotHtml(a, ctx)}
    <span class="acc-actions"><div class="menu-anchor">
      <button class="icon-btn acc-btn-kebab" data-id="${id}" title="More options" aria-label="More options for ${label}"><i class="ph ph-dots-three-vertical"></i></button>
      <div class="menu-popover hidden" data-id="${id}">${menuHtml(a, isDefault)}</div>
    </div></span>
  </div>`;
}

/** Placeholder rows while the first read is in flight, so the page is never blank. */
export function loadingRowsHtml(count = 3): string {
  return Array.from({ length: count }, () => `<div class="v-skeleton acc-row-skeleton" aria-hidden="true"></div>`).join("");
}
