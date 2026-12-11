// @vitest-environment jsdom
//
// Two quick effort picks that both fail must put the shown choice back to the value the
// session last confirmed, not to the first pick (which failed too).
//
// asserts: src/views/sessions/model-effort-popover.ts

import { describe, it, expect, vi, beforeEach } from "vitest";

const ipcMock = { impl: async () => undefined };
vi.mock("../src/shared/ipc.ts", () => ({
  invoke: vi.fn((cmd, args) => ipcMock.impl(cmd, args)),
}));

const { ModelEffortPopover } = await import("../src/views/sessions/model-effort-popover.ts");

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = async () => { for (let i = 0; i < 6; i++) await flush(); };

function open() {
  const anchor = document.createElement("span");
  document.body.appendChild(anchor);
  const pop = new ModelEffortPopover();
  pop.open(anchor, {
    model: "", models: [], effort: "medium", effortEditable: true, sessionId: "s1",
    onModelChange: null, onEffortChange: null, onModelCommit: () => {}, onEffortCommit: () => {},
  });
  return pop;
}
const shown = () => document.querySelector('[data-me="effort"] .sb-me-value').textContent;
const buttons = () => [...document.querySelectorAll('[data-me="effort"] .sb-me-seg')];

describe("ModelEffortPopover effort picks", () => {
  beforeEach(() => {
    document.body.innerHTML = "";
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns to the saved choice when two quick picks both fail", async () => {
    ipcMock.impl = async () => { throw new Error("nope"); };
    open();
    buttons()[0].click(); // low
    buttons()[4].click(); // max
    expect(shown()).toBe("max");
    await settle();
    expect(shown()).toBe("medium");
    expect(buttons()[1].classList.contains("active")).toBe(true);
  });

  it("keeps a pick that succeeded when the next one fails", async () => {
    ipcMock.impl = async (_c, a) => { if (a.effort === "max") throw new Error("nope"); };
    open();
    buttons()[0].click();
    await settle();
    buttons()[4].click();
    await settle();
    expect(shown()).toBe("low");
  });
});
