// Settings > Spoken asks: pick the voice that reads Joe's asks aloud and hear each one first.
// Nothing is chosen until he picks (docs/architecture/speech.md). Quiet and Stop do not live here:
// Quiet belongs to the modes popup and Stop is the Pause key plus a square shown while a line is read.

import { html, render } from "lit-html";
import { invoke } from "../../../../shared/ipc";
import { getSettings } from "../../../../shared/state";
import { updateSettings } from "../../../../shared/settings-update";
import { showToast } from "../../../../shared/toast";
import type { SpeechVoices, VoiceOption } from "../../../../types/ipc.generated";
import { settingsHeader } from "../../ui";
import "./speech.css";

/** The stored value for a chosen silence; `undefined` or `null` means nothing was chosen yet. */
export const VOICE_OFF = "off";

const VERDICT_LABEL: Readonly<Record<string, string>> = {
  suggested: "Suggested",
  liked: "You liked it",
  not_for_me: "Not for you",
};

interface Model {
  voices: SpeechVoices | null;
  /** The voice id being rendered for a preview, so every Hear button waits for it. */
  hearing: string | null;
}

export function chosenVoice(): string | null {
  const s = getSettings().speech as { voice?: string | null } | undefined;
  return s?.voice ?? null;
}

function verdictMark(o: VoiceOption) {
  const v = o.verdict;
  if (!v || !VERDICT_LABEL[v]) return "";
  return html`<span class=${`sp-verdict sp-verdict--${v}`}>${VERDICT_LABEL[v]}</span>`;
}

function voiceRow(o: VoiceOption, m: Model, chosen: string | null) {
  const selected = chosen === o.id;
  return html`
    <div class=${`sp-voice${selected ? " is-selected" : ""}${o.ready ? "" : " is-unready"}`} data-voice=${o.id}>
      <div class="sp-voice-head">
        <div class="sp-voice-pick" data-voice=${o.id} role="radio" aria-checked=${selected ? "true" : "false"} tabindex="0">
          <i class=${`ph ${selected ? "ph-radio-button" : "ph-circle"} sp-voice-radio`} aria-hidden="true"></i>
          <span class="sp-voice-name">${o.name}</span>
          <span class="sp-engine">${o.engine === "pocket" ? "Pocket" : "Piper"}</span>
          ${verdictMark(o)}
          ${o.ready ? "" : html`<span class="sp-needs">Needs setup</span>`}
        </div>
        <button type="button" class="btn-secondary sp-hear" data-act="hear" data-voice=${o.id}
          ?disabled=${!o.ready || m.hearing !== null}>
          <i class=${`ph ${m.hearing === o.id ? "ph-circle-notch sp-spin" : "ph-speaker-high"}`} aria-hidden="true"></i>
          ${m.hearing === o.id ? "Rendering" : "Hear it"}
        </button>
      </div>
      <div class="sp-voice-sound">${o.sound}</div>
      <ul class="sp-points">
        ${o.pros.map((p) => html`<li class="sp-pro"><i class="ph ph-plus-circle" aria-hidden="true"></i><span>${p}</span></li>`)}
        ${o.cons.map((c) => html`<li class="sp-con"><i class="ph ph-minus-circle" aria-hidden="true"></i><span>${c}</span></li>`)}
      </ul>
    </div>`;
}

function template(m: Model) {
  const chosen = chosenVoice();
  const options = m.voices?.options ?? [];
  const anyUnready = options.some((o) => !o.ready);
  return html`
    <div class="view view-settings-speech">
      ${settingsHeader("Spoken asks")}
      <div class="view-body">

        ${chosen === null ? html`
          <div class="sp-banner" role="status">
            <i class="ph ph-speaker-slash" aria-hidden="true"></i>
            <span>No voice is chosen, so nothing is read aloud. Pick one below, or choose no spoken asks.</span>
          </div>` : ""}

        <div class="kit-section">
          <div class="kit-section-title">Voice</div>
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
            ${options.map((o) => voiceRow(o, m, chosen))}
          </div>
          ${anyUnready ? html`
            <div class="sp-setup">
              <div class="sp-setup-text">The Pocket voices need a one-time setup on this PC (a few hundred MB, run once).${m.voices?.sidecar_found ? "" : " The tts-sidecar folder was not found next to the app."}</div>
              <div class="sp-setup-cmd">
                <code>${m.voices?.setup_command ?? ""}</code>
                <button type="button" class="btn-secondary" data-act="copy-setup"><i class="ph ph-copy" aria-hidden="true"></i> Copy</button>
              </div>
            </div>` : ""}
        </div>

      </div>
    </div>`;
}

export async function renderSpeechView(root: HTMLElement): Promise<() => void> {
  const m: Model = { voices: null, hearing: null };
  const paint = () => render(template(m), root);

  paint();
  try {
    m.voices = await invoke<SpeechVoices>("speech_voices");
  } catch (e) {
    console.error("[speech] could not load the voices", e);
    showToast("Could not load the voices.");
  }
  paint();

  const choose = async (id: string) => {
    try {
      await updateSettings((s) => { s.speech = { ...((s.speech as object) ?? {}), voice: id }; });
    } catch (e) {
      console.error("[speech] saving the voice failed", e);
      showToast("Could not save the voice.");
    }
    paint();
  };

  // One controller removes both handlers when the page closes, so re-entering never stacks them.
  const listeners = new AbortController();
  const { signal } = listeners;

  root.addEventListener("click", (e) => {
    const t = e.target as HTMLElement;
    const act = t.closest<HTMLElement>("[data-act]");
    if (act) {
      e.stopPropagation();
      const a = act.dataset.act;
      if (a === "hear" && act.dataset.voice && m.hearing === null) {
        m.hearing = act.dataset.voice;
        paint();
        invoke("speech_preview", { voiceId: act.dataset.voice })
          .catch((err) => showToast(`Could not play that voice: ${String(err)}`, { ttlMs: 9000 }))
          .finally(() => { m.hearing = null; paint(); });
      } else if (a === "copy-setup" && m.voices) {
        void navigator.clipboard.writeText(m.voices.setup_command).then(() => showToast("Copied."));
      }
      return;
    }
    const row = t.closest<HTMLElement>("[data-voice]");
    if (row?.dataset.voice) void choose(row.dataset.voice);
  }, { signal });
  root.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const pick = (e.target as HTMLElement).closest<HTMLElement>(".sp-voice-pick[data-voice]");
    if (!pick) return;
    e.preventDefault();
    void choose(pick.dataset.voice!);
  }, { signal });
  return () => listeners.abort();
}
