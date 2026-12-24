// Settings > Modes: the mode itself (the same switch as the palette's "Mode" popup), the Focus pin, which
// projects Sleep may answer a final stamp in, and a daily Sleep on a schedule. The mode RPCs are
// desktop-pipe only here (the page also writes settings), so this page is desktop only (settings-index.ts); a phone switches the mode from the popup.
import { html, render } from "lit-html";
import { invoke } from "../../../../shared/ipc";
import { getSettings, type SettingsShape } from "../../../../shared/state";
import { updateSettings } from "../../../../shared/settings-update";
import { showToast } from "../../../../shared/toast";
import { pickedOf, type StoredMode } from "../../../../shared/mode-popup/mode-popup-model";
import type { ScheduledItem, ScheduledKind } from "../../../../types/ipc.generated";
import { settingsHeader, toggleRow } from "../../ui";
import "./modes.css";
import { nextFireAt, withStampProject } from "./modes-logic";

const NO_PIN = "";

/** `Settings.attention` (AttentionConfig in the generated types); the settings shape the page reads is untyped there. */
type Attention = { project_order: string[]; focus_project: string | null; sleep_stamp_projects: string[] };

function attentionOf(s: SettingsShape): Attention {
  const a = (s as { attention?: Partial<Attention> }).attention ?? {};
  return { project_order: a.project_order ?? [], focus_project: a.focus_project ?? null, sleep_stamp_projects: a.sleep_stamp_projects ?? [] };
}

function withAttention(s: SettingsShape, patch: Partial<Attention>): SettingsShape {
  return { ...s, attention: { ...attentionOf(s), ...patch } } as SettingsShape;
}

function template(mode: string, defaults: { start: string; end: string }) {
  const a = attentionOf(getSettings());
  const projects = getSettings().projects ?? [];
  return html`
    <div class="view view-settings-modes">
      ${settingsHeader("Modes")}
      <div class="view-body">
        <div class="kit-section">
          <div class="kit-section-title">Mode</div>
          <div class="kit-row">
            <span class="kit-row-label">Mode now</span>
            <cc-select id="modeNow">
              ${(["normal", "gaming", "sleep", "away"] as const).map((m) => html`<option value=${m} ?selected=${m === mode}>${m[0]!.toUpperCase() + m.slice(1)}</option>`)}
            </cc-select>
          </div>
          <p class="mode-set-hint">Sleep holds every question for the morning and answers only the final stamps you allow below. Gaming pauses chats and keeps Conductor quiet. Away is only a name for now.</p>
        </div>

        <div class="kit-section">
          <div class="kit-section-title">Focus</div>
          <div class="kit-row">
            <span class="kit-row-label">Pin a project to the top of the queue</span>
            <cc-select id="modeFocus">
              <option value=${NO_PIN} ?selected=${!a.focus_project}>No pin</option>
              ${projects.map((p) => html`<option value=${p.id} ?selected=${p.id === a.focus_project}>${p.name}</option>`)}
            </cc-select>
          </div>
        </div>

        <div class="kit-section">
          <div class="kit-section-title">Sleep may take stamps</div>
          ${projects.length
            ? projects.map((p) => toggleRow({ label: p.name ?? p.id, inputId: `modeStamp-${p.id}`, checked: a.sleep_stamp_projects.includes(p.id) }))
            : html`<p class="mode-set-hint">No projects yet.</p>`}
          <p class="mode-set-hint">Off by default. Sleep answers a final stamp with Good only here, and only when nothing is left unmerged, unpushed or uncommitted and no release is running. Everything else waits for you.</p>
        </div>

        <div class="kit-section">
          <div class="kit-section-title">Sleep on a schedule</div>
          <div class="kit-row">
            <span class="kit-row-label">From</span>
            <input type="time" id="sleepFrom" .value=${defaults.start}>
          </div>
          <div class="kit-row">
            <span class="kit-row-label">Until</span>
            <input type="time" id="sleepUntil" .value=${defaults.end}>
          </div>
          <div class="kit-row"><button type="button" class="btn-primary" id="sleepSchedule">Schedule every day</button></div>
          <p class="mode-set-hint">Sleep starts only holding questions. It answers the stamps you allowed only when Conductor sees you are away from the keyboard (Windows only), otherwise it asks once in the Jarvis chat. A mode you set by hand is never replaced.</p>
        </div>
      </div>
    </div>
  `;
}

export async function renderModesSettingsView(root: HTMLElement): Promise<() => void> {
  const stored = await invoke<StoredMode>("get_mode").catch(() => null);
  // Away has no popup card, so it reads off the stored name here.
  const mode = stored?.mode === "away" ? "away" : (pickedOf(stored) ?? "normal");
  render(template(mode, { start: "01:30", end: "09:00" }), root);

  root.querySelector("#modeNow")?.addEventListener("change", (e) => {
    const value = (e.currentTarget as HTMLElement & { value: string }).value;
    void invoke("set_mode", { mode: value }).catch((err) => showToast(`Could not switch the mode: ${err}`));
  });

  root.querySelector("#modeFocus")?.addEventListener("change", (e) => {
    const value = (e.currentTarget as HTMLElement & { value: string }).value;
    void updateSettings((s) => withAttention(s, { focus_project: value === NO_PIN ? null : value }))
      .catch((err) => console.error("[settings-modes] saving the focus pin failed", err));
  });

  for (const p of getSettings().projects ?? []) {
    root.querySelector<HTMLInputElement>(`#modeStamp-${CSS.escape(p.id)}`)?.addEventListener("change", (e) => {
      const on = (e.currentTarget as HTMLInputElement).checked;
      void updateSettings((s) => withAttention(s, { sleep_stamp_projects: withStampProject(attentionOf(s).sleep_stamp_projects, p.id, on) }))
        .catch((err) => console.error("[settings-modes] saving a stamp choice failed", err));
    });
  }

  root.querySelector("#sleepSchedule")?.addEventListener("click", () => {
    const from = nextFireAt((root.querySelector("#sleepFrom") as HTMLInputElement).value);
    const until = nextFireAt((root.querySelector("#sleepUntil") as HTMLInputElement).value);
    if (!from || !until) {
      showToast("Pick a start and an end time");
      return;
    }
    const daily = (time: string) => ({ time, rule: { type: "daily" as const } });
    const add = (kind: ScheduledKind, fireAt: string, time: string) =>
      invoke<ScheduledItem>("schedule_create", { kind, prompt: "", fireAt, recurrence: daily(time) });
    const fromTime = (root.querySelector("#sleepFrom") as HTMLInputElement).value;
    const untilTime = (root.querySelector("#sleepUntil") as HTMLInputElement).value;
    // One after the other, with the button off while it runs: a Sleep with no Normal after it would sleep
    // every day and never end, and a second click would add a second pair.
    const button = root.querySelector<HTMLButtonElement>("#sleepSchedule")!;
    button.disabled = true;
    void (async () => {
      let sleepId: string | null = null;
      try {
        sleepId = (await add({ type: "set_mode", mode: "sleep" }, from, fromTime)).id;
        await add({ type: "set_mode", mode: "normal" }, until, untilTime);
        showToast(`Sleep scheduled every day from ${fromTime} until ${untilTime}`);
      } catch (err) {
        if (sleepId) await invoke("schedule_delete", { id: sleepId }).catch((e) => console.error("[settings-modes] removing the half-made Sleep item failed", e));
        showToast(`Could not schedule Sleep: ${err}`);
      } finally {
        button.disabled = false;
      }
    })();
  });
  return () => { /* nothing to tear down */ };
}
