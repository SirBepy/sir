// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/chat-dashboard/project-scope-source.ts
// asserts: src/views/sessions/chat-dashboard/todos-card.ts
// asserts: src/views/sessions/chat-dashboard/dashboard-zones.ts
// asserts: src/views/sessions/project-dashboard/dash-todo-chart.ts

// Joe, 2026-12-30 ("little charts for how many to-dos we have left"): the merged project page draws the old page's Todos chart in
// its right column under the Plan card. It reads the project's daemon snapshot, shows a placeholder until the first read lands,
// and never appears off a project's page or when the project has no todo files.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const invoke = vi.fn();
// A failing read goes around the spy: vitest's spy re-throws a rejected result into a promise nobody awaits and reports it.
let rejecting = false;
vi.mock("../src/shared/ipc", () => ({ invoke: (...a) => (rejecting ? Promise.reject(new Error("boom")) : invoke(...a)) }));

const { deriveDashboard, SECTION_DEFAULTS } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { ProjectStatsSource, STATS_TTL_MS } = await import("../src/views/sessions/chat-dashboard/project-scope-source.ts");
const { TodosCard } = await import("../src/views/sessions/chat-dashboard/todos-card.ts");
const { renderZone } = await import("../src/views/sessions/chat-dashboard/dashboard-zones.ts");

const NO_LISTS = { servers: [], plan: [], scheduled: [], due: null };
const NOW = new Date(2026, 11, 30, 15, 0, 0).getTime();
const scope = { key: "project:x", cwd: "C:/work/a", projectId: "p-a", machineId: null, name: "a", chatIds: new Set(["sub-a"]) };
const days = (n) => Array.from({ length: n }, (_, i) => ({ date: `2026-11-${String(i + 1).padStart(2, "0")}`, created: 1, done: i % 2, open: 10 + i }));
const stats = (n = 12) => ({ days: days(n), open_now: 58, claimed_now: 7 });
const input = (over = {}) => ({
  messages: [], plans: [], now: NOW, sessionId: "jarvis-1", mainChat: true,
  jarvis: { asks: [], projects: [], faces: {}, look: "p1" }, projectScope: scope, ...over,
});
const rightIds = (d) => d.right.map((z) => z.id);

describe("the Todos zone", () => {
  it("sits in the right column under the Plan card on a project's page", () => {
    const d = deriveDashboard(input({ projectStats: { ...NO_LISTS, ship: [], todoStats: stats() } }));
    const ids = rightIds(d);
    expect(ids).toContain("todos");
    expect(ids.indexOf("todos")).toBeGreaterThan(ids.indexOf("plan"));
    expect(d.right.find((z) => z.id === "todos").state.stats.open_now).toBe(58);
  });

  it("draws a placeholder (stats null) until the project's first read lands", () => {
    const d = deriveDashboard(input());
    expect(d.right.find((z) => z.id === "todos").state.stats).toBeNull();
  });

  it("is not drawn off a project's page, for a project with no todo files, or when Joe switched it off", () => {
    expect(rightIds(deriveDashboard(input({ projectScope: undefined, projectStats: { ...NO_LISTS, ship: [], todoStats: stats() } })))).not.toContain("todos");
    expect(rightIds(deriveDashboard(input({ projectStats: { ...NO_LISTS, ship: [], todoStats: null } })))).not.toContain("todos");
    expect(rightIds(deriveDashboard(input({ projectStats: { ...NO_LISTS, ship: [], todoStats: { days: [], open_now: 0, claimed_now: 0 } } })))).not.toContain("todos");
    expect(rightIds(deriveDashboard(input({ projectStats: { ...NO_LISTS, ship: [], todoStats: stats() }, sections: { todos: false } })))).not.toContain("todos");
  });

  it("is on by default in Settings' section switches", () => {
    expect(SECTION_DEFAULTS.todos).toBe(true);
  });

  it("is a fixed host the card draws into", () => {
    expect(renderZone("todos", { stats: null }, { ui: {}, busy: false })).toContain('class="td-host"');
  });
});

