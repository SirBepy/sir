// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/sub-step-line.ts

// The sub pane's one-line plan: the label and segment derivation (22 steps, finished, none active, none at
// all) and the in-place patching of the line and its list.

import { describe, it, expect } from "vitest";

const { stepLineModel, SubStepLine } = await import("../src/views/sessions/chat-dashboard/sub-step-line.ts");

const plan = (n, active, doneBefore = active) =>
  Array.from({ length: n }, (_, i) => ({ text: `Step text ${i + 1}`, status: i < doneBefore ? "done" : i === active ? "active" : "pending" }));

describe("stepLineModel", () => {
  it("a 22-step plan with the 14th active reads Step 14 of 22 and names it", () => {
    const m = stepLineModel(plan(22, 13));
    expect(m.label).toBe("Step 14 of 22");
    expect(m.name).toBe("Step text 14");
    expect(m.segs).toHaveLength(22);
    expect(m.segs.filter((s) => s === "done")).toHaveLength(13);
    expect(m.segs[13]).toBe("active");
    expect(m.segs[14]).toBe("rest");
    expect(m.active).toBe(13);
  });

  it("a finished plan reads All M steps done, skipped steps counting as done", () => {
    const steps = plan(4, -1, 4);
    steps[1].status = "skipped";
    const m = stepLineModel(steps);
    expect(m.label).toBe("All 4 steps done");
    expect(m.name).toBe("");
    expect(m.active).toBe(-1);
  });

  it("no active step reads K of M done", () => {
    const m = stepLineModel(plan(6, -1, 2));
    expect(m.label).toBe("2 of 6 done");
    expect(m.name).toBe("");
  });

  it("no plan at all is no line", () => {
    expect(stepLineModel(null)).toBeNull();
    expect(stepLineModel([])).toBeNull();
  });
});

describe("SubStepLine", () => {
  const mount = () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    return { host, line: new SubStepLine(host) };
  };

  it("a sub with no plan draws nothing; a plan shows the line, one segment and one row per step", () => {
    const { host, line } = mount();
    line.set(null, false);
    expect(host.hidden).toBe(true);
    line.set(plan(5, 1), false);
    expect(host.hidden).toBe(false);
    expect(host.querySelector(".sbp-prog-n").textContent).toBe("Step 2 of 5");
    expect(host.querySelectorAll(".sbp-seg")).toHaveLength(5);
    expect(host.querySelectorAll(".sbp-step")).toHaveLength(5);
    line.dispose();
  });

  it("a plan update patches rows in place: the nodes stay and only the changed one is touched", () => {
    const { host, line } = mount();
    line.set(plan(5, 1), false);
    const rows = [...host.querySelectorAll(".sbp-step")];
    const segs = [...host.querySelectorAll(".sbp-seg")];
    line.set(plan(5, 2), false);
    expect([...host.querySelectorAll(".sbp-step")]).toEqual(rows);
    expect([...host.querySelectorAll(".sbp-seg")]).toEqual(segs);
    expect(host.querySelector(".sbp-prog-n").textContent).toBe("Step 3 of 5");
    expect(rows[2].className).toContain("sbp-step--active");
    line.set(plan(6, 2), false);
    expect(host.querySelectorAll(".sbp-step")).toHaveLength(6);
    expect(rows.every((r) => r.isConnected)).toBe(true);
    line.dispose();
  });

  it("a finished sub's unticked step reads as left open", () => {
    const { host, line } = mount();
    line.set(plan(3, 1), true);
    expect(host.querySelectorAll(".sbp-step--left")).toHaveLength(2);
    line.dispose();
  });

  it("a click opens the list, Escape closes it first, a press outside closes it too", () => {
    const { host, line } = mount();
    line.set(plan(22, 13), false);
    host.querySelector(".sbp-prog").click();
    expect(line.isOpen).toBe(true);
    expect(host.dataset.open).toBeDefined();
    const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.dispatchEvent(esc);
    expect(line.isOpen).toBe(false);
    expect(esc.defaultPrevented).toBe(true);
    host.querySelector(".sbp-prog").click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(line.isOpen).toBe(false);
    host.querySelector(".sbp-prog").click();
    host.querySelector(".sbp-prog").click();
    expect(line.isOpen).toBe(false);
    line.dispose();
  });

  it("losing the plan while open closes the list", () => {
    const { line } = mount();
    line.set(plan(3, 1), false);
    line.open();
    line.set(null, false);
    expect(line.isOpen).toBe(false);
    line.dispose();
  });
});
