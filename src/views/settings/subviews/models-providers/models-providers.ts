// Settings > Models & effort (pc-1833 phase 2a, one table since pc-2044): the
// routing rules of one payment group at a time, a row per chat kind and job.
// Rules live in `Settings.routing.groups` (daemon side: src/routing/,
// docs/architecture/providers.md). The New chat row's model and effort are the
// app-wide `defaultModel` / `defaultEffort` keys instead (models-table.ts says
// why). The page (models-page.ts) draws the markup (who-does-what.ts) and mounts this.

import { api } from "../../../../shared/api";
import type { Account } from "../../../../shared/api";
import type { RouteRule, RoutingConfig } from "../../../../types/ipc.generated";
import { escapeHtml } from "../../../../shared/escape-html";
import { readGlobalDefault, readModels } from "../../../../shared/effort-presets";
import { updateSettings } from "../../../../shared/settings-update";
import { writeRouteRule, writeSetting } from "../../../../shared/setting-write";
import { showToast } from "../../../../shared/toast";
import { routingKind } from "../../../../shared/routing-kinds";
import { PAYMENT_GROUPS, applyToKinds, normalizeRule, readRule, resetKinds, restoreKinds, writeRule, type BulkPatch } from "../../../../shared/routing-rules";
import { settingsData } from "../../../sessions/new-session-cache";
import { bulkIds, bulkResultText, bulkStripHtml, JOB_KIND_IDS } from "./bulk-strip";
import { modelsTableHtml, modelsTableLoadingHtml, NEW_CHAT_KIND, tableRowHtml, type TableCtx } from "./models-table";
import { defaultSpec, type DefaultSpec } from "./role-cards";
import { applySheetChange, type SheetCtx } from "./role-sheet";
import { mountSheetController, type SheetController } from "./sheet-controller";
import type { WhoHandle } from "./who-does-what";
import "../../../../shared/account-chip.css";
import "../../../../shared/kebab-menu.css";
import "../accounts/accounts.css";
import "./models-providers.css";

interface SheetState {
  group: string;
  kind: string;
  /** Owns the working rule (an empty object until something is set) and the sheet body's controls. */
  ctl: SheetController;
}

export interface WhoOptions {
  /** The payment group the page opens on (the one the For dropdown was drawn with). */
  group: string;
  /** The phone: model and effort change through the daemon's narrow `set_setting` and `set_route_rule`; the account, limit, range, Every job strip and offered models stay on the PC. */
  remote: boolean;
}

/** A row's dropdown -> the role sheet control it stands for, so a row change runs the sheet's own reducer. */
const CELL_TO_SHEET: Record<string, string> = { account: "sh-acc", model: "sh-model", effort: "sh-eff" };

/** The Settings keys behind the New chat row's model and effort: the same ones Chat defaults wrote. */
const NEW_CHAT_KEYS: Record<string, string> = { model: "defaultModel", effort: "defaultEffort" };

