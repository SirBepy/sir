// asserts: android/src/handoff-view.js
// The Android shell has no bottom bar, so every handoff to the daemon-served app lands on the app's default
// screen and carries only the shell version. android/src has no bundler, so the script is evaluated the way
// the page loads it.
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
  const { handoffUrl } = loadHandoffView();

  it("keeps the shell version and the pair code and adds no hash, so the app lands on its default screen", () => {
    expect(handoffUrl("http://127.0.0.1:27184/?pair=ABC", "0.2.172")).toBe("http://127.0.0.1:27184/?pair=ABC&shellv=0.2.172");
    expect(handoffUrl("http://127.0.0.1:27184/", "0.2.172")).toBe("http://127.0.0.1:27184/?shellv=0.2.172");
    expect(handoffUrl("https://pc.ts.net/", null)).toBe("https://pc.ts.net/");
  });

  it("is what the shell page calls, and no tab picker is left to hand a view over", () => {
    expect(read("android/src/index.html")).toMatch(/handoff-view\.js[\s\S]*connect-eta\.js[\s\S]*voice\.js[\s\S]*app\.js/);
    expect(read("android/src/app.js")).toContain("HandoffView.handoffUrl(url, version)");
    expect(read("android/src/voice.js")).not.toContain("viewForTab");
  });
});

describe("the shell has no bottom navigation bar", () => {
  it("draws no nav element, no bar buttons and no toast for one", () => {
    const html = read("android/src/index.html");
    expect(html).not.toMatch(/voice-nav|vnav|data-go=/);
    expect(read("android/src/voice.css")).not.toMatch(/vnav|voice-toast/);
    expect(read("android/src/voice.js")).not.toMatch(/voice-nav|voice-toast|data-go/);
  });

  it("opens the recorder from a button on the loading screen's top left and not at boot", () => {
    const html = read("android/src/index.html");
    expect(html).toMatch(/<section id="connecting-screen"[^>]*>\s*<button[^>]*id="connecting-voice-btn"/);
    const app = read("android/src/app.js");
    const boot = app.slice(app.indexOf("function showConnectingScreen"), app.indexOf("function showSetupScreen"));
    expect(boot).not.toContain("VoiceUi.show");
    expect(app).toMatch(/connectingVoiceBtn\.addEventListener\("click", \(\) => \{\s*VoiceUi\.show\("recorder"\)/);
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
