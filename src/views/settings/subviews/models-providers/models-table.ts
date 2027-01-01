// The one models table of Settings > Models & effort: a row per chat kind and
// job (shared/routing-kinds.ts) with its account, model and effort changed in
// place. Markup only; models-providers.ts turns a cell's change into a rule.
// A cell left on the default reads the value it runs on today, marked
// "(default)", so a row never shows a value nothing enforces.
// The New chat row's model and effort are Settings' app-wide `defaultModel` and
// `defaultEffort` (what a new chat opens on), not a rule: the same keys Chat
// defaults wrote before this row replaced it, so a stored value reads the same.

import type { Account, RouteRule, RoutingConfig } from "../../../../types/ipc.generated";
import { escapeHtml } from "../../../../shared/escape-html";
import { EFFORTS, modelDisplayLabel } from "../../../../shared/effort-presets";
import { isJobKind, ROUTING_KIND_GROUPS, ROUTING_KINDS, type RoutingKindMeta } from "../../../../shared/routing-kinds";
import { canRunKind, effortChoices, effortFill, isEndpoint, modelChoices, ownModelLabel, readRule } from "../../../../shared/routing-rules";
import { selectHtml, type SelectOption } from "../../ui";
import { badgeHtml, defaultFor, pipsHtml, ruleView, type DefaultSpec } from "./role-cards";

/** The one kind whose model and effort are Settings' new-chat default instead of a rule. */
export const NEW_CHAT_KIND = "new_chat";

