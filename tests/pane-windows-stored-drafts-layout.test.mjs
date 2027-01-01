// @vitest-environment jsdom
// asserts: src/views/sessions/pane-windows/manager.ts, src/views/sessions/pane-windows/memory.ts, src/views/sessions/pane-windows/panels.ts

// Round 10 of the living topic cards removed the Drafts panel. A chat's window layout and split choice are remembered
// across restarts, so every PC holds layouts that name a "drafts" tab (the split's own stored choice is covered by e2e/view-harness/split-panels.view.spec.ts). Loading one must neither throw nor draw a
// panel that no longer exists, and the other tabs of that layout must stay where Joe put them.

import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("../src/shared/ipc", () => ({ invoke: () => Promise.resolve() }));
vi.mock("../src/shared/events", () => ({ listen: () => Promise.resolve(() => {}) }));
const stubPanel = () => ({ setSessionScope() {}, setCwd() {}, refresh() {}, destroy() {} });
vi.mock("../src/views/sessions/backlog-panel/backlog-panel", () => ({ mountBacklogPanel: stubPanel }));

const { PaneWindows } = await import("../src/views/sessions/pane-windows/manager.ts");

const stubTab = () => ({ setSessionScope() {}, refresh() {}, closeMenus() {}, destroy() {} });

function mountPane() {
  const pane = document.createElement("div");
  const layer = document.createElement("div");
  pane.appendChild(layer);
  document.body.appendChild(pane);
  const windows = new PaneWindows(pane, layer, { mountPreview: stubTab, onChange() {} });
  return { layer, windows };
}

function seedLayout(sessionId, windows) {
  const store = JSON.parse(localStorage.getItem("cc.paneWindows.chats") ?? "{}");
  store[sessionId] = { layout: { windows, dockShare: { left: null, right: null } }, at: Date.now() };
  localStorage.setItem("cc.paneWindows.chats", JSON.stringify(store));
}

const win = (id, tabs, active, open = false) => ({ id, tabs, active, placement: { kind: "dock", side: "right" }, open });

beforeEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

describe("a layout stored while Drafts was a panel", () => {
  it("loads without a Drafts tab or window, and keeps the tabs it shared a window with", () => {
    seedLayout("old", [win("w-shared", ["drafts", "preview"], "drafts"), win("w-backlog", ["backlog"], "backlog", true)]);
    const { layer, windows } = mountPane();
    expect(() => windows.setSessionScope("old", "/repo")).not.toThrow();
    expect(layer.querySelector('[data-spine="drafts"], [data-panel="drafts"]')).toBeNull();
    expect(layer.querySelector('[data-panel="preview"]')).not.toBeNull();
    const open = [...layer.querySelectorAll(".pw-window")].filter((w) => !w.hidden);
    expect(open).toHaveLength(1);
    expect(open[0].dataset.active).toBe("backlog");
  });

  it("a window that held only Drafts is gone, and the panels still open from their own buttons", () => {
    seedLayout("old", [win("w-drafts", ["drafts"], "drafts", true)]);
    const { layer, windows } = mountPane();
    windows.setSessionScope("old", "/repo");
    expect([...layer.querySelectorAll(".pw-window")].filter((w) => !w.hidden)).toHaveLength(0);
    windows.openPanel("backlog");
    const open = [...layer.querySelectorAll(".pw-window")].filter((w) => !w.hidden);
    expect(open).toHaveLength(1);
    expect(open[0].dataset.active).toBe("backlog");
  });

  it("a stored Drafts card from the older single-card memory does not reopen anything", () => {
    localStorage.setItem("cc.fabCard.chats", JSON.stringify({ old: { panel: "drafts" } }));
    const { layer, windows } = mountPane();
    windows.setSessionScope("old", "/repo");
    expect([...layer.querySelectorAll(".pw-window")].filter((w) => !w.hidden)).toHaveLength(0);
  });
});

describe("a layout stored while Joe's own Todos was a panel", () => {
  it("loads without a Todos tab, keeps the other tab of its window, and drops a window that held only Todos", () => {
    seedLayout("old", [
      win("w-shared", ["todos", "backlog"], "todos", true),
      win("w-todos", ["todos"], "todos", true),
    ]);
    const { layer, windows } = mountPane();
    expect(() => windows.setSessionScope("old", "/repo")).not.toThrow();
    expect(layer.querySelector('[data-spine="todos"], [data-panel="todos"]')).toBeNull();
    const open = [...layer.querySelectorAll(".pw-window")].filter((w) => !w.hidden);
    expect(open).toHaveLength(1);
    expect(open[0].dataset.active).toBe("backlog");
  });
});
