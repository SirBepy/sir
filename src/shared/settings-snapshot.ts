/**
 * Last good get_settings answer, kept in localStorage so a cold boot or the
 * full page reload after the recorder paints at once from it and revalidates
 * in the background, instead of showing the "Connecting" dial every time.
 *
 * Persistence is justified by exactly one behaviour: surviving that full page
 * reload. Nothing else reads it. A missing, unreadable or older-shaped entry
 * is treated as "no snapshot" (the dial then shows as on a first launch).
 */

import type { SettingsShape } from "./state";

const KEY = "cc.settingsSnapshot";
/** Bump when the stored envelope changes; an entry with another version is ignored. */
const VERSION = 1;

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** The saved settings, or null when there is none or it cannot be trusted. */
export function loadSettingsSnapshot(
  storage: StorageLike | null = defaultStorage(),
): SettingsShape | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { v?: unknown; settings?: unknown } | null;
    if (!parsed || parsed.v !== VERSION) return null;
    const s = parsed.settings;
    if (!s || typeof s !== "object" || Array.isArray(s)) return null;
    return s as SettingsShape;
  } catch {
    return null;
  }
}

export function saveSettingsSnapshot(
  settings: SettingsShape,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(KEY, JSON.stringify({ v: VERSION, settings }));
  } catch {
    /* quota or private mode: the next boot just shows the dial */
  }
}

/** True when the fresh answer differs from what was painted, so a revalidate
 *  that changed nothing repaints nothing (no visible stale-then-fresh flash). */
export function settingsDiffer(a: SettingsShape | null, b: SettingsShape): boolean {
  if (!a) return true;
  try {
    return JSON.stringify(a) !== JSON.stringify(b);
  } catch {
    return true;
  }
}