export interface TableCtx {
  accounts: readonly Account[];
  claudeModels: readonly string[];
  defaults?: DefaultSpec;
  /** Settings' `defaultModel` / `defaultEffort` as `readGlobalDefault` reads them: the New chat row's values. */
  newChat: { model: string; effort: string };
  /** The phone: model and effort are live, the account is shown but disabled, and no caret opens the sheet (limits and ranges are set on the PC). */
  remote?: boolean;
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const dflt = (label: string): string => `${label} (default)`;

function modelName(account: Account | undefined, id: string): string {
  if (isEndpoint(account)) return id;
  return ownModelLabel(account, id) ?? modelDisplayLabel(id);
}

interface Cell {
  options: SelectOption[];
  selected: string;
  /** The cell runs on the default: drawn muted. */
  isDefault: boolean;
}

function accountCell(kind: RoutingKindMeta, rule: RouteRule | undefined, ctx: TableCtx): Cell {
  const def = defaultFor(ctx.defaults, kind.id);
  const job = isJobKind(kind.id);
  // A job with no account runs on its main chat's; a chat on Settings' default account.
  const first = job ? "Same as main chat" : def?.account ? dflt(def.account.label) : "Default account";
  const options: SelectOption[] = [{ value: "", label: first }, ...ctx.accounts.filter((a) => canRunKind(a, kind.id)).map((a) => ({ value: a.id, label: a.label }))];
  const id = rule?.account_id ?? "";
  if (id && !options.some((o) => o.value === id)) options.push({ value: id, label: "Removed account" });
  return { options, selected: id, isDefault: !id };
}

function modelCell(kind: RoutingKindMeta, rule: RouteRule | undefined, account: Account | undefined, ctx: TableCtx): Cell {
  if (kind.id === NEW_CHAT_KIND) {
    const list = [...ctx.claudeModels];
    // A default no longer offered (a removed custom model) stays selectable, as Chat defaults kept it.
    if (!list.includes(ctx.newChat.model)) list.push(ctx.newChat.model);
    return { options: list.map((m) => ({ value: m, label: modelDisplayLabel(m) })), selected: ctx.newChat.model, isDefault: false };
  }
  const def = defaultFor(ctx.defaults, kind.id);
  // A rule on an Endpoint account with no model runs that account's own default, which this page cannot name.
  // A rule on a Google account with no model runs that account's own default model, which the default spec (a Claude tier) cannot name.
  const first = def?.model && !isEndpoint(account) && account?.kind !== "harness" ? dflt(modelDisplayLabel(def.model)) : "Default model";
  const options: SelectOption[] = [{ value: "", label: first }, ...modelChoices(account, ctx.claudeModels).map((m) => ({ value: m, label: modelName(account, m) }))];
  const m = rule?.model ?? "";
  // A typed Endpoint id off the account's list (set in the sheet) still shows as itself.
  if (m && !options.some((o) => o.value === m)) options.push({ value: m, label: m });
  return { options, selected: m, isDefault: !m };
}

function effortCell(kind: RoutingKindMeta, rule: RouteRule | undefined, account: Account | undefined, ctx: TableCtx): Cell {
  if (kind.id === NEW_CHAT_KIND) {
    return { options: EFFORTS.map((e) => ({ value: e, label: cap(e) })), selected: ctx.newChat.effort, isDefault: false };
  }
  const def = defaultFor(ctx.defaults, kind.id);
  const first = def ? dflt(cap(def.effort)) : "Default effort";
  const options: SelectOption[] = [{ value: "", label: first }, ...effortChoices(account, rule?.model).map((e) => ({ value: e, label: cap(e) }))];
  const e = rule?.effort ?? "";
  return { options, selected: e, isDefault: !e };
}

function cellSelect(kind: RoutingKindMeta, cell: "account" | "model" | "effort", c: Cell, disabled: boolean): string {
  const html = selectHtml({ className: "mp-cell-sel", dataset: { cell }, options: c.options, selected: c.selected });
  // aria-label names the row, since the column heading is not read with the control.
  const label = `${kind.label} ${cell}`;
  return html.replace("<cc-select", `<cc-select aria-label="${escapeHtml(label)}"${disabled ? " disabled" : ""}`);
}

/** One row: what it is, then account, model and effort as dropdowns, then the caret to the limit and range. */
export function tableRowHtml(kind: RoutingKindMeta, rule: RouteRule | undefined, ctx: TableCtx): string {
  const def = defaultFor(ctx.defaults, kind.id);
  const v = ruleView(rule, ctx.accounts, def);
  const account = rule?.account_id ? ctx.accounts.find((a) => a.id === rule.account_id) : undefined;
  const acc = accountCell(kind, rule, ctx);
  const mod = modelCell(kind, rule, account, ctx);
  const eff = effortCell(kind, rule, account, ctx);
  // The badge and bars show what the row runs on, so a field left on its default reads the default's account and effort.
  const runsOn = rule?.account_id ? account ?? null : def?.account ?? null;
  const effort = kind.id === NEW_CHAT_KIND ? ctx.newChat.effort : rule?.effort ?? def?.effort;
  const fill = effortFill(effort, runsOn ?? undefined, rule?.model);
  // A New chat rule stored with its own model or effort still decides a chat another chat starts without naming one.
  const legacy = kind.id === NEW_CHAT_KIND && (rule?.model || rule?.effort)
    ? `<span class="mp-then" title="A chat another chat starts without naming a model opens on this. Picking this row's model or effort clears it."><i class="ph ph-robot"></i>Started by a chat: ${escapeHtml([rule?.model ? modelName(account, rule.model) : "", rule?.effort ? cap(rule.effort) : ""].filter(Boolean).join(", "))}</span>`
    : "";
  const chips = rule
    ? `${legacy}${v.fallbackChip ? `<span class="mp-then" title="${escapeHtml(v.fallbackText)}"><i class="ph ${v.fallbackIcon}"></i>${escapeHtml(v.fallbackChip)}</span>` : ""}${v.flexible ? `<span class="mp-then" title="${escapeHtml(v.flexibleText)}"><i class="ph ph-arrows-down-up"></i>Main chat can adjust</span>` : ""}`
    : "";
  const remote = ctx.remote === true;
  const caret = remote ? "" : `<button type="button" class="icon-btn-sq mp-row-go" data-kind="${escapeHtml(kind.id)}" title="At its limit, and how far the main chat may move it" aria-label="${escapeHtml(kind.label)}: limit and range"><i class="ph ph-caret-right"></i></button>`;
  return `<div class="mp-tr" data-kind="${escapeHtml(kind.id)}" role="row">
    <span class="mp-k" role="rowheader"><span class="mp-rb"><i class="${escapeHtml(kind.icon)}"></i></span><span class="t"><b>${escapeHtml(kind.label)}</b><small>${escapeHtml(kind.blurb)}</small></span></span>
    <span class="mp-cell mp-c-acc${acc.isDefault ? " is-dflt" : ""}" role="cell">${badgeHtml(runsOn)}${cellSelect(kind, "account", acc, remote)}</span>
    <span class="mp-cell mp-c-mod${mod.isDefault ? " is-dflt" : ""}" role="cell">${cellSelect(kind, "model", mod, false)}</span>
    <span class="mp-cell mp-c-eff${eff.isDefault ? " is-dflt" : ""}" role="cell">${pipsHtml(fill.filled, fill.of)}${cellSelect(kind, "effort", eff, false)}</span>
    ${caret}
    ${chips ? `<span class="mp-chip-row">${chips}</span>` : ""}
  </div>`;
}

/** The whole table for one payment group: the column heads, then both groups of rows. */
export function modelsTableHtml(group: string, routing: RoutingConfig | undefined, ctx: TableCtx): string {
  return `<div class="mp-th" role="row"><span role="columnheader">Chat or job</span><span role="columnheader">Account</span><span role="columnheader">Model</span><span role="columnheader">Effort</span><span></span></div>
    ${ROUTING_KIND_GROUPS.map((g) => `<div class="mp-tgt" role="row"><span role="columnheader">${escapeHtml(g.title)}</span></div>${ROUTING_KINDS.filter((k) => k.group === g.id)
      .map((k) => tableRowHtml(k, readRule(routing, group, k.id), ctx)).join("")}`).join("")}`;
}

/** The table before accounts and rules have loaded: every row's name, with quiet bars where its values will be. */
export function modelsTableLoadingHtml(): string {
  const bar = `<span class="v-skeleton mp-skel"></span>`;
  return `<div class="mp-th" role="row"><span role="columnheader">Chat or job</span><span role="columnheader">Account</span><span role="columnheader">Model</span><span role="columnheader">Effort</span><span></span></div>
    ${ROUTING_KIND_GROUPS.map((g) => `<div class="mp-tgt" role="row"><span role="columnheader">${escapeHtml(g.title)}</span></div>${ROUTING_KINDS.filter((k) => k.group === g.id)
      .map((k) => `<div class="mp-tr is-loading" data-kind="${escapeHtml(k.id)}" role="row">
        <span class="mp-k" role="rowheader"><span class="mp-rb"><i class="${escapeHtml(k.icon)}"></i></span><span class="t"><b>${escapeHtml(k.label)}</b><small>${escapeHtml(k.blurb)}</small></span></span>
        <span class="mp-cell mp-c-acc">${bar}</span><span class="mp-cell mp-c-mod">${bar}</span><span class="mp-cell mp-c-eff">${bar}</span>
      </div>`).join("")}`).join("")}`;
}