describe("ProjectStatsSource", () => {
  beforeEach(() => { invoke.mockReset(); rejecting = false; });
  afterEach(() => vi.useRealTimers());

  it("reads the project's snapshot once, answers undefined until it lands, and tells the page when it did", async () => {
    invoke.mockResolvedValue({ todo_stats: stats() });
    const changed = vi.fn();
    const src = new ProjectStatsSource(changed);
    expect(src.side("C:/work/a")).toBeUndefined();
    expect(src.side("C:/work/a")).toBeUndefined();
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("dashboard_snapshot", { target: { kind: "project", id: "C:/work/a" } }, { background: true });
    expect(src.side("C:/work/a").todoStats.open_now).toBe(58);
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("reads again only once the last read is old, keeping the figures meanwhile", async () => {
    invoke.mockResolvedValue({ todo_stats: stats() });
    const src = new ProjectStatsSource(vi.fn());
    src.side("C:/work/a");
    await vi.waitFor(() => expect(src.side("C:/work/a")).toBeDefined());
    invoke.mockResolvedValue({ todo_stats: { ...stats(), open_now: 40 } });
    const late = Date.now() + STATS_TTL_MS + 1;
    expect(src.side("C:/work/a", late).todoStats.open_now).toBe(58);
    await vi.waitFor(() => expect(src.side("C:/work/a").todoStats.open_now).toBe(40));
  });

  it("keeps each project's figures apart when a read lands after the page moved on", async () => {
    let landA;
    invoke.mockImplementation((_m, args) => args.target.id === "C:/work/a"
      ? new Promise((r) => { landA = () => r({ todo_stats: stats(5) }); })
      : Promise.resolve({ todo_stats: { ...stats(), open_now: 9 } }));
    const src = new ProjectStatsSource(vi.fn());
    src.side("C:/work/a");
    src.side("C:/work/b");
    await vi.waitFor(() => expect(src.side("C:/work/b")?.todoStats.open_now).toBe(9));
    landA();
    await vi.waitFor(() => expect(src.side("C:/work/a")?.todoStats.open_now).toBe(58));
    expect(src.side("C:/work/b").todoStats.open_now).toBe(9);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("keeps no figures for a project whose read failed, so no card is drawn", async () => {
    rejecting = true;
    const changed = vi.fn();
    const src = new ProjectStatsSource(changed);
    expect(src.side("C:/work/a")).toBeUndefined();
    await new Promise((r) => setTimeout(r, 100));
    expect(src.side("C:/work/a")).toEqual({ ...NO_LISTS, todoStats: null, ship: [], cards: [] });
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe("the Todos card", () => {
  const host = () => document.body.appendChild(document.createElement("div"));

  it("shows the open count with its claimed share and the shared chart's three lines", () => {
    const el = host();
    new TodosCard().update(el, { stats: stats() }, "C:/work/a");
    expect(el.querySelector(".td-big").textContent).toBe("58");
    expect(el.querySelector(".td-sub").textContent).toContain("7 claimed");
    expect([...el.querySelectorAll("[data-line]")].map((n) => n.getAttribute("data-line")).sort()).toEqual(["created", "done", "open"]);
  });

  it("draws a same-size placeholder while the figures are out", () => {
    const el = host();
    new TodosCard().update(el, { stats: null }, "C:/work/a");
    expect(el.querySelector(".td-skel")).not.toBeNull();
    expect(el.querySelector("[data-line-chart]")).toBeNull();
  });

  it("a range word re-slices the chart without rebuilding the card", () => {
    const el = host();
    new TodosCard().update(el, { stats: stats(40) }, "C:/work/a");
    const body = el.querySelector(".td-body");
    expect(el.querySelector("[data-line-chart]").getAttribute("data-n")).toBe("30");
    el.querySelector('[data-pd-range="7d"]').click();
    expect(el.querySelector("[data-line-chart]").getAttribute("data-n")).toBe("7");
    expect(el.querySelector('[data-pd-range="7d"]').classList.contains("on")).toBe(true);
    expect(el.querySelector(".td-body")).toBe(body);
  });

  it("a re-read patches in place, so a hovered chart is not rebuilt", () => {
    const el = host();
    const card = new TodosCard();
    card.update(el, { stats: stats() }, "C:/work/a");
    const body = el.querySelector(".td-body");
    card.update(el, { stats: { ...stats(), open_now: 59 } }, "C:/work/a");
    expect(el.querySelector(".td-body")).toBe(body);
    expect(el.querySelector(".td-big").textContent).toBe("59");
  });
});
