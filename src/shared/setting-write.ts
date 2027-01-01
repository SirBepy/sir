// One way to change a single setting that works on the desktop and on the phone.
// The desktop writes through `updateSettings` (a fresh read, the edit, a full save). The phone is
// refused `save_settings`, so it sends the key and value to `set_setting`, whose daemon side keeps
// to a fixed list of keys and checks each value (daemon/methods/phone_settings.rs). A key that is
// not on that list never reaches the phone's page as a control: it shows "Only on the PC".

import { invoke } from "./ipc";
import { getSettings, setSettings } from "./state";
import { updateSettings } from "./settings-update";
import { isRemote } from "./transport";

type Bag = Record<string, unknown>;

const isBag = (v: unknown): v is Bag => v !== null && typeof v === "object" && !Array.isArray(v);

/** The settings keys the phone may change, mirroring `KEYS` in daemon/methods/phone_settings.rs. */
export const PHONE_SETTING_KEYS: readonly string[] = [
  "theme", "defaultModel", "defaultEffort",
  "chatView", "chatDetail", "openSubAs", "dashboardSections", "autoCompact",
  "nextActionChips", "autoHideIdleChats", "openRelatedPreviewOnQuestion",
  "muteAll", "muteSounds", "muteSystemNotifications", "pauseInMeeting", "selectOnSessionClick", "voiceDictationEnabled",
];

/** An object value is merged into the stored one on both sides, so a caller names only what it changes. */
function merged(stored: unknown, value: unknown): unknown {
  return isBag(stored) && isBag(value) ? { ...stored, ...value } : value;
}

/** Sets one setting and puts the result in this window's settings cache. */
export async function writeSetting(key: string, value: unknown): Promise<void> {
  if (!isRemote()) {
    await updateSettings((fresh) => ({ ...fresh, [key]: merged(fresh[key], value) }));
    return;
  }
  const res = await invoke<{ value?: unknown }>("set_setting", { key, value });
  const cache = getSettings();
  setSettings({ ...cache, [key]: merged(cache[key], res?.value ?? value) });
}

/** The phone's one-row model and effort edit (`set_route_rule`); the desktop writes the whole rule itself. */
export async function writeRouteRule(group: string, kind: string, patch: { model?: string; effort?: string }): Promise<void> {
  await invoke("set_route_rule", { group, kind, ...patch });
}
