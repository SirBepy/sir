// The phone's recorder screen and its recordings list (docs/architecture/voice-notes.md).
// Both draw from the native `ConductorVoice` bridge alone, so they work with no PC and no link:
// recording runs in a native service, and a dropped link neither stops it nor hides this screen.
// "voice" is a bar screen (the bar's second place); "voice-list" hangs off it, with no bar.

import { html, nothing, render, type TemplateResult } from "lit-html";
import { repeat } from "lit-html/directives/repeat.js";
import { showView } from "../../shared/navigation";
import { isRemote } from "../../shared/transport";
import { isViewHidden, onViewVisibility } from "../../shared/view-visibility";
import { voiceViewAvailable, watchVoiceChanges } from "../../shared/mobile/voice-entry";
import {
  canRetry, dismissError, readLevel, readList, readState, retryUpload, startRecording, stopRecording,
  type RecorderState, type RecordingRow,
} from "./voice-bridge";
import { fmtClock, fmtSize, fmtWhen, rowBadge, uploadPercent } from "./voice-format";
import "./voice.css";

const BARS = 24;
const STATE_POLL_MS = 1000;
const TICK_MS = 250;
const METER_MS = 120;

// ---- the recorder ----

export function renderVoiceRecorder(root: HTMLElement): () => void {
  let st: RecorderState | null = readState();
  // A note for the safe-state line that the bridge's state does not carry (a refused start).
  let notice: string | null = null;
  let stateAt = performance.now();
  let lastPoll = stateAt;
  let lastMeter = 0;
  const levels: number[] = new Array(BARS).fill(0);

  const recording = (): boolean => !!st && (st.status === "recording" || st.status === "paused");

  function elapsedNow(): number {
    if (!st) return 0;
    // The clock runs from the last read so the digits move every second without a bridge call per frame.
    return st.status === "recording" ? st.elapsedMs + (performance.now() - stateAt) : st.elapsedMs;
  }

  function safeLine(): { tone: "ok" | "error" | "neutral"; text: string } {
    if (st?.error) return { tone: "error", text: st.error };
    if (notice) return { tone: "error", text: notice };
    if (st?.status === "paused") {
      return { tone: "neutral", text: "Paused for a call or alarm. It resumes by itself, and what you recorded is on this phone." };
    }
    if (st?.status === "recording") {
      return { tone: "ok", text: "Safe to lock the screen. It keeps recording and saves on this phone when you stop." };
    }
    if (st?.micPermission === false) return { tone: "neutral", text: "Tap the button to allow the microphone, then it starts." };
    return { tone: "neutral", text: "" };
  }

  function onRecButton(): void {
    notice = null;
    if (recording()) {
      stopRecording();
    } else {
      const result = startRecording();
      if (result === "locked") notice = "Unlock the app to start a note.";
      else if (result === null) notice = "The recorder did not answer. Try again.";
    }
    refresh();
  }

  function view(): TemplateResult {
    const rec = recording();
    const paused = st?.status === "paused";
    // No bridge at all (a desktop or browser landing on #voice) reads as unsupported, so Start is off.
    const unsupported = st?.supported === false || !voiceViewAvailable();
    const line = safeLine();
    return html`
      <div class="view view-voice" data-rec=${rec ? (paused ? "paused" : "on") : "off"}>
        <div class="view-header vv-head">
          <div class="vv-head-spacer"></div>
          <button type="button" class="icon-btn vv-list-btn" aria-label="All recordings" title="All recordings" @click=${() => showView("voice-list")}>
            <i class="ph ph-list-bullets"></i>
          </button>
        </div>
        <div class="view-body vv-body">
          <div class="vv-timer" role="timer" aria-label="Recording time"></div>
          <div class="vv-label">${rec ? (paused ? "Paused" : "Recording") : "Ready"}</div>
          <div class="vv-meter" aria-hidden="true">${Array.from({ length: BARS }, () => html`<b></b>`)}</div>
          <button type="button" class="vv-btn ${rec ? "is-recording" : ""}" aria-label=${rec ? "Stop recording" : "Start recording"} ?disabled=${unsupported} @click=${onRecButton}>
            <i class="ph-fill ${rec ? "ph-stop" : "ph-microphone"}"></i>
          </button>
          <div class="vv-safe" data-tone=${line.tone} ?data-empty=${!line.text && !unsupported}>
            <p>${unsupported ? "This phone cannot record voice notes." : line.text}</p>
            ${st?.error ? html`<button type="button" class="vv-dismiss" @click=${() => { dismissError(); refresh(); }}>Dismiss</button>` : nothing}
          </div>
        </div>
      </div>`;
  }

  function paintClock(): void {
    const el = root.querySelector<HTMLElement>(".vv-timer");
    if (el) el.textContent = fmtClock(elapsedNow());
  }

  // Bars carry transform, not height, so the meter animates on the compositor. With no level from
  // the bridge they show a steady "recording is alive" pulse, never an invented level.
  function paintMeter(now: number): void {
    if (now - lastMeter < METER_MS) return;
    lastMeter = now;
    const live = st?.status === "recording";
    const level = live ? (readLevel() ?? 0.25 + 0.2 * Math.sin(now / 420)) : 0;
    levels.shift();
    levels.push(level);
    const meter = root.querySelector<HTMLElement>(".vv-meter");
    if (!meter) return;
    meter.dataset.live = live ? "1" : "0";
    Array.from(meter.children).forEach((b, i) => {
      (b as HTMLElement).style.transform = `scaleY(${live ? 0.08 + (levels[i] ?? 0) * 0.92 : 0.08})`;
    });
  }

  function paint(): void {
    render(view(), root);
    paintClock();
  }

  // A read that fails keeps the last state for a few polls (one bad read is a blip), then drops it,
  // so a dead service never leaves "Recording" and a running clock on screen.
  const MAX_MISSES = 3;
  let misses = 0;
  function applyRead(next: RecorderState | null, now: number): void {
    if (next) {
      misses = 0;
      st = next;
      stateAt = now;
    } else if (++misses >= MAX_MISSES) {
      st = null;
    }
  }

  function refresh(): void {
    applyRead(readState(), performance.now());
    paint();
  }

  const onTick = (): void => {
    const now = performance.now();
    // state() is cheap; __ccVoiceChanged drives the rest. The poll catches a missed notification
    // (the service stopped from its own notification, or died) so the button never lies.
    if (now - lastPoll >= STATE_POLL_MS) {
      lastPoll = now;
      const key = (s: RecorderState | null): string => (s ? `${s.status}|${s.error}|${s.micPermission}` : "");
      const before = key(st);
      applyRead(readState(), now);
      if (key(st) !== before) paint();
    }
    paintClock();
    paintMeter(now);
  };
  // The router keeps this screen mounted behind the bar, so its clock and meter run only while it
  // is on show. A screen the router never keeps (a browser without the phone shell) has no show
  // event and runs from the start.
  let tick = 0;
  const startTicking = (): void => { if (!tick) tick = window.setInterval(onTick, TICK_MS); };
  const stopTicking = (): void => { window.clearInterval(tick); tick = 0; };
  if (!isViewHidden(root) || !isRemote()) startTicking();
  const offVisibility = onViewVisibility(root, (visible) => {
    if (!visible) { stopTicking(); return; }
    refresh();
    startTicking();
  });
  const unwatch = watchVoiceChanges(refresh, "voice-view");
  paint();

  return () => {
    stopTicking();
    offVisibility();
    unwatch();
  };
}

