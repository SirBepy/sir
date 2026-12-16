// Typed reads and calls over the native `ConductorVoice` bridge (docs/architecture/voice-notes.md).
// Every call is synchronous and local to the phone: nothing here touches the PC or the network, so
// the recorder keeps working when the link drops. A call that throws or answers junk reads as absent.

export type RecorderStatus = "idle" | "recording" | "paused";

export interface RecorderState {
  supported: boolean;
  status: RecorderStatus;
  elapsedMs: number;
  error: string | null;
  /** False only when the permission is known to be missing; undefined on a build that does not say. */
  micPermission?: boolean;
}

export type RecordingRowState = "recording" | "saved" | "queued" | "uploading" | "uploaded" | "transcribed" | "failed";

export interface RecordingRow {
  id: string;
  recordedAtMs: number;
  durationMs: number;
  sizeBytes: number;
  bytesUploaded: number;
  state: RecordingRowState;
  error: string | null;
}

interface Bridge {
  [method: string]: ((...args: unknown[]) => string) | undefined;
}

function bridge(): Bridge | null {
  return (window as { ConductorVoice?: Bridge }).ConductorVoice ?? null;
}

function call(method: string, ...args: unknown[]): unknown {
  const b = bridge();
  const fn = b?.[method];
  if (typeof fn !== "function") return null;
  try {
    return JSON.parse(fn.apply(b, args));
  } catch (e) {
    console.error(`ConductorVoice.${method} failed`, e);
    return null;
  }
}

const STATUSES: RecorderStatus[] = ["idle", "recording", "paused"];

export function readState(): RecorderState | null {
  const raw = call("state") as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") return null;
  const status = STATUSES.includes(raw.status as RecorderStatus) ? (raw.status as RecorderStatus) : "idle";
  return {
    supported: raw.supported !== false,
    status,
    elapsedMs: Number(raw.elapsedMs) || 0,
    error: typeof raw.error === "string" && raw.error ? raw.error : null,
    micPermission: typeof raw.micPermission === "boolean" ? raw.micPermission : undefined,
  };
}

/** Newest first, as the bridge returns them; a recording still being written is left out. */
export function readList(): RecordingRow[] | null {
  const raw = call("list");
  if (!Array.isArray(raw)) return null;
  return raw
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .map((r) => ({
      id: String(r.id ?? ""),
      recordedAtMs: Number(r.recordedAtMs) || 0,
      durationMs: Number(r.durationMs) || 0,
      sizeBytes: Number(r.sizeBytes) || 0,
      bytesUploaded: Number(r.bytesUploaded) || 0,
      state: String(r.state ?? "saved") as RecordingRowState,
      error: typeof r.error === "string" && r.error ? r.error : null,
    }))
    .filter((r) => r.state !== "recording");
}

/** `started`, `already_recording`, `permission_requested`, `unsupported` or `locked`; null when the call failed. */
export function startRecording(): string | null {
  const r = call("start") as { result?: string } | null;
  return r?.result ?? null;
}

export function stopRecording(): void {
  call("stop");
}

export function dismissError(): void {
  call("dismissError");
}

export function canRetry(): boolean {
  return typeof bridge()?.retry === "function";
}

export function retryUpload(id: string): void {
  call("retry", id);
}

/** 0..1 when this build reports an audio level, else null (the meter then shows a steady pulse, not a fake level). */
export function readLevel(): number | null {
  const r = call("level") as { level?: unknown } | null;
  return typeof r?.level === "number" ? Math.min(1, Math.max(0, r.level)) : null;
}
