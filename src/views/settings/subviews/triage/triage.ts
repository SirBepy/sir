import { html, render } from "lit-html";
import { getSettings } from "../../../../shared/state";
import { updateSettings } from "../../../../shared/settings-update";
import { showToast } from "../../../../shared/toast";
import { isRemote } from "../../../../shared/transport";
import { settingsHeader, toggleRow } from "../../ui";
import "./triage.css";

// The daemon clamps to these anyway (HARD_MAX_DIVE_CALLS, HARD_MAX_DIVE_SECS, and a 30 s floor); the page
// shows the same limits so a typed number never silently becomes another one.
const MAX_CALLS = 60;
const MAX_MINUTES = 30;

type TriageShape = { enabled: boolean; dives_enabled: boolean; max_dive_calls: number; max_dive_secs: number };

function readTriage(): TriageShape {
  const t = (getSettings() as { triage_link?: Partial<TriageShape> }).triage_link ?? {};
  return {
    enabled: !!t.enabled,
    dives_enabled: !!t.dives_enabled,
    max_dive_calls: t.max_dive_calls ?? 30,
    max_dive_secs: t.max_dive_secs ?? 600,
  };
}

function clampInt(raw: string, lo: number, hi: number, fallback: number): number {
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && raw.trim() !== "" ? Math.min(hi, Math.max(lo, n)) : fallback;
}

// triage_link is machine-local and the phone is refused save_settings, so the phone shows the page read-only.
function template(t: TriageShape, readOnly: boolean) {
  return html`
    <div class="view view-settings-triage">
      ${settingsHeader("Mail deep dives")}
      <div class="view-body">
        <div class="kit-section">
          <div class="kit-section-title">Urgent mail</div>
          ${toggleRow({
            label: "Look for urgent mail in rodge",
            inputId: "triageLinkOn",
            checked: t.enabled,
            disabled: readOnly,
            tooltip: "This PC asks rodge for new mail it filed as urgent and needing a reply. Nothing starts until you approve a deep dive in rodge.",
          })}
          ${toggleRow({
            label: "Deep dives on approved mail",
            inputId: "triageDivesOn",
            checked: t.dives_enabled,
            disabled: readOnly,
            tooltip: "An approved deep dive starts a short Claude chat that reads the conversation and leaves one draft reply in rodge. Each one uses part of your weekly allowance.",
          })}
        </div>
        <div class="kit-section">
          <div class="kit-section-title">Limits for one dive</div>
          <div class="kit-row">
            <span class="kit-row-label">Lookups per dive</span>
            <input type="number" id="triageCalls" class="kit-select tl-num" min="1" max=${MAX_CALLS} step="1" ?disabled=${readOnly} .value=${String(Math.min(MAX_CALLS, t.max_dive_calls))}>
          </div>
          <div class="kit-row">
            <span class="kit-row-label">Minutes per dive</span>
            <input type="number" id="triageMinutes" class="kit-select tl-num" min="1" max=${MAX_MINUTES} step="1" ?disabled=${readOnly} .value=${String(Math.min(MAX_MINUTES, Math.max(1, Math.round(t.max_dive_secs / 60))))}>
          </div>
          <p class="tl-hint">${readOnly ? "These are set on the PC that runs rodge." : "A dive that reaches either limit stops and is shown as stopped."}</p>
        </div>
      </div>
    </div>
  `;
}

export async function renderTriageView(root: HTMLElement): Promise<() => void> {
  const readOnly = isRemote();
  render(template(readTriage(), readOnly), root);
  if (readOnly) return () => { /* nothing to tear down */ };

  const save = (patch: (t: Record<string, unknown>) => void) => {
    void updateSettings((s) => {
      const next = { ...s, triage_link: { ...((s as { triage_link?: object }).triage_link ?? {}) } };
      patch(next.triage_link as Record<string, unknown>);
      return next as typeof s;
    }).catch((err) => {
      console.error("[settings-triage] save failed", err);
      showToast(`Could not save: ${err}`);
    });
  };
  const input = (id: string) => root.querySelector<HTMLInputElement>(`#${id}`);

  input("triageLinkOn")?.addEventListener("change", (e) => save((t) => { t.enabled = (e.currentTarget as HTMLInputElement).checked; }));
  input("triageDivesOn")?.addEventListener("change", (e) => save((t) => { t.dives_enabled = (e.currentTarget as HTMLInputElement).checked; }));
  input("triageCalls")?.addEventListener("change", (e) => {
    const el = e.currentTarget as HTMLInputElement;
    const n = clampInt(el.value, 1, MAX_CALLS, readTriage().max_dive_calls);
    el.value = String(n);
    save((t) => { t.max_dive_calls = n; });
  });
  input("triageMinutes")?.addEventListener("change", (e) => {
    const el = e.currentTarget as HTMLInputElement;
    const n = clampInt(el.value, 1, MAX_MINUTES, Math.round(readTriage().max_dive_secs / 60));
    el.value = String(n);
    save((t) => { t.max_dive_secs = n * 60; });
  });
  return () => { /* nothing to tear down */ };
}
