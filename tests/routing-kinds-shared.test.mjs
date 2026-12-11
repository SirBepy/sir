// @vitest-environment jsdom
// asserts: src/shared/routing-kinds.ts
// asserts: src/shared/modal-cancel.ts

// The Settings role list takes its job labels and icons from the shared kinds table, and the key
// modals share one Escape/backdrop binding.

import { describe, it, expect, vi } from "vitest";

const setBackdropCancel = vi.fn();
vi.mock("../src/shared/modal.ts", () => ({ setBackdropCancel: (...a) => setBackdropCancel(...a) }));

const { CHAT_KINDS, CHAT_KIND_INFO } = await import("../src/shared/chat/chat-kinds.ts");
const { ROUTING_KINDS } = await import("../src/shared/routing-kinds.ts");

describe("routing kinds", () => {
  it("every job entry carries the shared table's label and icon, in its order", () => {
    const jobs = ROUTING_KINDS.filter((k) => k.group === "jobs");
    expect(jobs.map((k) => k.id)).toEqual([...CHAT_KINDS]);
    for (const k of jobs) {
      expect(k.label).toBe(CHAT_KIND_INFO[k.id].label);
      expect(k.icon).toBe(`ph ph-${CHAT_KIND_INFO[k.id].icon}`);
    }
  });
});

describe("bindModalCancel", () => {
  it("Escape and the backdrop cancel, and the undo removes the key listener", async () => {
    const { bindModalCancel } = await import("../src/shared/modal-cancel.ts");
    const cancel = vi.fn();
    const undo = bindModalCancel(cancel);
    expect(setBackdropCancel).toHaveBeenCalledWith(cancel);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(cancel).toHaveBeenCalledTimes(1);
    undo();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(cancel).toHaveBeenCalledTimes(1);
  });
});
