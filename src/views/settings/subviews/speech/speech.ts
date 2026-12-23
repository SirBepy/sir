// Settings > Spoken asks: pick the voice that reads Joe's asks aloud, hear each one first, and set
// how it is silenced. Nothing is chosen until he picks (docs/architecture/speech.md).

import { html, render } from "lit-html";
import { invoke } from "../../../../shared/ipc";
import { getSettings } from "../../../../shared/state";
import { updateSettings } from "../../../../shared/settings-update";
import { showToast } from "../../../../shared/toast";
import { keyCodeLabel } from "../../../../shared/chat/voice/push-to-talk";
import { getStopKey, setStopKey, stopKeyAllowed } from "../../../../shared/speech";
import type { SpeechStatus, SpeechVoices, VoiceOption } from "../../../../types/ipc.generated";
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
  status: SpeechStatus | null;
  /** The voice id being rendered for a preview, so every Hear button waits for it. */
  hearing: string | null;
  capturing: boolean;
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

function quietLabel(s: SpeechStatus | null): string {
  if (!s?.quiet_until_ms) return "Quiet for 30 minutes";
  const t = new Date(s.quiet_until_ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return `Quiet until ${t}. Resume`;
}

function template(m: Model) {
  const chosen = chosenVoice();
  const options = m.voices?.options ?? [];
  const anyUnready = options.some((o) => !o.ready);
  const key = getStopKey();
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

        <div class="kit-section">
          <div class="kit-section-title">While it speaks</div>
          <div class="kit-row">
            <span class="kit-row-label">Quiet</span>
            <button type="button" class="btn-secondary" data-act="quiet">${quietLabel(m.status)}</button>
          </div>
          <div class="kit-row">
            <span class="kit-row-label">Stop key</span>
            <div class="sp-key">
              <button type="button" class="btn-secondary sp-key-btn" data-act="capture">${m.capturing ? "Press a key (Esc to cancel)" : key ? key.label : "Not set"}</button>
              <button type="button" class="btn-secondary" data-act="stop"><i class="ph ph-stop" aria-hidden="true"></i> Stop now</button>
            </div>
          </div>
          <p class="sp-hint">The Stop key cuts the line being read while the app window is focused. Quiet also cuts it, then holds every ask back for 30 minutes. Nothing is read during a meeting while "Pause notifications in meetings" is on. The order is the queue's own, so the most urgent ask is read first and the rest are counted ("and 2 more").</p>
        </div>

      </div>
    </div>`;
}

export async function renderSpeechView(root: HTMLElement): Promise<() => void> {
  const m: Model = { voices: null, status: null, hearing: null, capturing: false };
  const paint = () => render(template(m), root);
  const refreshStatus = async () => { m.status = await invoke<SpeechStatus>("speech_status").catch(() => null); };

  paint();
  try {
    [m.voices] = await Promise.all([invoke<SpeechVoices>("speech_voices"), refreshStatus()]);
  } catch (e) {
    console.error("[speech] could not load the voices", e);
    showToast("Could not load the voices.");
  }
  paint();

  let captureOff: (() => void) | null = null;
  const endCapture = () => { captureOff?.(); captureOff = null; m.capturing = false; paint(); };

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
      } else if (a === "quiet") {
        void invoke<SpeechStatus>("speech_quiet", { on: !m.status?.quiet_until_ms }).then((s) => { m.status = s; paint(); });
      } else if (a === "stop") {
        void invoke("speech_stop");
      } else if (a === "capture") {
        if (m.capturing) { endCapture(); return; }
        m.capturing = true;
        paint();
        const onKey = (ev: KeyboardEvent) => {
          ev.preventDefault();
          ev.stopPropagation();
          // A modifier alone is only half a chord, so keep waiting for the real key.
          if (ev.code !== "Escape" && !stopKeyAllowed(ev.code)) {
            if (/^(Shift|Control|Alt|Meta|OS|CapsLock|NumLock|ScrollLock|Fn)/.test(ev.code)) return;
            showToast("That key does something else. Pick another, or press Esc to cancel.");
            return;
          }
          if (ev.code !== "Escape") setStopKey({ code: ev.code, label: keyCodeLabel(ev.code) });
          endCapture();
        };
        document.addEventListener("keydown", onKey, true);
        captureOff = () => document.removeEventListener("keydown", onKey, true);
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
  return () => { captureOff?.(); listeners.abort(); };
}