/** Parse a comma-separated models string into a trimmed, deduped, non-empty list. */
export function parseModels(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const t = part.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

/** Wires the markup of `whoTemplate()` and `sheetTemplate()` that the page already put under `root`. */
export function mountWhoDoesWhat(root: HTMLElement, opts: WhoOptions): WhoHandle {
  const q = <T extends HTMLElement>(sel: string): T => root.querySelector<T>(sel)!;

  let accounts: Account[] = [];
  let routing: RoutingConfig = { groups: {} };
  let claudeModels: string[] = [];
  let defaults: DefaultSpec | undefined;
  let settingsRaw: Record<string, unknown> = {};
  let newChat = readGlobalDefault({});
  let group = opts.group;
  let loaded = false;
  let sheet: SheetState | null = null;
  let saveChain: Promise<unknown> = Promise.resolve();
  let offerTimer: ReturnType<typeof setTimeout> | undefined;
  const sheetCtx = (): SheetCtx => ({ accounts, claudeModels, defaults, newChat });
  const tableCtx = (): TableCtx => ({ accounts, claudeModels, defaults, newChat, remote: opts.remote });

  const tbl = q("#mp-tbl");
  const bulkHost = q(".mp-bulk");
  // Drawn before the first paint: every row's name with quiet bars until the rules load.
  tbl.innerHTML = modelsTableLoadingHtml();

  // ── Table ───────────────────────────────────────────────────────────────
  function paintTable(): void {
    if (!loaded) return;
    tbl.innerHTML = modelsTableHtml(group, routing, tableCtx());
  }

  /** Puts the keyboard back on a row's dropdown after the row was redrawn under it. */
  function focusCell(kind: string, cell: string): void {
    const sel = tbl.querySelector<HTMLElement>(`.mp-tr[data-kind="${kind}"] [data-cell="${cell}"]`);
    (sel?.querySelector<HTMLElement>(".ccs-trigger") ?? sel)?.focus({ preventScroll: true });
  }

  /** Redraws one row in place, keeping the keyboard on the control that changed. */
  function paintRow(kind: string, cell: string | null): void {
    const meta = routingKind(kind);
    const old = tbl.querySelector<HTMLElement>(`.mp-tr[data-kind="${kind}"]`);
    if (!meta || !old) return;
    old.outerHTML = tableRowHtml(meta, readRule(routing, group, kind), tableCtx());
    if (cell) focusCell(kind, cell);
  }

  // ── Every job strip ─────────────────────────────────────────────────────
  const bulkVal = (id: string): string => root.querySelector<HTMLInputElement>(`#${id}`)?.value ?? "";

  function paintBulk(): void {
    if (!loaded) return;
    bulkHost.id = `mp-bulk-${group}`;
    bulkHost.innerHTML = bulkStripHtml(group, claudeModels);
    // The phone keeps the strip's place and size, dimmed: it cannot write settings.
    // Setting every job at once is Jarvis's and the PC's: the phone edits one row at a time.
    if (opts.remote) bulkHost.querySelectorAll("cc-select, button").forEach((el) => el.setAttribute("disabled", ""));
  }

  // The button is dim until one of the two selects names something to set.
  const syncBulk = (): void => {
    const id = bulkIds(group);
    q<HTMLButtonElement>(`#${id.apply}`).disabled = opts.remote || (!bulkVal(id.model) && !bulkVal(id.effort));
  };

  /** Writes the strip's change to the group's 11 job rules and offers an Undo that puts those rules back. `change` is re-run on the stored routing so a rule another window wrote meanwhile is kept. */
  function bulkWrite(g: string, change: (r: RoutingConfig | undefined) => RoutingConfig, text: string): void {
    const before = routing;
    const save = (fn: (r: RoutingConfig | undefined) => RoutingConfig): void => {
      routing = fn(routing);
      saveChain = saveChain.then(() => updateSettings((s) => {
        s["routing"] = fn(s["routing"] as RoutingConfig | undefined);
      })).catch((e) => {
        console.error("[models-providers] saving the bulk rules failed", e);
        showToast("Couldn't save the rules - see the console.");
      });
      paintTable();
    };
    save(change);
    showToast(text, { action: { label: "Undo", onClick: () => save((r) => restoreKinds(r, g, JOB_KIND_IDS, before)) } });
  }

  function applyBulk(): void {
    const id = bulkIds(group);
    const patch: BulkPatch = {};
    if (bulkVal(id.model)) patch.model = bulkVal(id.model);
    if (bulkVal(id.effort)) patch.effort = bulkVal(id.effort);
    if (!patch.model && !patch.effort) return;
    const g = group;
    const res = applyToKinds(routing, g, JOB_KIND_IDS, patch, accounts, claudeModels);
    bulkWrite(g, (r) => applyToKinds(r, g, JOB_KIND_IDS, patch, accounts, claudeModels).routing, bulkResultText(patch, res.applied, res.skipped));
  }

  function resetBulk(): void {
    const g = group;
    bulkWrite(g, (r) => resetKinds(r, g, JOB_KIND_IDS), `Every job in ${PAYMENT_GROUPS.find((x) => x.id === g)?.label ?? g} is back on its default model and effort.`);
  }

  // ── Saves ───────────────────────────────────────────────────────────────
  /** Persists the rule for (group, kind). Saves are chained so two quick changes land in order. */
  function persist(g: string, kind: string, rule: RouteRule | null): void {
    routing = writeRule(routing, g, kind, rule);
    saveChain = saveChain.then(() => updateSettings((s) => {
      s["routing"] = writeRule(s["routing"] as RoutingConfig | undefined, g, kind, rule);
    })).catch((e) => {
      console.error("[models-providers] saving the rule failed", e);
      showToast("Couldn't save the rule - see the console.");
    });
  }

  /** The New chat row's model or effort: what every new chat opens on, written where Chat defaults wrote it. */
  function persistNewChat(cell: "model" | "effort", value: string): void {
    const key = NEW_CHAT_KEYS[cell]!;
    const before = { settingsRaw, newChat, defaults };
    settingsRaw = { ...settingsRaw, [key]: value };
    newChat = readGlobalDefault(settingsRaw);
    // A chat kind with no rule names the default model and effort, so every row that reads it follows.
    defaults = defaultSpec(settingsRaw, accounts);
    // A New chat rule that still names its own model or effort (stored before this row) beats the default for a
    // chat another chat starts without naming one, so the row's pick takes that field off it in every group.
    const strip = (r: RoutingConfig | undefined): RoutingConfig | undefined => {
      let out = r;
      for (const g of Object.keys(r?.groups ?? {})) {
        const rule = readRule(out, g, NEW_CHAT_KIND);
        if (!rule || rule[cell] === undefined) continue;
        const next = { ...rule };
        delete next[cell];
        out = writeRule(out, g, NEW_CHAT_KIND, normalizeRule(next));
      }
      return out;
    };
    if (opts.remote) {
      // The phone cannot rewrite the routing rules, so a stored New chat rule that names its own model stays (its chip says so).
      saveChain = saveChain.then(() => writeSetting(key, value)).catch((e) => {
        console.error("[models-providers] saving the new chat default failed", e);
        // The row shows what the daemon still holds, not the pick it refused.
        ({ settingsRaw, newChat, defaults } = before);
        paintTable();
        showToast("Couldn't save that - it was left as it was.");
      });
      return;
    }
    routing = strip(routing) ?? routing;
    saveChain = saveChain.then(() => updateSettings((fresh) => {
      const r = strip(fresh["routing"] as RoutingConfig | undefined);
      return r ? { ...fresh, [key]: value, routing: r } : { ...fresh, [key]: value };
    }))
      // The new-chat draft reads settings from a stale-while-revalidate cache.
      .then(() => settingsData().ready.catch(() => {}))
      .catch((e) => {
        console.error("[models-providers] saving the new chat default failed", e);
        showToast("Couldn't save the default - see the console.");
      });
  }

  /** The phone's row edit: the one model or effort goes to the daemon, which checks it, and the row is drawn from what it stored. */
  async function onPhoneCellChange(kind: string, cell: string, value: string): Promise<void> {
    const g = group;
    const field = cell === "model" || cell === "effort" ? cell : null;
    if (!field) return;
    if (!value) {
      // Back to the default clears a field, which the phone's one-row edit cannot do.
      showToast("Back to the default is set on your PC.");
      paintRow(kind, field);
      return;
    }
    saveChain = saveChain.then(async () => {
      try {
        await writeRouteRule(g, kind, { [field]: value });
      } catch (e) {
        console.error("[models-providers] saving the rule failed", e);
        showToast("Couldn't save that - it was left as it was.");
      }
      // The stored rule is the truth: the daemon may have refused or adjusted the pick.
      try {
        const fresh = await api.getSettings();
        routing = (fresh?.["routing"] as RoutingConfig | undefined) ?? routing;
      } catch { /* the row keeps what it had */ }
      if (g === group) paintRow(kind, field);
    });
    await saveChain;
  }

  function onCellChange(row: HTMLElement, sel: HTMLElement & { value: string }): void {
    const kind = row.dataset["kind"]!;
    const cell = sel.dataset["cell"]!;
    if (kind === NEW_CHAT_KIND && (cell === "model" || cell === "effort")) {
      persistNewChat(cell, sel.value);
      paintTable();
      focusCell(kind, cell);
      return;
    }
    if (opts.remote) { void onPhoneCellChange(kind, cell, sel.value); return; }
    const before = readRule(routing, group, kind);
    const res = applySheetChange({ ...(before ?? {}) }, CELL_TO_SHEET[cell]!, sel.value, false, sheetCtx());
    const after = normalizeRule(res.rule);
    const g = group;
    persist(g, kind, after);
    paintRow(kind, cell);
    // A new account takes the range and any model or effort it cannot serve off the rule: say so, with a way back.
    const lost = [before?.model && !after?.model ? "model" : "", before?.effort && !after?.effort ? "effort" : "", before?.range && !after?.range ? "range" : ""].filter(Boolean);
    if (cell === "account" && lost.length) {
      const label = routingKind(kind)?.label ?? kind;
      showToast(`${label} lost its ${lost.join(", ")}: the new account works differently.`, {
        action: { label: "Undo", onClick: () => {
          // A later edit of the same row is kept: Undo only takes back the change it was offered for.
          if (JSON.stringify(readRule(routing, g, kind) ?? null) !== JSON.stringify(after)) {
            showToast(`${label} changed again since, so it was left as it is.`);
            return;
          }
          persist(g, kind, before ?? null);
          if (g === group) paintRow(kind, null);
        } },
      });
    }
  }

  // ── Offered models ──────────────────────────────────────────────────────
  const offerInput = q<HTMLInputElement>("#mp-offer-input");
  const paintOffer = (): void => {
    q("#mp-offer-sum").textContent = claudeModels.join(", ");
    if (document.activeElement !== offerInput) offerInput.value = claudeModels.join(", ");
  };
  function persistOffer(): void {
    offerTimer = undefined;
    const parsed = parseModels(offerInput.value);
    // An emptied field keeps the list in force rather than offering nothing.
    if (!parsed.length) return;
    claudeModels = parsed;
    q("#mp-offer-sum").textContent = claudeModels.join(", ");
    saveChain = saveChain.then(() => updateSettings((fresh) => ({ ...fresh, models: parsed })))
      .catch((e) => {
        console.error("[models-providers] saving the offered models failed", e);
        showToast("Couldn't save the models - see the console.");
      });
    paintBulk();
    paintTable();
  }
  offerInput.addEventListener("input", () => {
    if (offerTimer) clearTimeout(offerTimer);
    offerTimer = setTimeout(persistOffer, 400);
  });
  q("#mp-offer-toggle").addEventListener("click", (e) => {
    const btn = e.currentTarget as HTMLButtonElement;
    const open = btn.getAttribute("aria-expanded") !== "true";
    btn.setAttribute("aria-expanded", String(open));
    q("#mp-offer").classList.toggle("on", open);
    q("#mp-offer-fold").classList.toggle("on", open);
  });

  // ── Events ──────────────────────────────────────────────────────────────
  function selectGroup(g: string): void {
    group = g;
    paintBulk();
    paintTable();
  }
  q<HTMLElement & { value: string }>("#mp-for").addEventListener("change", (e) => {
    const v = (e.currentTarget as HTMLElement & { value: string }).value;
    if (PAYMENT_GROUPS.some((x) => x.id === v)) selectGroup(v);
  });

  root.addEventListener("change", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest(".mp-bulk")) { syncBulk(); return; }
    const row = target.closest<HTMLElement>(".mp-tr");
    const sel = target.closest<HTMLElement & { value: string }>(".mp-cell-sel");
    // The phone's account cell is disabled; only model and effort reach onCellChange there.
    if (row && sel) onCellChange(row, sel);
  });

  // ── Role sheet: a row's limit and range ─────────────────────────────────
  const sheetEl = q("#mp-sheet");
  const pageEl = q("#mp-page");

  function openSheet(g: string, kind: string): void {
    const meta = routingKind(kind);
    if (!meta) return;
    const ctl = mountSheetController(q("#mp-sh-body"), {
      kind,
      rule: { ...(readRule(routing, g, kind) ?? {}) },
      ctx: sheetCtx,
      onRule: (rule) => persist(g, kind, rule),
    });
    sheet = { group: g, kind, ctl };
    const pg = PAYMENT_GROUPS.find((x) => x.id === g);
    q("#mp-sh-rb").innerHTML = `<i class="${escapeHtml(meta.icon)}"></i>`;
    q("#mp-sh-title").textContent = meta.label;
    q("#mp-sh-sub").textContent = meta.blurb;
    // The New chat row's model and effort are Settings' default, so its Reset only clears the rule's account and limit.
    q("#mp-sh-reset").lastChild!.textContent = kind === NEW_CHAT_KIND ? " Reset account and limit" : " Reset to default";
    q("#mp-sh-scope").innerHTML = `<i class="ph ${pg?.icon ?? "ph-user"}"></i> ${escapeHtml(pg?.label ?? g)}`;
    sheetEl.classList.add("open");
    sheetEl.setAttribute("aria-hidden", "false");
    sheetEl.removeAttribute("inert");
    pageEl.setAttribute("inert", "");
    root.classList.add("sheet-open");
    q("#mp-sh-body").closest<HTMLElement>(".view-body")!.scrollTop = 0;
    setTimeout(() => q<HTMLButtonElement>("#mp-sh-back").focus({ preventScroll: true }), 40);
  }

  function closeSheet(): void {
    if (!sheet) return;
    const { kind, ctl } = sheet;
    ctl.dispose();
    sheet = null;
    sheetEl.classList.remove("open");
    sheetEl.setAttribute("aria-hidden", "true");
    sheetEl.setAttribute("inert", "");
    pageEl.removeAttribute("inert");
    root.classList.remove("sheet-open");
    paintTable();
    tbl.querySelector<HTMLElement>(`.mp-row-go[data-kind="${kind}"]`)?.focus({ preventScroll: true });
  }

  root.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    // Beside a side panel (the desktop Settings page) the inert page shows through; a click on it closes the panel.
    if (sheet) {
      if (!sheetEl.contains(target)) closeSheet();
      return;
    }
    const go = target.closest<HTMLButtonElement>(".mp-row-go");
    if (go) { openSheet(group, go.dataset["kind"]!); return; }
    const apply = target.closest<HTMLButtonElement>(".mp-bulk-go");
    if (apply && !apply.disabled) { applyBulk(); return; }
    const reset = target.closest<HTMLButtonElement>(".mp-bulk-reset");
    if (reset && !reset.disabled) resetBulk();
  });
  q("#mp-sh-back").onclick = closeSheet;
  q("#mp-sh-done").onclick = closeSheet;
  q("#mp-sh-reset").onclick = () => {
    if (!sheet) return;
    sheet.ctl.setRule({});
    persist(sheet.group, sheet.kind, null);
    showToast(sheet.kind === NEW_CHAT_KIND ? "Account and limit reset" : "Reset to default");
  };

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || !sheet) return;
    // A modal on the shared host owns Escape while it is open.
    if (document.getElementById("modal-host")?.classList.contains("open")) return;
    // Claimed, so the Settings page under the panel does not also close on it.
    e.preventDefault();
    closeSheet();
  };
  document.addEventListener("keydown", onKey);

  // ── Load ────────────────────────────────────────────────────────────────
  let disposed = false;
  // Not awaited by the page: the table's quiet rows show until this lands.
  const ready = (async () => {
    try {
      const [accs, settings] = await Promise.all([api.listAccounts(), api.getSettings()]);
      if (disposed) return;
      accounts = accs;
      settingsRaw = settings ?? {};
      routing = ((settingsRaw["routing"] as RoutingConfig | undefined) ?? { groups: {} });
      claudeModels = readModels(settingsRaw);
      newChat = readGlobalDefault(settingsRaw);
      defaults = defaultSpec(settingsRaw, accounts);
    } catch (e) {
      if (disposed) return;
      console.error("[models-providers] load failed", e);
      showToast("Couldn't load accounts or rules - see the console.");
      claudeModels = readModels({});
    }
    loaded = true;
    // Typing before the stored list arrived would be overwritten by it, so the field opens only now.
    offerInput.disabled = opts.remote;
    paintBulk();
    paintTable();
    paintOffer();
  })();

  return {
    ready,
    dispose: () => {
      disposed = true;
      // A list typed just before leaving the page is still saved.
      if (offerTimer) { clearTimeout(offerTimer); persistOffer(); }
      document.removeEventListener("keydown", onKey);
    },
  };
}
