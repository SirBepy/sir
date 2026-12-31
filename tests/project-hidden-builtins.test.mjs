// asserts: src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/chat-dashboard/project-scope-source.ts
// asserts: src/shared/chat/dashboard/project-scope.ts

// pc-2113 (Joe, 2026-12-30: "I'd be able to tell the AI ... I don't want to see this kind of data"): the built-in cards Jarvis
// hid on a project's page (dashboard_card action `builtins`, stored as the snapshot's hidden_builtins) stay off that page, and a
// project nobody set up still shows every one of them.

import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn();
vi.mock("../src/shared/ipc", () => ({ invoke: (...a) => invoke(...a) }));

const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { ProjectStatsSource } = await import("../src/views/sessions/chat-dashboard/project-scope-source.ts");

const CWD = "C:/work/a";
const NOW = new Date(2026, 11, 30, 15, 0, 0).getTime();
const scope = { key: "project:x", cwd: CWD, projectId: "p-a", machineId: null, name: "a", chatIds: new Set(["sub-a"]) };
const day = (date, ids = []) => ({ date, count: ids.length, ids: ids.map((id) => ({ id, repo_cwd: CWD })) });
const FULL = {
  todoStats: { days: [{ date: "2026-11-01", created: 1, done: 0, open: 10 }], open_now: 10, claimed_now: 0 },
  ship: [{ cwd: CWD, name: "a", branch: "master", ahead: 1, behind: 0, has_upstream: true, dirty_count: 0, recent_commits: [] }],
  cards: [],
  servers: [{ name: "vite", port: 5173, repo_cwd: CWD }],
  plan: [{ id: "pc-9", text: "Do it", section: "Now", priority: false, repo_cwd: CWD }],
  scheduled: [],
  due: { days: [day("2026-12-30", ["pc-1"]), day("2026-12-31"), day("2027-01-01"), day("2027-01-02"), day("2027-01-03")], missed_ids: [] },
};
const input = (stats) => ({
  messages: [], plans: [], now: NOW, sessionId: "jarvis-1", mainChat: true,
  jarvis: { asks: [], projects: [], faces: {}, look: "p1" }, projectScope: scope, projectStats: stats,
});
const rightIds = (stats) => deriveDashboard(input(stats)).right.map((z) => z.id);

describe("a project's hidden built-in cards", () => {
  it("shows every built-in card for a project nobody hid anything on", () => {
    for (const stats of [FULL, { ...FULL, hiddenBuiltins: [] }]) {
      expect(rightIds(stats)).toEqual(expect.arrayContaining(["todos", "ship", "due", "running"]));
    }
  });

  it("drops exactly the card Jarvis hid, each under the daemon's own builtin id", () => {
    const ids = { todo_chart: "todos", ship: "ship", due: "due", running: "running" };
    for (const [builtin, zone] of Object.entries(ids)) {
      const got = rightIds({ ...FULL, hiddenBuiltins: [builtin] });
      expect(got, builtin).not.toContain(zone);
      for (const other of Object.values(ids).filter((z) => z !== zone)) expect(got, `${builtin} keeps ${other}`).toContain(other);
    }
  });

  it("drops Next up under next_up and leaves the Plan card", () => {
    const withNextUp = (hidden) => deriveDashboard(input({ ...FULL, hiddenBuiltins: hidden })).right.map((z) => z.id);
    expect(withNextUp([])).toContain("nextUp");
    expect(withNextUp(["next_up"])).not.toContain("nextUp");
    expect(withNextUp(["next_up"])).toContain("plan");
  });

  it("never touches the cards chats made, which are not built in", () => {
    const card = { config: { id: "c1", enabled: true, title: "t" }, result: null };
    expect(rightIds({ ...FULL, cards: [card], hiddenBuiltins: ["todo_chart", "ship", "due", "running", "next_up"] })).toContain("cards");
  });

  it("hides nothing before the first read lands, so the placeholders still show", () => {
    expect(rightIds(undefined)).toEqual(expect.arrayContaining(["todos", "ship"]));
  });
});

describe("ProjectStatsSource hidden built-ins", () => {
  beforeEach(() => invoke.mockReset());

  it("carries the snapshot's hidden_builtins, and none when the snapshot has none", async () => {
    invoke.mockResolvedValue({ hidden_builtins: ["ship", "running"] });
    const changed = vi.fn();
    const src = new ProjectStatsSource(changed);
    src.side(CWD);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(src.side(CWD).hiddenBuiltins).toEqual(["ship", "running"]);
    invoke.mockResolvedValue({});
    src.side("C:/work/b");
    await vi.waitFor(() => expect(src.side("C:/work/b")).toBeDefined());
    expect(src.side("C:/work/b").hiddenBuiltins ?? []).toEqual([]);
    src.dispose();
  });
});
