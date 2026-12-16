import type { RecordingRow } from "./voice-bridge";

/** mm:ss, or h:mm:ss from an hour on. */
export function fmtClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const mm = String(m).padStart(2, "0");
  const ss = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function fmtSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "Today, 3:05 PM", "Yesterday, ...", else "Dec 4, ...". `now` is a seam for tests. */
export function fmtWhen(ms: number, now: Date = new Date()): string {
  const d = new Date(ms);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `Today, ${time}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return `Yesterday, ${time}`;
  return `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

export interface RowBadge {
  text: string;
  icon: string;
  tone: "neutral" | "warn" | "accent" | "ok";
}

const SAVED: RowBadge = { text: "Saved on phone", icon: "device-mobile", tone: "neutral" };

const BADGES: Record<string, RowBadge> = {
  saved: SAVED,
  queued: { text: "Waiting for PC", icon: "hourglass-medium", tone: "warn" },
  uploading: { text: "Uploading", icon: "cloud-arrow-up", tone: "accent" },
  uploaded: { text: "Uploaded", icon: "check-circle", tone: "ok" },
  transcribed: { text: "Transcribed", icon: "text-aa", tone: "ok" },
  failed: { text: "Upload failed", icon: "warning", tone: "warn" },
};

/** Upload progress 0..100 for a row being uploaded, else null. */
export function uploadPercent(r: RecordingRow): number | null {
  if (r.state !== "uploading" || !r.sizeBytes) return null;
  return Math.min(100, Math.round((r.bytesUploaded / r.sizeBytes) * 100));
}

/** A state a build does not know reads as saved, the way the native index does. */
export function rowBadge(r: RecordingRow): RowBadge {
  const base = BADGES[r.state] ?? SAVED;
  const pct = uploadPercent(r);
  return pct === null ? base : { ...base, text: `${base.text} ${pct}%` };
}
