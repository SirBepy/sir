// Settings > Spoken asks: pick the voice that reads Joe's asks aloud and hear each one first.
// The voices come from one list file on Joe's site, each with a short sample clip, so hearing a
// voice downloads no model and runs nothing on this PC; only the voice he chooses gets the engine's
// one-time local setup. Nothing is chosen until he picks (docs/architecture/speech.md). Quiet and
// Stop do not live here: Quiet belongs to the modes popup and Stop is the Pause key plus a square.

import { html, render } from "lit-html";
import { invoke } from "../../../../shared/ipc";
import { getSettings } from "../../../../shared/state";
import { updateSettings } from "../../../../shared/settings-update";
import { showToast } from "../../../../shared/toast";
import {
  LOCAL_ENGINES, createClipPlayer, fetchVoiceList, filterVoices,
  type ClipState, type HostedVoice, type VoiceFilter,
} from "../../../../shared/speech-voices";
import type { EngineSetup, SpeechVoices } from "../../../../types/ipc.generated";
import { settingsHeader } from "../../ui";
import "./speech.css";

/** The stored value for a chosen silence; `undefined` or `null` means nothing was chosen yet. */
export const VOICE_OFF = "off";

const VERDICT_LABEL: Readonly<Record<string, string>> = {
  suggested: "Suggested",
  liked: "You liked it",
  not_for_me: "Not for you",
};

const ENGINE_LABEL: Readonly<Record<string, string>> = { pocket: "Pocket", kokoro: "Kokoro", piper: "Piper" };
const LICENCE_LABEL: Readonly<Record<string, string>> = { "CC0-1.0": "CC0", "CC-BY-4.0": "CC BY 4.0", "Apache-2.0": "Apache 2.0" };
const GENDER_LABEL: Readonly<Record<string, string>> = { male: "Male", female: "Female" };

interface Model {
  /** `null` while the list loads. */
  voices: HostedVoice[] | null;
  loadFailed: boolean;
  /** This PC's engines and Joe's marks; the hosted list knows neither. */
  local: SpeechVoices | null;
  filter: VoiceFilter;
  clip: ClipState | null;
  /** The chosen voice is being rendered on this PC to test its setup. */
  testing: boolean;
}

export function chosenVoice(): string | null {
  const s = getSettings().speech as { voice?: string | null } | undefined;
  return s?.voice ?? null;
}

const engineOf = (id: string) => id.split(":")[0] ?? "";
/** A label for a string the hosted list supplied, never one found on the object's prototype. */
const labelOf = (table: Readonly<Record<string, string>>, key: string): string => (Object.hasOwn(table, key) ? table[key]! : key);

