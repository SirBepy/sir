// The "Every job" strip on each payment group's tab: one model and one effort
// for all eleven job kinds at once. The strip is markup plus the wording of its
// result; the write itself is `applyToKinds` (shared/routing-rules.ts) and the
// save lives in models-providers.ts beside the role sheet's own save.

import { EFFORTS, modelDisplayLabel } from "../../../../shared/effort-presets";
import { ROUTING_KINDS, routingKind } from "../../../../shared/routing-kinds";
import { selectHtml, type SelectOption } from "../../ui";
import { modelLabel } from "./role-sheet";

/** The eleven kinds a sub can be: the ones the strip writes. A chat kind keeps its own rule. */
export const JOB_KIND_IDS: readonly string[] = ROUTING_KINDS.filter((k) => k.group === "jobs").map((k) => k.id);

const KEEP = "";
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

export const bulkIds = (group: string): { model: string; effort: string; apply: string; reset: string } => ({
  model: `mp-bulk-model-${group}`,
  effort: `mp-bulk-effort-${group}`,
  apply: `mp-bulk-go-${group}`,
  reset: `mp-bulk-reset-${group}`,
});

/** The strip's inside; the panel draws an empty host for it before the models are known. */
export function bulkStripHtml(group: string, claudeModels: readonly string[]): string {
  const id = bulkIds(group);
  const models: SelectOption[] = [{ value: KEEP, label: "Keep each" }, ...claudeModels.map((m) => ({ value: m, label: modelLabel(undefined, m) }))];
  const efforts: SelectOption[] = [{ value: KEEP, label: "Keep each" }, ...EFFORTS.map((e) => ({ value: e, label: cap(e) }))];
  return `
    <span class="mp-bulk-title"><i class="ph ph-stack"></i><b>Every job</b></span>
    <div class="mp-bulk-f"><span>Model</span>${selectHtml({ id: id.model, className: "mp-kit-sel", options: models, selected: KEEP })}</div>
    <div class="mp-bulk-f"><span>Effort</span>${selectHtml({ id: id.effort, className: "mp-kit-sel", options: efforts, selected: KEEP })}</div>
    <button type="button" class="btn-secondary mp-bulk-reset" id="${id.reset}" title="Every job in this group goes back to its default model and effort">Reset all</button>
    <button type="button" class="btn-primary mp-bulk-go" id="${id.apply}" disabled>Set all ${JOB_KIND_IDS.length}</button>
    <p class="hint mp-bulk-hint">Changes the model and effort of every job in this group. Accounts, limits and flexible ranges stay as they are. On a Claude account a sub runs Sonnet or Opus, Opus only at high and never for a job that writes code; any other pick falls back to the main chat's.</p>`;
}

/** What the toast says after a bulk write: what was set on how many jobs, and which jobs sit on an account that cannot serve it. */
export function bulkResultText(patch: { model?: string; effort?: string }, applied: readonly string[], skipped: readonly string[]): string {
  const what = [patch.model ? modelDisplayLabel(patch.model) : "", patch.effort ?? ""].filter(Boolean).join(", ");
  const names = skipped.map((k) => routingKind(k)?.label ?? k);
  const left = names.length ? ` ${names.join(", ")} keep${names.length === 1 ? "s" : ""} what their account does not offer.` : "";
  return `${what} set on ${applied.length} of ${applied.length + skipped.length} jobs.${left}`;
}
