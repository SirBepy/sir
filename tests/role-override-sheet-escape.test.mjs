// @vitest-environment jsdom
// asserts: src/views/sessions/project-dashboard/project-config/role-override-sheet.ts

// The project's role override popup closes on Escape like the other modals, and stops listening once closed.

import { describe, it, expect, vi } from "vitest";

const closeHostCard = vi.fn();
const dispose = vi.fn();
vi.mock("../src/shared/modal.ts", () => ({
  closeHostCard: (...a) => closeHostCard(...a),
  modalCardSlot: () => document.createElement("div"),
  presentHostCard: async (fn) => { fn(); },
  setBackdropCancel: () => {},
}));
vi.mock("../src/views/settings/subviews/models-providers/sheet-controller.ts", () => ({
  mountSheetController: () => ({ dispose }),
}));
vi.mock("../src/views/settings/subviews/models-providers/models-providers.css", () => ({}));

const { openOverrideSheet } = await import("../src/views/sessions/project-dashboard/project-config/role-override-sheet.ts");

describe("role override sheet", () => {
  it("Escape closes it once and the key listener is gone after", async () => {
    const done = openOverrideSheet({
      projectName: "p", groupId: "g", kind: "k", rule: {}, ctx: () => ({}), onRule: () => {}, onReset: () => {},
    });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await done;
    expect(closeHostCard).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(closeHostCard).toHaveBeenCalledTimes(1);
  });
});
