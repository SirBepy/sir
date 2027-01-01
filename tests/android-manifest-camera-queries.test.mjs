// "Take a photo" opens the phone's camera app through wry's WebView file chooser, which calls
// Intent(ACTION_IMAGE_CAPTURE).resolveActivity(packageManager) and, on null, quietly falls back to
// the plain file picker. From Android 11 a null is what every app gets for an intent its manifest
// does not declare in <queries>, so dropping the declaration makes the camera never open. This pins
// it against a silent revert (`cargo tauri android init` can regenerate gen/android).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const manifest = readFileSync("android/src-tauri/gen/android/app/src/main/AndroidManifest.xml", "utf8");

describe("android manifest camera visibility", () => {
  const queries = manifest.match(/<queries\b[^>]*>([\s\S]*?)<\/queries>/)?.[1] ?? "";

  it("declares the image capture intent in <queries>", () => {
    expect(queries).toMatch(/<action\s+android:name="android\.media\.action\.IMAGE_CAPTURE"\s*\/>/);
  });

  it("declares the video capture intent in <queries>", () => {
    expect(queries).toMatch(/<action\s+android:name="android\.media\.action\.VIDEO_CAPTURE"\s*\/>/);
  });
});
