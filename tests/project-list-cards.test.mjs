// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/chat-dashboard/project-scope-source.ts
// asserts: src/views/sessions/chat-dashboard/project-list-cards.ts
// asserts: src/views/sessions/chat-dashboard/dashboard-zones.ts
// asserts: src/views/sessions/chat-dashboard/project-scope-head.ts
// asserts: src/views/sessions/project-dashboard/dash-sections.ts
// asserts: src/views/sessions/project-dashboard/paging.ts
// asserts: src/views/settings/subviews/chat-defaults/chat-defaults.ts

// Joe, 2026-12-30 (Project page additions, pc-2099): the merged project page gets the old stats page's Due, Next up and Running
// cards in its right column, drawn from the project's daemon snapshot with the old page's own rows, and the menu's "Project stats"
// row (the way to the old page) is gone.

import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";

const invoke = vi.fn();
vi.mock("../src/shared/ipc", () => ({ invoke: (...a) => invoke(...a) }));
const openExternal = vi.fn(() => Promise.resolve());
vi.mock("../src/shared/api", () => ({ api: { openExternal: (...a) => openExternal(...a) } }));
vi.mock("../src/shared/toast", () => ({ showToast: vi.fn() }));
// The launcher drags in the whole sessions view; the card only hands it the message.
const startCardChat = vi.fn();
vi.mock("../src/views/sessions/project-dashboard/dash-actions", () => ({ startCardChat: (...a) => startCardChat(...a) }));
const openFileWindow = vi.fn();
vi.mock("../src/shared/open-file", () => ({ openFileWindow: (...a) => openFileWindow(...a) }));

const { deriveDashboard, SECTION_DEFAULTS } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { ProjectStatsSource } = await import("../src/views/sessions/chat-dashboard/project-scope-source.ts");
const { ProjectListCards } = await import("../src/views/sessions/chat-dashboard/project-list-cards.ts");
const { renderZone } = await import("../src/views/sessions/chat-dashboard/dashboard-zones.ts");
const { scopeMenuItems } = await import("../src/views/sessions/chat-dashboard/project-scope-head.ts");
const { BACKLOG_OPEN_EVENT } = await import("../src/views/sessions/backlog-panel/backlog-open-event.ts");
const { dueSelection, setDueHighlight, isDueHit } = await import("../src/views/sessions/backlog-panel/due-highlight.ts");