/** The name a voice id shows when the hosted list does not carry it (a stored choice from before, or the list is down). */
function fallbackName(id: string): string {
  const key = id.split(":")[1] ?? id;
  const shown = engineOf(id) === "kokoro" ? key.split("_").slice(1).join("_") || key : key;
  return shown.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

function verdictMark(verdict: string | undefined) {
  if (!verdict || !VERDICT_LABEL[verdict]) return "";
  return html`<span class=${`sp-verdict sp-verdict--${verdict}`}>${VERDICT_LABEL[verdict]}</span>`;
}

function clipButton(v: HostedVoice, m: Model) {
  const s = m.clip?.id === v.id ? m.clip.status : null;
  const icon = s === "loading" ? "ph-circle-notch sp-spin" : s === "playing" ? "ph-pause" : "ph-play";
  const label = s === "playing" ? "Stop" : s === "loading" ? "Loading" : "Hear it";
  return html`
    <button type="button" class="btn-secondary sp-hear" data-act="clip" data-voice=${v.id}
      aria-label=${`${s === "playing" ? "Stop" : "Hear"} ${v.name}`} aria-pressed=${s ? "true" : "false"}>
      <i class=${`ph ${icon}`} aria-hidden="true"></i> ${label}
    </button>`;
}

function voiceRow(v: HostedVoice, m: Model, chosen: string | null, verdicts: ReadonlyMap<string, string>) {
  const selected = chosen === v.id;
  const supported = LOCAL_ENGINES.includes(v.engine);
  return html`
    <div class=${`sp-voice${selected ? " is-selected" : ""}${supported ? "" : " is-unsupported"}`} data-voice=${supported ? v.id : ""} data-id=${v.id}>
      <div class="sp-voice-head">
        <div class="sp-voice-pick" data-voice=${supported ? v.id : ""} role="radio" aria-checked=${selected ? "true" : "false"}
          aria-disabled=${supported ? "false" : "true"} tabindex=${supported ? "0" : "-1"}>
          <i class=${`ph ${selected ? "ph-radio-button" : "ph-circle"} sp-voice-radio`} aria-hidden="true"></i>
          <span class="sp-voice-name">${v.name}</span>
          <span class="sp-tag">${labelOf(ENGINE_LABEL, v.engine)}</span>
          ${GENDER_LABEL[v.gender] ? html`<span class="sp-tag">${GENDER_LABEL[v.gender]}</span>` : ""}
          ${v.accent ? html`<span class="sp-tag">${v.accent}</span>` : ""}
          ${verdictMark(verdicts.get(v.id))}
          ${supported ? "" : html`<span class="sp-needs">Needs a newer app</span>`}
        </div>
        ${clipButton(v, m)}
      </div>
      <div class="sp-voice-sound">${v.sound}</div>
      <ul class="sp-points">
        ${v.pros.map((p) => html`<li class="sp-pro"><i class="ph ph-plus-circle" aria-hidden="true"></i><span>${p}</span></li>`)}
        ${v.cons.map((c) => html`<li class="sp-con"><i class="ph ph-minus-circle" aria-hidden="true"></i><span>${c}</span></li>`)}
      </ul>
      <div class="sp-credit">${labelOf(LICENCE_LABEL, v.licence)}${v.credit ? ` · ${v.credit}` : ""}</div>
    </div>`;
}

/** What the chosen voice needs on this PC: its engine's one-time setup, or a test button once it is ready. */
function chosenBlock(m: Model, chosen: string | null) {
  if (!chosen || chosen === VOICE_OFF) return "";
  const engine = engineOf(chosen);
  const setup: EngineSetup | undefined = m.local?.engines.find((e) => e.engine === engine);
  const name = m.voices?.find((v) => v.id === chosen)?.name ?? fallbackName(chosen);
  // An engine with nothing to install (Piper has no command) shows no setup block.
  if (!setup || (!setup.ready && !setup.command)) return "";
  if (setup.ready) {
    return html`
      <div class="sp-setup sp-setup--ready">
        <div class="sp-setup-text"><i class="ph ph-check-circle" aria-hidden="true"></i> ${name} is set up on this PC.</div>
        <button type="button" class="btn-secondary" data-act="test" ?disabled=${m.testing}>
          <i class=${`ph ${m.testing ? "ph-circle-notch sp-spin" : "ph-speaker-high"}`} aria-hidden="true"></i>
          ${m.testing ? "Rendering" : "Test it on this PC"}
        </button>
      </div>`;
  }
  return html`
    <div class="sp-setup">
      <div class="sp-setup-text">${name} needs a one-time setup on this PC (${setup.size}, run once). Only the voice you choose is installed.${m.local?.sidecar_found ? "" : " The tts-sidecar folder was not found next to the app."}</div>
      <div class="sp-setup-cmd">
        <code>${setup.command}</code>
        <button type="button" class="btn-secondary" data-act="copy-setup" data-engine=${engine}><i class="ph ph-copy" aria-hidden="true"></i> Copy</button>
      </div>
    </div>`;
}

function listBody(m: Model, chosen: string | null, shown: HostedVoice[], verdicts: ReadonlyMap<string, string>) {
  if (m.voices === null && !m.loadFailed) {
    return html`<div class="sp-empty" role="status"><i class="ph ph-circle-notch sp-spin" aria-hidden="true"></i> Loading voices</div>`;
  }
  if (m.loadFailed) {
    return html`
      <div class="sp-empty" role="alert">
        <i class="ph ph-wifi-slash" aria-hidden="true"></i>
        <span>Could not reach the voice list. Check your connection.</span>
        <button type="button" class="btn-secondary" data-act="retry">Try again</button>
      </div>`;
  }
  if (shown.length === 0) return html`<div class="sp-empty" role="status">No voice matches that.</div>`;
  return shown.map((v) => voiceRow(v, m, chosen, verdicts));
}

function template(m: Model) {
  const chosen = chosenVoice();
  const verdicts = new Map((m.local?.marks ?? []).map((k) => [k.id, k.verdict] as const));
  const all = m.voices ?? [];
  const shown = filterVoices(all, m.filter);
  return html`
    <div class="view view-settings-speech">
      ${settingsHeader("Spoken asks")}
      <div class="view-body">

        ${chosen === null ? html`
          <div class="sp-banner" role="status">
            <i class="ph ph-speaker-slash" aria-hidden="true"></i>
            <span>No voice is chosen, so nothing is read aloud. Pick one below, or choose no spoken asks.</span>
          </div>` : ""}

        ${chosenBlock(m, chosen)}

        <div class="kit-section">
          <div class="kit-section-title">Voice</div>
          <p class="sp-note">Press Hear it to play a short sample. Samples are small recordings hosted online: nothing is installed to listen, and no account, cookie or choice of yours is sent with the request.</p>
          <div class="sp-tools">
            <input type="search" class="sp-search" placeholder="Search voices" aria-label="Search voices" .value=${m.filter.query} />
            <cc-select class="sp-gender" aria-label="Show">
              <option value="all" ?selected=${m.filter.gender === "all"}>All voices</option>
              <option value="male" ?selected=${m.filter.gender === "male"}>Male</option>
              <option value="female" ?selected=${m.filter.gender === "female"}>Female</option>
            </cc-select>
            <span class="sp-count">${m.voices ? `${shown.length} of ${all.length}` : ""}</span>
          </div>
          <div role="radiogroup" aria-label="Voice">
            <div class="sp-voice sp-voice--off${chosen === VOICE_OFF ? " is-selected" : ""}" data-voice=${VOICE_OFF}>
              <div class="sp-voice-head">
                <div class="sp-voice-pick" data-voice=${VOICE_OFF} role="radio" aria-checked=${chosen === VOICE_OFF ? "true" : "false"} tabindex="0">
                  <i class=${`ph ${chosen === VOICE_OFF ? "ph-radio-button" : "ph-circle"} sp-voice-radio`} aria-hidden="true"></i>
                  <span class="sp-voice-name">No spoken asks</span>
                </div>
              </div>
              <div class="sp-voice-sound">Asks stay on screen only. Nothing is rendered, so nothing runs on this PC.</div>
            </div>
            <div class="sp-list" tabindex="-1">${listBody(m, chosen, shown, verdicts)}</div>
          </div>
        </div>

      </div>
    </div>`;
}

export async function renderSpeechView(root: HTMLElement): Promise<() => void> {
  const m: Model = { voices: null, loadFailed: false, local: null, filter: { query: "", gender: "all" }, clip: null, testing: false };
  // Set first on close: a fetch, a save or a preview that finishes after Joe left must not paint into a root another page now owns.
  let closed = false;
  const paint = () => { if (!closed) render(template(m), root); };
  const player = createClipPlayer(
    (s) => { m.clip = s; paint(); },
    (v) => showToast(`Could not play ${v.name}'s sample. Check your connection.`, { ttlMs: 7000 }),
  );

  const loadList = async () => {
    m.loadFailed = false;
    m.voices = null;
    paint();
    try {
      m.voices = await fetchVoiceList();
    } catch (e) {
      console.error("[speech] could not load the voice list", e);
      m.loadFailed = true;
    }
    paint();
  };

  const choose = async (id: string) => {
    try {
      await updateSettings((s) => { s.speech = { ...((s.speech as object) ?? {}), voice: id }; });
    } catch (e) {
      console.error("[speech] saving the voice failed", e);
      showToast("Could not save the voice.");
    }
    paint();
  };

  // One controller removes every handler when the page closes, so re-entering never stacks them.
  const listeners = new AbortController();
  const { signal } = listeners;

  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const act = t.closest<HTMLElement>("[data-act]");
    if (act) {
      e.stopPropagation();
      const a = act.dataset.act;
      if (a === "clip") {
        const v = m.voices?.find((x) => x.id === act.dataset.voice);
        if (v) player.toggle(v);
      } else if (a === "retry") {
        void loadList();
      } else if (a === "test" && !m.testing) {
        const id = chosenVoice();
        if (!id) return;
        player.stop();
        m.testing = true;
        paint();
        invoke("speech_preview", { voiceId: id })
          .catch((err) => showToast(`Could not play that voice: ${String(err)}`, { ttlMs: 9000 }))
          .finally(() => { m.testing = false; paint(); });
      } else if (a === "copy-setup") {
        const setup = m.local?.engines.find((x) => x.engine === act.dataset.engine);
        if (setup) void navigator.clipboard.writeText(setup.command).then(() => showToast("Copied."));
      }
      return;
    }
    const row = t.closest<HTMLElement>("[data-voice]");
    if (row?.dataset.voice) void choose(row.dataset.voice);
  }, { signal });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const pick = (e.target as HTMLElement).closest<HTMLElement>(".sp-voice-pick[data-voice]");
    if (!pick?.dataset.voice) return;
    e.preventDefault();
    void choose(pick.dataset.voice);
  }, { signal });
  // A clip whose row the filter just hid would play on with no Stop button in sight.
  const refilter = (filter: VoiceFilter) => {
    m.filter = filter;
    if (m.clip && !filterVoices(m.voices ?? [], filter).some((v) => v.id === m.clip?.id)) player.stop();
    paint();
  };
  root.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement;
    if (!el.classList.contains("sp-search")) return;
    refilter({ ...m.filter, query: el.value });
  }, { signal });
  root.addEventListener("change", (e) => {
    const el = e.target as HTMLElement & { value?: string };
    if (!el.classList.contains("sp-gender")) return;
    const gender = el.value === "male" || el.value === "female" ? el.value : "all";
    refilter({ ...m.filter, gender });
  }, { signal });

  paint();
  void loadList();
  void invoke<SpeechVoices>("speech_voices")
    .then((v) => { m.local = v; paint(); })
    .catch((e) => { console.error("[speech] could not read this PC's voice engines", e); showToast("Could not check this PC's voice setup."); });
  return () => { closed = true; listeners.abort(); player.stop(); };
}
