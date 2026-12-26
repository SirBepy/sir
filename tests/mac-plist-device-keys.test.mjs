// The signed macOS build runs under the hardened runtime: getUserMedia needs both the
// Info.plist usage string (or macOS ends the app) and the matching entitlement (or the
// device is refused as if denied). Nothing reads these plists at build time on Windows,
// so this pins each device the webview asks for: the camera for Take a photo, the
// microphone for dictation.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const info = readFileSync("src-tauri/Info.plist", "utf8");
const entitlements = readFileSync("src-tauri/Entitlements.plist", "utf8");

function stringFor(plist, key) {
  return plist.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]*)</string>`))?.[1] ?? "";
}

function isTrue(plist, key) {
  return new RegExp(`<key>${key.replace(/\./g, "\\.")}</key>\\s*<true\\s*/>`).test(plist);
}

describe("mac plist device keys", () => {
  for (const [usage, entitlement] of [
    ["NSCameraUsageDescription", "com.apple.security.device.camera"],
    ["NSMicrophoneUsageDescription", "com.apple.security.device.audio-input"],
  ]) {
    it(`${usage} has a reason and ${entitlement} is claimed`, () => {
      expect(stringFor(info, usage).trim().length).toBeGreaterThan(10);
      expect(isTrue(entitlements, entitlement)).toBe(true);
    });
  }
});