const NOW = new Date(2026, 11, 30, 15, 0, 0).getTime();
const CWD = "C:/work/a";
const scope = { key: "project:x", cwd: CWD, projectId: "p-a", machineId: null, name: "a", chatIds: new Set(["sub-a"]) };
const day = (date, ids = []) => ({ date, count: ids.length, ids: ids.map((id) => ({ id, repo_cwd: CWD })) });
const due = (over = {}) => ({
  days: [day("2026-12-30", ["pc-1", "pc-2"]), day("2026-12-31"), day("2027-01-01", ["pc-3"]), day("2027-01-02"), day("2027-01-03")],
  missed_ids: [{ id: "pc-0", repo_cwd: CWD }], ...over,
});
const quietDue = () => due({ days: ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03"].map((d) => day(d)), missed_ids: [] });
const planItem = (id, text, priority = false) => ({ id, text, section: "Now", priority, repo_cwd: CWD });
const server = (name, port) => ({ name, port, repo_cwd: CWD });
const stats = (over = {}) => ({ todoStats: null, ship: [], cards: [], servers: [], plan: [], scheduled: [], due: null, ...over });
const input = (over = {}) => ({
  messages: [], plans: [], now: NOW, sessionId: "jarvis-1", mainChat: true,
  jarvis: { asks: [], projects: [], faces: {}, look: "p1" }, projectScope: scope, ...over,
});
const rightIds = (d) => d.right.map((z) => z.id);
const zoneOf = (d, id) => d.right.find((z) => z.id === id);

describe("the Due, Next up and Running zones", () => {
  it("sit in the right column: Due and Next up under the Plan card, Running between Ship and the chat-made cards", () => {
    const repo = { cwd: CWD, name: "a", branch: "master", ahead: 1, behind: 0, has_upstream: true, dirty_count: 0, recent_commits: [] };
    const d = deriveDashboard(input({ projectStats: stats({ due: due(), plan: [planItem("pc-9", "Do it")], servers: [server("vite", 5173)], ship: [repo] }) }));
    const ids = rightIds(d);
    expect(ids.indexOf("due")).toBeGreaterThan(ids.indexOf("plan"));
    expect(ids.indexOf("nextUp")).toBeGreaterThan(ids.indexOf("due"));
    expect(ids.indexOf("running")).toBeGreaterThan(ids.indexOf("ship"));
    expect(zoneOf(d, "running").state.servers).toHaveLength(1);
    expect(zoneOf(d, "nextUp").state.plan).toHaveLength(1);
    expect(zoneOf(d, "due").state.due.missed_ids).toHaveLength(1);
  });

  it("draw nothing until the project's first read lands, and nothing for a project with none of that", () => {
    const none = rightIds(deriveDashboard(input()));
    expect(none).not.toContain("due");
    expect(none).not.toContain("nextUp");
    expect(none).not.toContain("running");
    const empty = rightIds(deriveDashboard(input({ projectStats: stats({ due: quietDue() }) })));
    expect(empty).not.toContain("due");
    expect(empty).not.toContain("nextUp");
    expect(empty).not.toContain("running");
  });

  it("Next up draws for scheduled prompts alone, and Due for a missed todo alone", () => {
    const sched = [{ id: "s1", label: "Ping", fire_at_ms: NOW + 3600_000, repo_cwd: CWD }];
    const d = deriveDashboard(input({ projectStats: stats({ scheduled: sched, due: due({ days: quietDue().days }) }) }));
    expect(rightIds(d)).toContain("nextUp");
    expect(rightIds(d)).toContain("due");
  });

  it("are not drawn off a project's page or when Joe switched them off", () => {
    const full = stats({ due: due(), plan: [planItem("pc-9", "Do it")], servers: [server("vite", 5173)] });
    const off = rightIds(deriveDashboard(input({ projectScope: undefined, projectStats: full })));
    for (const id of ["due", "nextUp", "running"]) expect(off).not.toContain(id);
    for (const id of ["due", "nextUp", "running"]) {
      expect(rightIds(deriveDashboard(input({ projectStats: full, sections: { [id]: false } })))).not.toContain(id);
    }
  });

  it("are on by default in Settings' section switches", () => {
    for (const id of ["due", "nextUp", "running"]) expect(SECTION_DEFAULTS[id]).toBe(true);
  });

  it("render as a host the list cards fill, one per zone", () => {
    for (const id of ["due", "nextUp", "running"]) {
      const el = document.createElement("div");
      el.innerHTML = renderZone(id, {}, { ui: {}, busy: false });
      expect(el.querySelectorAll(".cdash-card.cdash-plc .plc-host")).toHaveLength(1);
    }
  });
});

describe("ProjectStatsSource list figures", () => {
  beforeEach(() => invoke.mockReset());

  it("carries the snapshot's servers, plan, scheduled items and due summary, and empty ones when it has none", async () => {
    invoke.mockResolvedValue({ servers: [server("vite", 5173)], plan: [planItem("pc-9", "Do it")], scheduled: [], due: due() });
    const changed = vi.fn();
    const src = new ProjectStatsSource(changed);
    src.side(CWD);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    const side = src.side(CWD);
    expect(side.servers[0].port).toBe(5173);
    expect(side.plan[0].id).toBe("pc-9");
    expect(side.due.missed_ids).toHaveLength(1);
    invoke.mockResolvedValue({});
    src.side("C:/work/b");
    await vi.waitFor(() => expect(src.side("C:/work/b")).toBeDefined());
    expect(src.side("C:/work/b")).toEqual(stats());
  });

  it("repaints when only a server comes or goes", async () => {
    invoke.mockResolvedValue({ servers: [server("vite", 5173)] });
    const changed = vi.fn();
    const src = new ProjectStatsSource(changed);
    src.side(CWD, 0);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    invoke.mockResolvedValue({ servers: [] });
    src.side(CWD, Date.now() + 200_000);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(2));
    expect(src.side(CWD, Date.now()).servers).toEqual([]);
    invoke.mockResolvedValue({ servers: [server("vite", 1)] });
    src.side(CWD, Date.now() + 200_000);
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(3));
    expect(src.side(CWD, Date.now()).servers[0].port).toBe(1);
  });
});

