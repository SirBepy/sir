// Writes where one kind of Feed card sits: for every project (`Settings.feed_kinds`) or for one project only (that project's own
// `feed_kinds`, which beats it). Used by the card menu's "Stop showing cards like this" and by Settings > Feed.
//
// PERSISTENCE: both maps are stored in settings.json and survive a restart. That is the point of the card menu's rule: Joe
// expects "stop showing cards like this" to still hold tomorrow, so it is a stored setting and not a session-only mute.
// Nothing else here is kept.

import { invoke } from "../../../shared/ipc";
import { getSettings, setSettings, type SettingsShape } from "../../../shared/state";
import { isRemote } from "../../../shared/transport";
import { updateSettings } from "../../../shared/settings-update";
import { feedKindsOf, projectFeedKindsOf, type FeedKind, type FeedKindSettings, type FeedPlacement } from "../../../shared/chat/dashboard/feed-contract";
import { CHAT_VIEW_CHANGED } from "./chat-view-pref";

/** What a project's own entry is cleared with: the project then follows the all-projects value. */
export const INHERIT = "inherit";
export type FeedWrite = FeedPlacement | typeof INHERIT;

/** The entry stored for a kind in the map a write would change, `undefined` when none. */
export function storedFor(kind: FeedKind, projectId: string | null): FeedPlacement | undefined {
  const map = projectId ? projectFeedKindsOf(getSettings(), projectId) : feedKindsOf(getSettings());
  const v = map && Object.prototype.hasOwnProperty.call(map, kind) ? map[kind] : undefined;
  return v === "feed" || v === "history" || v === "hidden" ? v : undefined;
}

function withKind(map: FeedKindSettings, kind: FeedKind, value: FeedWrite): Record<string, unknown> {
  const next = { ...(map ?? {}) };
  if (value === INHERIT) delete next[kind];
  else next[kind] = value;
  return next;
}

/** The settings with one write applied. A project the settings do not list is left alone (the daemon refuses it too). */
export function applyWrite(s: SettingsShape, kind: FeedKind, value: FeedWrite, projectId: string | null): SettingsShape {
  if (!projectId) return { ...s, feed_kinds: withKind(feedKindsOf(s), kind, value) } as SettingsShape;
  return {
    ...s,
    projects: (s.projects ?? []).map((p) => (p.id === projectId ? { ...p, feed_kinds: withKind(feedKindsOf(p as never), kind, value) } : p)),
  } as SettingsShape;
}

/** Stores one write. The desktop re-reads the settings inside `updateSettings` so a concurrent write is kept; the phone is
 *  refused `save_settings`, so its one write is `set_feed_kind` (its project form rides on the value as `<place>@<id>`, the
 *  phone's transport forwards only kind and value) and the page keeps its own copy in step. Redraws the open dashboard. */
export async function writeFeedKind(kind: FeedKind, value: FeedWrite, projectId: string | null): Promise<void> {
  if (isRemote()) {
    await invoke("set_feed_kind", { kind, value: projectId ? `${value}@${projectId}` : value });
    setSettings(applyWrite(getSettings(), kind, value, projectId));
  } else {
    await updateSettings((fresh) => applyWrite(fresh, kind, value, projectId));
  }
  document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED));
}
