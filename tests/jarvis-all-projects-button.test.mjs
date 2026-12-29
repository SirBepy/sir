// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/jarvis-zones.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts

// Joe, 2026-12-28: "i just tried clicking on the 'All projects' button and nothing happens". The Projects card's
// header label was a bare span with no click handler. It is a button now, and the dashboard's `act` answers it by
// opening the project picker (session-controls `triggerNewSessionGlobal`, the sidebar's New chat).

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const { renderJarvisProjects } = await import("../src/views/sessions/chat-dashboard/jarvis-zones.ts");

describe("the Projects card's All projects", () => {
  for (const phone of [false, true]) {
    it(`is a button the dashboard can act on (${phone ? "phone" : "desktop"})`, () => {
      const host = document.createElement("div");
      host.innerHTML = renderJarvisProjects({ phone, rows: [] }, null);
      const all = host.querySelector(".jv-all");
      expect(all?.tagName).toBe("BUTTON");
      expect(all?.getAttribute("data-act")).toBe("jv-all");
      expect(all?.textContent).toBe("All projects");
    });
  }

  it("has an act branch that picks a project and opens its page", () => {
    const src = readFileSync("src/views/sessions/chat-dashboard/chat-dashboard.ts", "utf8");
    expect(src).toMatch(/name === "jv-all"[\s\S]{0,300}pickAndOpenProject/);
    expect(src).not.toMatch(/name === "jv-all"[\s\S]{0,300}triggerNewSessionGlobal/);
  });
});