describe("ProjectListCards", () => {
  let hosts;
  let cards;
  const mount = () => Object.fromEntries(["due", "nextUp", "running"].map((k) => {
    const h = document.createElement("div");
    document.body.appendChild(h);
    return [k, h];
  }));
  beforeEach(() => {
    invoke.mockReset();
    startCardChat.mockReset();
    openExternal.mockClear();
    openFileWindow.mockClear();
    setDueHighlight(null, []);
    hosts = mount();
    cards = new ProjectListCards();
  });
  afterEach(() => {
    for (const k of ["due", "nextUp", "running"]) cards.detach(k);
    for (const h of Object.values(hosts)) h.remove();
    setDueHighlight(null, []);
  });

  it("Due: five day cells with their counts, the missed pill, and the total beside the title", () => {
    cards.update("due", hosts.due, { due: due() }, CWD, "a");
    expect(hosts.due.querySelector(".cdash-h-t").textContent).toBe("Due");
    const cells = [...hosts.due.querySelectorAll("[data-pd-due-day]")];
    expect(cells.map((c) => c.querySelector(".pd-due-n").textContent)).toEqual(["2", "0", "1", "0", "0"]);
    expect(cells[0].querySelector(".pd-due-l").textContent).toBe("Today");
    expect(hosts.due.querySelector("[data-pd-due-missed]").textContent).toContain("1 missed");
    expect(hosts.due.querySelector(".plc-n").textContent).toBe("4");
    expect(hosts.due.querySelector("[data-pd-due-all]").textContent).toBe("Do all due (3)");
  });

  it("Due: a day cell highlights that day's todos and opens the Backlog panel, the same cell again clears", () => {
    const opened = vi.fn();
    window.addEventListener(BACKLOG_OPEN_EVENT, opened);
    cards.update("due", hosts.due, { due: due() }, CWD, "a");
    hosts.due.querySelector('[data-pd-due-day="2026-12-30"]').click();
    expect(dueSelection()).toBe("2026-12-30");
    expect(isDueHit("pc-1", CWD)).toBe(true);
    expect(isDueHit("pc-3", CWD)).toBe(false);
    expect(opened).toHaveBeenCalledTimes(1);
    // The highlight listener repaints the cell as selected.
    expect(hosts.due.querySelector('[data-pd-due-day="2026-12-30"]').classList.contains("on")).toBe(true);
    hosts.due.querySelector('[data-pd-due-day="2026-12-30"]').click();
    expect(dueSelection()).toBeNull();
    expect(opened).toHaveBeenCalledTimes(1);
    hosts.due.querySelector("[data-pd-due-missed]").click();
    expect(dueSelection()).toBe("missed");
    expect(isDueHit("pc-0", CWD)).toBe(true);
    window.removeEventListener(BACKLOG_OPEN_EVENT, opened);
  });

  it("Due: the highlight follows a re-read, drops when its day left the window, and goes with the card", () => {
    cards.update("due", hosts.due, { due: due() }, CWD, "a");
    hosts.due.querySelector('[data-pd-due-day="2027-01-01"]').click();
    expect(isDueHit("pc-3", CWD)).toBe(true);
    cards.update("due", hosts.due, { due: due({ days: [day("2026-12-31", ["pc-3", "pc-8"]), ...due().days.slice(1, 4), day("2027-01-04")] }) }, CWD, "a");
    expect(dueSelection()).toBe("2027-01-01");
    expect(isDueHit("pc-3", CWD)).toBe(true);
    cards.update("due", hosts.due, { due: due({ days: due().days.map((d, i) => ({ ...d, date: `2027-02-0${i + 1}` })) }) }, CWD, "a");
    expect(dueSelection()).toBeNull();
    hosts.due.querySelector('[data-pd-due-day="2027-02-01"]').click();
    expect(dueSelection()).toBe("2027-02-01");
    cards.detach("due");
    expect(dueSelection()).toBeNull();
  });

  it("Due: leaving the card never clears a highlight another view set", () => {
    setDueHighlight("2026-12-30", [{ id: "x", repo_cwd: CWD }]);
    cards.update("due", hosts.due, { due: due() }, CWD, "a");
    cards.detach("due");
    expect(dueSelection()).toBe("2026-12-30");
  });

  it("Due: Do all due starts one plain chat in the project's folder with today's and the missed ids", () => {
    cards.update("due", hosts.due, { due: due() }, CWD, "a");
    hosts.due.querySelector("[data-pd-due-all]").click();
    expect(startCardChat).toHaveBeenCalledTimes(1);
    const [, repo, message] = startCardChat.mock.calls[0];
    expect(repo).toEqual({ cwd: CWD, name: "a" });
    expect(message).toBe("/auto-do-todos pc-0,pc-1,pc-2");
  });

  it("Due: no button when nothing owed now, and the day counts only when the missed are gone", () => {
    cards.update("due", hosts.due, { due: due({ missed_ids: [], days: [day("2026-12-30"), day("2026-12-31", ["pc-5"]), day("2027-01-01"), day("2027-01-02"), day("2027-01-03")] }) }, CWD, "a");
    expect(hosts.due.querySelector("[data-pd-due-all]")).toBeNull();
    expect(hosts.due.querySelector("[data-pd-due-missed]")).toBeNull();
    expect(hosts.due.querySelector(".plc-n").textContent).toBe("1");
  });

  it("Next up: plan rows cut to their headline with the id, scheduled rows after them, and a PLAN.md link opening the project's file", () => {
    // The row's "today" label reads the real clock, so the clock is pinned to NOW or the test only passes on NOW's date.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    onTestFinished(() => vi.useRealTimers());
    const sched = [{ id: "s1", label: "Ping the build", fire_at_ms: NOW + 3600_000, repo_cwd: CWD }];
    cards.update("nextUp", hosts.nextUp, { plan: [planItem("pc-9", "Ship the thing. Long prose follows here and on.", true), planItem(null, "No id")], scheduled: sched }, CWD, "a");
    const rows = [...hosts.nextUp.querySelectorAll(".pd-row")];
    expect(rows.map((r) => r.querySelector(".pd-t").textContent)).toEqual(["#pc-9 Ship the thing", "No id", "Ping the build"]);
    expect(rows[0].title).toContain("Long prose");
    expect(rows[2].querySelector(".pd-m").textContent).toMatch(/^today /);
    hosts.nextUp.querySelector(".pd-link").click();
    expect(openFileWindow).toHaveBeenCalledWith(`${CWD}/.claude/todos/PLAN.md`);
  });

  it("Next up: pages the plan three at a time and keeps the page through a re-read", () => {
    const plan = Array.from({ length: 5 }, (_, i) => planItem(`pc-${i}`, `Item ${i}`));
    cards.update("nextUp", hosts.nextUp, { plan, scheduled: [] }, CWD, "a");
    expect(hosts.nextUp.querySelectorAll(".pd-row")).toHaveLength(3);
    expect(hosts.nextUp.querySelector(".pd-pg-n").textContent).toBe("1/2");
    hosts.nextUp.querySelectorAll(".pd-pg")[1].click();
    expect(hosts.nextUp.querySelectorAll(".pd-row")).toHaveLength(2);
    cards.update("nextUp", hosts.nextUp, { plan, scheduled: [] }, CWD, "a");
    expect(hosts.nextUp.querySelector(".pd-pg-n").textContent).toBe("2/2");
    // Another project starts on its first page.
    cards.update("nextUp", hosts.nextUp, { plan, scheduled: [] }, "C:/work/b", "b");
    expect(hosts.nextUp.querySelector(".pd-pg-n").textContent).toBe("1/2");
  });

  it("Running: one row per server with its port, the count beside the title, and a click opening its page", () => {
    cards.update("running", hosts.running, { servers: [server("vite", 5173), server("api", 3000)] }, CWD, "a");
    const rows = [...hosts.running.querySelectorAll(".pd-row")];
    expect(rows.map((r) => r.querySelector(".pd-t").textContent.replace(/\s+/g, " ").trim())).toEqual(["vite :5173", "api :3000"]);
    expect(hosts.running.querySelector(".plc-n").textContent).toBe("2");
    rows[1].click();
    expect(openExternal).toHaveBeenCalledWith("http://localhost:3000");
  });

  it("Running: pages past four servers, the count staying the whole", () => {
    const servers = Array.from({ length: 6 }, (_, i) => server(`s${i}`, 4000 + i));
    cards.update("running", hosts.running, { servers }, CWD, "a");
    expect(hosts.running.querySelectorAll(".pd-row")).toHaveLength(4);
    expect(hosts.running.querySelector(".plc-n").textContent).toBe("6");
  });

  it("a detached card draws nothing and a second update patches the same nodes in place", () => {
    cards.update("running", hosts.running, { servers: [server("vite", 5173)] }, CWD, "a");
    const first = hosts.running.querySelector(".cdash-h");
    cards.update("running", hosts.running, { servers: [server("vite", 5173), server("api", 3000)] }, CWD, "a");
    expect(hosts.running.querySelector(".cdash-h")).toBe(first);
    expect(hosts.running.querySelectorAll(".pd-row")).toHaveLength(2);
    cards.detach("running");
    expect(hosts.running.textContent.trim()).toBe("");
  });
});

describe("the project page's menu", () => {
  it("no longer offers the old Project stats page", () => {
    const labels = scopeMenuItems(scope).map((i) => i.label);
    expect(labels).not.toContain("Project stats");
    expect(labels).toContain("Project settings...");
    expect(labels).toContain("Show in Explorer");
  });
});
