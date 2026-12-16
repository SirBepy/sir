// asserts: android/src/handoff-view.js
// The Android shell's bar hands the tapped tab to the daemon-served app as #<view>, and its
// automatic handoff (no tap) adds none. android/src has no bundler, so the script is
// evaluated the way the page loads it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

function loadHandoffView() {
  const sandbox = { URL };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(read("android/src/handoff-view.js"), sandbox);
  return sandbox.HandoffView;
}

describe("shell handoff view", () => {
  const { viewForTab, handoffUrl } = loadHandoffView();

  it("maps each tab of the shell bar to the app's router view", () => {
    expect(viewForTab("chats")).toBe("sessions");
    expect(viewForTab("dash")).toBe("dashboard");
    expect(viewForTab("settings")).toBe("settings");
  });

  it("gives no view for Jarvis, the recorder itself or a name that is not a tab", () => {
    for (const key of ["jarvis", "voice", "x", "", undefined, "__proto__", "toString"]) {
      expect(viewForTab(key)).toBeNull();
    }
  });

  it("puts the tapped view in the hash and keeps the shell version and the pair code", () => {
    const url = handoffUrl("http://127.0.0.1:27184/?pair=ABC", "0.2.172", "dashboard");
    expect(url).toBe("http://127.0.0.1:27184/?pair=ABC&shellv=0.2.172#dashboard");
  });

  it("adds no hash for an automatic handoff, so the app lands on its default screen", () => {
    expect(handoffUrl("http://127.0.0.1:27184/", "0.2.172")).toBe("http://127.0.0.1:27184/?shellv=0.2.172");
    expect(handoffUrl("https://pc.ts.net/", null, null)).toBe("https://pc.ts.net/");
  });

  it("is what the shell page and its bar actually call", () => {
    expect(read("android/src/index.html")).toMatch(/handoff-view\.js[\s\S]*voice\.js[\s\S]*app\.js/);
    expect(read("android/src/app.js")).toContain("HandoffView.handoffUrl(url, version, view)");
    expect(read("android/src/voice.js")).toMatch(/go\(window\.HandoffView\.viewForTab\(key\)/);
  });
});

describe("shell recorder stays the offline face", () => {
  it("keeps a bundled recorder driven by the native bridge alone and a native entry that falls back to it", () => {
    // voice.js talks to the bridge only; it never calls the PC.
    const voice = read("android/src/voice.js");
    expect(voice).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket/);
    // MainActivity opens the shell recorder whenever the WebView is not on the app.
    const kt = read("android/src-tauri/gen/android/app/src/main/java/com/sirbepy/conductor/mobile/MainActivity.kt");
    expect(kt).toContain("VoiceEntryPolicy.Face.SHELL -> openRecorderInShell");
    expect(kt).toContain("appOpenGiveUp(attempt + 1) -> openRecorderInShell");
  });
});
