// @vitest-environment jsdom

// The About page names the app by the visible name (APP_NAME). productName in
// tauri.conf.json stays "Claude Conductor" on purpose: it keys the NSIS install
// folder and asset names, so it is not what the page shows.

import { describe, it, expect, vi } from "vitest";
import { APP_NAME } from "../src/shared/app-name.ts";

vi.mock("../src/shared/api.ts", () => ({
  api: {
    getVersionInfo: async () => ({ version: "1.0.0", build_date: "unknown", installed_at: null }),
    getUpdateState: async () => ({ state: "up-to-date" }),
    onUpdateStateChange: () => () => {},
  },
}));
vi.mock("../src/shared/state.ts", () => ({ getSettings: () => ({}) }));
vi.mock("../src/shared/settings-update.ts", () => ({ updateSettings: async () => {} }));

const { renderAboutView } = await import("../src/views/settings/subviews/about/about.ts");

describe("About page app name", () => {
  it("shows the visible app name", async () => {
    const root = document.createElement("div");
    await renderAboutView(root);
    expect(root.textContent).toContain(APP_NAME);
  });
});
