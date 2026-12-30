// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/chat-dashboard/project-scope-source.ts
// asserts: src/views/sessions/chat-dashboard/ship-card.ts
// asserts: src/views/sessions/chat-dashboard/dashboard-zones.ts
// asserts: src/views/sessions/project-dashboard/dash-sections.ts
// asserts: src/views/settings/subviews/chat-defaults/chat-defaults.ts

// Joe, 2026-12-30 (mock "Project page additions"): the merged project page draws a compact Ship card in its right column under the
// Previews card, from the project's daemon snapshot: the branch and what it has not shipped, and a single repo's newest commit.

import { describe, it, expect, vi, beforeEach } from "vitest";

const invoke = vi.fn();
vi.mock("../src/shared/ipc", () => ({ invoke: (...a) => invoke(...a) }));

const { deriveDashboard, SECTION_DEFAULTS } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { ProjectStatsSource } = await import("../src/views/sessions/chat-dashboard/project-scope-source.ts");
const { renderZone } = await import("../src/views/sessions/chat-dashboard/dashboard-zones.ts");
const { shipStatus, lastCommit } = await import("../src/views/sessions/chat-dashboard/ship-card.ts");

const NO_LISTS = { servers: [], plan: [], scheduled: [], due: null };
const NOW = new Date(2026, 11, 30, 15, 0, 0).getTime();
const scope = { key: "project:x", cwd: "C:/work/a", projectId: "p-a", machineId: null, name: "a", chatIds: new Set(["sub-a"]) };
const commit = (sha, message, at) => ({ short_sha: sha, message, timestamp_ms: at, pushed: false });
const repo = (over = {}) => ({
  cwd: "C:/work/a", name: "a", branch: "master", ahead: 41, behind: 0, has_upstream: true, dirty_count: 0,
  recent_commits: [commit("aaa1111", "older", 1000), commit("bbb2222", "FEAT: the newest <b>one</b>", 5000), commit("ccc3333", "oldest", 10)], ...over,
});
const input = (over = {}) => ({
  messages: [], plans: [], now: NOW, sessionId: "jarvis-1", mainChat: true,
  jarvis: { asks: [], projects: [], faces: {}, look: "p1" }, projectScope: scope, ...over,
});
const rightIds = (d) => d.right.map((z) => z.id);
const html = (state) => { const el = document.createElement("div"); el.innerHTML = renderZone("ship", state, { ui: {}, busy: false }); return el; };

describe("the Ship zone", () => {
  it("sits in the right column under the Previews card on a project's page", () => {
    const d = deriveDashboard(input({ projectStats: { ...NO_LISTS, todoStats: null, ship: [repo()] }, previews: [{ id: "p", slug: "s", title: "t", source: "chat", session_id: "sub-a", version: 1, created_at: "2026-12-30T10:00:00Z", published: null, versions: [], shared: false }] }));
    const ids = rightIds(d);
    expect(ids.indexOf("ship")).toBeGreaterThan(ids.indexOf("previews"));
    expect(d.right.find((z) => z.id === "ship").state.repos).toHaveLength(1);
  });

  it("draws a placeholder (repos null) until the project's first read lands", () => {
    expect(deriveDashboard(input()).right.find((z) => z.id === "ship").state.repos).toBeNull();
  });

  it("is not drawn off a project's page, for a project with no git state, or when Joe switched it off", () => {
    expect(rightIds(deriveDashboard(input({ projectScope: undefined, projectStats: { ...NO_LISTS, todoStats: null, ship: [repo()] } })))).not.toContain("ship");
    expect(rightIds(deriveDashboard(input({ projectStats: { ...NO_LISTS, todoStats: null, ship: [] } })))).not.toContain("ship");
    expect(rightIds(deriveDashboard(input({ projectStats: { ...NO_LISTS, todoStats: null, ship: [repo()] }, sections: { ship: false } })))).not.toContain("ship");
  });

  it("is on by default in Settings' section switches", () => {
    expect(SECTION_DEFAULTS.ship).toBe(true);
  });
});

describe("ProjectStatsSource ship figures", () => {
  beforeEach(() => invoke.mockReset());

  it("carries the snapshot's ship rows beside the todo stats, and an empty list when it has none", async () => {
    invoke.mockResolvedValue({ ship: [repo()] });
    const changed = vi.fn();
    const src = new ProjectStatsSource(changed);
    src.side("C:/work/a");
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(src.side("C:/work/a").ship[0].ahead).toBe(41);
    invoke.mockResolvedValue({});
    src.side("C:/work/b");
    await vi.waitFor(() => expect(src.side("C:/work/b")).toBeDefined());
    expect(src.side("C:/work/b")).toEqual({ ...NO_LISTS, todoStats: null, ship: [], cards: [] });
  });
});

describe("the Ship card", () => {
  it("says the branch, what is unpushed in the warning colour, and the newest commit by its stamp", () => {
    const el = html({ repos: [repo()] });
    expect(el.querySelector(".cdash-h-t").textContent).toBe("Ship");
    expect(el.querySelector(".shp-b").textContent).toBe("master");
    const s = el.querySelector(".shp-s");
    expect(s.textContent).toBe("41 unpushed");
    expect(s.classList.contains("is-warn")).toBe(true);
    expect(el.querySelector(".shp-last").textContent).toBe("Last: FEAT: the newest <b>one</b>");
    expect(el.querySelector(".shp-last b")).toBeNull();
    expect(el.querySelector(".shp-last").getAttribute("title")).toContain("bbb2222");
  });

  it("reads clean in the muted colour when level with its upstream", () => {
    const el = html({ repos: [repo({ ahead: 0 })] });
    expect(el.querySelector(".shp-s").textContent).toBe("clean");
    expect(el.querySelector(".shp-s").classList.contains("is-warn")).toBe(false);
  });

  it("adds changed files, a missing upstream and how far behind", () => {
    expect(shipStatus(repo({ ahead: 2, dirty_count: 3, behind: 1 })).text).toBe("2 unpushed, 3 changed, 1 behind");
    expect(shipStatus(repo({ has_upstream: false })).text).toBe("no upstream");
  });

  it("lists a group's repos one row each with its name, and no last-commit line", () => {
    const el = html({ repos: [repo({ name: "one" }), repo({ name: "two", branch: "dev", ahead: 0 })] });
    expect([...el.querySelectorAll(".shp-row")].map((r) => r.getAttribute("data-repo"))).toEqual(["one", "two"]);
    expect(el.querySelector(".shp-b").textContent).toBe("one master");
    expect(el.querySelector(".shp-last")).toBeNull();
  });

  it("draws no last-commit line for a repo with no commits, and finds none", () => {
    expect(lastCommit(repo({ recent_commits: [] }))).toBeNull();
    expect(html({ repos: [repo({ recent_commits: [] })] }).querySelector(".shp-last")).toBeNull();
  });

  it("draws a placeholder while the figures are out", () => {
    const el = html({ repos: null });
    expect(el.querySelector(".shp-skel")).not.toBeNull();
    expect(el.querySelector(".shp-row")).toBeNull();
  });
});
