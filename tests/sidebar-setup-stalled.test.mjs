// @vitest-environment jsdom
//
// Daemon boot-state surfaces. The centered pane (paneEmptyStateHtml) owns the
// "Setting up..." indicator: an ANIMATED spinner in the middle of the screen
// while the daemon is connecting, an amber warning once the stall flag is set
// (daemon stayed unreachable past the threshold - the 2026-06-12 incident had
// it spinning forever with no hint), and "Select or create a session" when
// connected.

import { describe, it, expect, vi, beforeEach } from "vitest";

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn(async () => ({})) }));

const { paneEmptyStateHtml } = await import("../src/views/sessions/sessions-helpers.ts");

describe("paneEmptyStateHtml (centered daemon boot state)", () => {
  it("shows the animated setup spinner while the daemon is connecting", () => {
    for (const connected of [null, false]) {
      const html = paneEmptyStateHtml(connected, false);
      expect(html).toContain("session-empty--setup");
      expect(html).toContain("ph-spinner");
      expect(html).toContain("Setting up");
    }
  });

  it("shows the amber stalled warning once the stall flag is set", () => {
    const html = paneEmptyStateHtml(false, true);
    expect(html).toContain("session-empty--stalled");
    expect(html).toContain("ph-warning");
    expect(html).toContain("Daemon unreachable");
    expect(html).not.toContain("Setting up");
  });

  it("shows select-or-create once connected (stall flag irrelevant)", () => {
    const html = paneEmptyStateHtml(true, true);
    expect(html).toContain("Select or create a session");
    expect(html).not.toContain("session-empty--setup");
  });
});
