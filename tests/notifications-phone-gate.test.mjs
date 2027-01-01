// @vitest-environment jsdom
// Mute, notif cards and Output device persist via saveSettings(),
// which the daemon refuses from the phone - hidden there. The phone has no
// sounds toggle of its own (it played character voice lines only, now gone).
// Voice dictation, mic and push-to-talk live on the Voice page.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/shared/state.ts", () => ({ getSettings: () => ({}) }));

let remote = false;
vi.mock("../src/shared/transport.ts", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, isRemote: () => remote };
});

const { renderNotificationsView } = await import(
  "../src/views/settings/subviews/notifications/notifications.ts"
);
const { NOTIF_TYPES } = await import("../src/shared/settings-save.ts");

beforeEach(() => { remote = false; document.body.innerHTML = ""; });

describe("notifications settings screen on the phone", () => {
  it("hides desktop-only controls and shows the mute switches, with no phone sounds toggle, when remote", async () => {
    remote = true;
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = await renderNotificationsView(root);
    // The mute switches are phone-writable (set_setting); cards and the output device are PC-only.
    expect(root.querySelector("#muteAllSwitch")).not.toBeNull();
    expect(root.querySelector("#pauseInMeetingSwitch")).not.toBeNull();
    expect(root.querySelector("#notifCards")).toBeNull();
    expect(root.querySelector("#audioOutputDevice")).toBeNull();
    expect(root.querySelector("#phoneSoundsSwitch")).toBeNull();
    dispose();
  });

  it("shows every desktop-only section when not remote", async () => {
    const root = document.createElement("div");
    document.body.appendChild(root);
    const dispose = await renderNotificationsView(root);
    expect(root.querySelector("#muteAllSwitch")).not.toBeNull();
    expect(root.querySelector("#notifCards")).not.toBeNull();
    // Hydration cloned one card per notification type into #notifCards.
    expect(root.querySelectorAll("#notifCards .notif-card").length).toBe(NOTIF_TYPES.length);
    expect(root.querySelector("#audioOutputDevice")).not.toBeNull();
    // The sound and voice pickers are the app's cc-select, filled by code after connect.
    await Promise.resolve();
    const sound = root.querySelector("#notifCards .notif-sound-file");
    expect(sound.tagName).toBe("CC-SELECT");
    expect(sound.querySelectorAll("option").length).toBeGreaterThan(1);
    expect(sound.value).toMatch(/^sound\d\.mp3$/);
    expect(sound.querySelector(".ccs-trigger")).not.toBeNull();
    expect(root.querySelector("#phoneSoundsSwitch")).toBeNull();
    // Moved to the Voice page, or gone with the characters.
    for (const id of ["#voiceDictationSwitch", "#audioInputDevice", "#pttCaptureBtn", "#characterSoundsSection", "#selectOnSessionClickSwitch", "#phoneSoundsSwitch", "#muteSystemSwitch"]) {
      expect(root.querySelector(id)).toBeNull();
    }
    expect(root.querySelector("h2").textContent).toBe("Notifications");
    dispose();
  });
});