// ---- the recordings list ----

function rowTpl(r: RecordingRow): TemplateResult {
  const badge = rowBadge(r);
  const pct = uploadPercent(r);
  const meta = [r.durationMs ? fmtClock(r.durationMs) : "", fmtSize(r.sizeBytes)].filter(Boolean).join(" · ");
  return html`
    <li class="vv-row" data-state=${r.state}>
      <div class="vv-row-main">
        <span class="vv-row-title">${fmtWhen(r.recordedAtMs)}</span>
        <span class="vv-row-meta">${meta}</span>
      </div>
      <span class="vv-badge" data-tone=${badge.tone}><i class="ph ph-${badge.icon}"></i><span>${badge.text}</span></span>
      ${pct !== null ? html`<div class="vv-progress"><div style="transform:scaleX(${pct / 100})"></div></div>` : nothing}
      ${r.error ? html`<p class="vv-row-error">${r.error}</p>` : nothing}
      ${r.state === "failed" && canRetry()
        ? html`<button type="button" class="vv-retry" @click=${() => { retryUpload(r.id); }}>Retry</button>`
        : nothing}
    </li>`;
}

export function renderVoiceList(root: HTMLElement): () => void {
  let rows: RecordingRow[] = readList() ?? [];

  function paint(): void {
    render(html`
      <div class="view view-voice view-voice-list">
        <div class="view-header">
          <button type="button" class="icon-btn menu-lead-back" aria-label="Back" title="Back" @click=${() => showView("voice")}>
            <i class="ph ph-arrow-left"></i>
          </button>
          <h2>Recordings</h2>
          <div class="vv-head-spacer"></div>
        </div>
        <div class="view-body vv-body vv-list-body">
          ${rows.length
            ? html`<ul class="vv-list">${repeat(rows, (r) => r.id, rowTpl)}</ul>`
            : html`<p class="vv-empty">No recordings yet. They are saved on this phone the moment you stop.</p>`}
        </div>
      </div>`, root);
  }

  const unwatch = watchVoiceChanges(() => { rows = readList() ?? rows; paint(); }, "voice-list");
  paint();
  return unwatch;
}
