// The Jarvis screen's pure derives (src/shared/chat/dashboard/jarvis-model.ts): the phone's seven chat slots and the
// "+N" chip's colour, the desktop row's counts, git and todos chips, and which zones the Jarvis chat draws. Its asks
// are Feed cards (tests/jarvis-feed.test.mjs).
import { describe, it, expect } from "vitest";
import {
  ageWord, deriveJarvisProjects, factsOf, gitChipOf, moreChipOf, sameQueue, segOf, segWords, sortedChats, todoChipOf, todoLines,
} from "../src/shared/chat/dashboard/jarvis-model.ts";
import { groupFactsOf, groupOfRow } from "../src/shared/chat/dashboard/jarvis-group.ts";
import { deriveDashboard } from "../src/shared/chat/dashboard/dashboard-model.ts";

const chat = (id, state) => ({ id, name: id, isSub: true, state, note: state });
const project = (key, states, over = {}) => ({
  key, projectId: `p-${key}`, name: key, cwd: `C:/work/${key}`, machineId: null, openId: key,
  chats: states.map((s, i) => chat(`${key}-${i}`, s)), ...over,
});
const ask = (id, projectId, over = {}) => ({
  id, chatId: `${id}-chat`, projectId, kind: "question", title: `T ${id}`, text: "x", ageMs: 120_000, rank: 1, at: 0, sourceId: "",
  cwd: "C:/work/s", projectName: "s", machineId: null, openId: `${id}-chat`, ...over,
});
const side = (over = {}) => ({ asks: [], projects: [], ...over });

describe("slots and the +N chip (P1)", () => {
  it("shows up to seven chats with no chip", () => {
    const s = deriveJarvisProjects(side({ projects: [project("s", ["working", "working", "queued", "queued", "queued", "queued", "queued"])] }));
    expect(s.rows[0].shown).toHaveLength(7);
    expect(s.rows[0].more).toBeNull();
  });

  it("shows six and a +N for the rest when there are more than seven", () => {
    const s = deriveJarvisProjects(side({ projects: [project("s", Array(10).fill("working"))] }));
    expect(s.rows[0].shown).toHaveLength(6);
    expect(s.rows[0].more.n).toBe(4);
  });

  it("colours the chip yellow while a hidden chat works, else grey while one waits, else green", () => {
    const hidden = (rest) => moreChipOf(sortedChats([...Array(6).fill(chat("a", "asking")), ...rest.map((st, i) => chat(`h${i}`, st))])).state;
    expect(hidden(["queued", "working", "finished"])).toBe("working");
    expect(hidden(["queued", "finished"])).toBe("queued");
    expect(hidden(["finished", "finished"])).toBe("finished");
  });

  it("orders chats asking, working, queued, finished", () => {
    const sorted = sortedChats([chat("f", "finished"), chat("q", "queued"), chat("w", "working"), chat("a", "asking")]);
    expect(sorted.map((c) => c.state)).toEqual(["asking", "working", "queued", "finished"]);
  });
});

describe("the desktop row's chips (round 8)", () => {
  const git = (over = {}) => ({ branch: "master", ahead: 0, behind: 0, upstream: true, ...over });

  it("counts asking chats as running, and marks the running segment red while any asks", () => {
    expect(segOf(project("s", ["asking", "working", "working", "queued", "finished"], { doneRecent: 3 }))).toEqual({ run: 3, queue: 1, done: 3, asks: 1 });
    expect(segOf(project("s", ["working"]))).toEqual({ run: 1, queue: 0, done: 0, asks: 0 });
  });

  it("says the counts in words, with the asks last", () => {
    expect(segWords({ run: 1, queue: 0, done: 2, asks: 0 })).toBe("1 chat running, 0 chats queued, 2 chats done in 48h");
    expect(segWords({ run: 2, queue: 1, done: 0, asks: 1 })).toBe("2 chats running, 1 chat queued, 0 chats done in 48h, 1 asking you");
  });

  it("draws commits to push and pull, a struck cloud with no upstream, and no chip when level", () => {
    expect(gitChipOf(git({ ahead: 11 }))).toEqual({ kind: "diff", branch: "master", ahead: 11, behind: 0, title: "master: 11 commits to push" });
    expect(gitChipOf(git({ ahead: 1, behind: 2 })).title).toBe("master: 1 commit to push, 2 to pull");
    expect(gitChipOf(git({ behind: 4 })).title).toBe("master: 4 to pull");
    expect(gitChipOf(git({ upstream: false, ahead: 3 }))).toEqual({ kind: "none", branch: "master", title: "master has no upstream branch" });
    expect(gitChipOf(git())).toBeNull();
    expect(gitChipOf(null)).toBeNull();
  });

  it("draws the todos chip only with open todos", () => {
    expect(todoChipOf({ open: 43, claimed: 4 })).toEqual({ open: 43, claimed: 4, title: "43 open todos" });
    expect(todoChipOf({ open: 1, claimed: 0 }).title).toBe("1 open todo");
    expect(todoChipOf({ open: 0, claimed: 0 })).toBeNull();
  });

  it("reads a project's own branch from its snapshot, and its todo counts", () => {
    const snap = {
      ship: [{ cwd: "C:\\work\\other", branch: "main", ahead: 9, behind: 0, has_upstream: true }, { cwd: "C:/work/s/", branch: "dev", ahead: 2, behind: 1, has_upstream: true }],
      todo_stats: { open_now: 7, claimed_now: 2 },
    };
    expect(factsOf(snap, "c:/Work/s")).toEqual({ git: { branch: "dev", ahead: 2, behind: 1, upstream: true }, todos: { open: 7, claimed: 2 } });
    expect(factsOf({ ship: [], todo_stats: null }, "C:/work/s")).toEqual({ git: null, todos: { open: 0, claimed: 0 } });
  });

  it("shimmers a row's chips until its figures land, and draws none for a failed read", () => {
    const p = project("s", ["working"]);
    expect(deriveJarvisProjects(side({ projects: [p] })).rows[0]).toMatchObject({ git: "loading", todos: "loading" });
    expect(deriveJarvisProjects(side({ projects: [p], facts: { [p.cwd]: null } })).rows[0]).toMatchObject({ git: null, todos: null });
    const landed = deriveJarvisProjects(side({ projects: [p], facts: { [p.cwd]: { git: git({ ahead: 3 }), todos: { open: 5, claimed: 1 } } } })).rows[0];
    expect(landed.git).toMatchObject({ kind: "diff", ahead: 3 });
    expect(landed.todos).toMatchObject({ open: 5, claimed: 1 });
  });

  it("never gives another machine's project the figures of this PC's folder at the same path", () => {
    const here = project("s", ["working"]);
    const there = project("t", ["working"], { cwd: here.cwd, machineId: "mac" });
    const facts = { [here.cwd]: { git: git({ ahead: 3 }), todos: { open: 5, claimed: 1 } } };
    const [a, b] = deriveJarvisProjects(side({ projects: [here, there], facts })).rows;
    expect(a.git).toMatchObject({ ahead: 3 });
    expect(b).toMatchObject({ git: null, todos: null });
  });

  it("lists the todos a chat works on first, then the newest, five at most", () => {
    const t = (id, mtime_ms, claimed = false) => ({ id, mtime_ms, claimed });
    const lines = todoLines([t("a", 1), t("b", 9), t("c", 5, true), t("d", 3), t("e", 7, true), t("f", 8), t("g", 2)]);
    expect(lines.map((x) => x.id)).toEqual(["e", "c", "b", "f", "d"]);
  });

  it("keeps the phone's flag, and says so instead of drawing nothing when no project has a chat", () => {
    expect(deriveJarvisProjects(side({ phone: true, projects: [project("s", ["working"])] })).phone).toBe(true);
    expect(deriveJarvisProjects(side({ projects: [project("a", [])] }))).toEqual({ phone: false, rows: [] });
  });
});

describe("which zones the Jarvis chat draws", () => {
  it("draws the Projects card and never the Needs you card or the tiles, whatever view was stored", () => {
    for (const view of [undefined, "a", "b"]) {
      const input = { messages: [], plans: [], jarvis: side({ view, asks: [ask("1", "p-s")], projects: [project("s", ["working"])] }) };
      const ids = [...deriveDashboard(input).left, ...deriveDashboard(input).right].map((z) => z.id);
      expect(ids).toContain("jarvisProjects");
      expect(ids).not.toContain("jarvisNeeds");
      expect(ids).not.toContain("jarvisTiles");
    }
  });

  it("a chat that is not Jarvis draws no Jarvis card", () => {
    const ids = [...deriveDashboard({ messages: [], plans: [] }).left, ...deriveDashboard({ messages: [], plans: [] }).right].map((z) => z.id);
    expect(ids.filter((id) => id.startsWith("jarvis"))).toEqual([]);
  });
});

describe("sameQueue", () => {
  const item = (over = {}) => ({ id: "1", kind: "question", title: "t", text: "x", rank: 1, age_ms: 1000, ...over });
  it("ignores the age the daemon recomputes on every read, and sees any other change", () => {
    expect(sameQueue([item()], [item({ age_ms: 4000 })])).toBe(true);
    expect(sameQueue([item()], [item({ title: "u" })])).toBe(false);
    expect(sameQueue([item()], [])).toBe(false);
    expect(sameQueue([], null)).toBe(false);
  });

  // pc-2111: the daemon now dates an undated prompt once (its first read), so two reads of an unchanged
  // queue carry equal at_ms and the screen is not redrawn. A real change of the time still redraws.
  it("is true for two reads of an unchanged queue that carry an at_ms, and false when the time moves", () => {
    const read = () => [item({ at_ms: 1_700_000_000_000 }), item({ id: "2", at_ms: 1_700_000_000_500 })];
    expect(sameQueue(read(), read())).toBe(true);
    expect(sameQueue([item({ at_ms: 1_700_000_000_000 })], [item({ at_ms: 1_700_000_015_000 })])).toBe(false);
  });
});

// A project group's home row stands for the whole group (jarvis-group.ts): Joe 2026-12-28, "i asked for the zirtue
// project to be spun up and it seems to only be showing me todos from zng-app".
describe("a project group's home row", () => {
  const cfg = (id, name, path) => ({ id, name, path });
  const projects = [cfg("app", "zng-app", "c:\\Work\\zng-app"), cfg("api", "zng-api", "C:\\Work\\zng-api"), cfg("solo", "solo", "C:\\Work\\solo")];
  const groups = [{ id: "g1", name: "ZNG", repos: ["app", "api"], home_repo_id: "app", defaults: {}, created_at: "" }];
  const row = { projectId: "app", cwd: "C:/Work/zng-app" };
  const f = (open, claimed = 0) => ({ git: null, todos: { open, claimed } });

  it("is found by the home repo's project id, with the home repo first and under the row's own cwd", () => {
    const g = groupOfRow(row, groups, projects);
    expect(g.name).toBe("ZNG");
    expect(g.repos.map((r) => [r.name, r.cwd])).toEqual([["zng-app", "C:/Work/zng-app"], ["zng-api", "C:\\Work\\zng-api"]]);
  });

  it("is not made for a member that is not the home, a plain project, or a one-repo group", () => {
    expect(groupOfRow({ projectId: "api", cwd: "C:/Work/zng-api" }, groups, projects)).toBeNull();
    expect(groupOfRow({ projectId: "solo", cwd: "C:/Work/solo" }, groups, projects)).toBeNull();
    expect(groupOfRow(row, [{ ...groups[0], repos: ["app"] }], projects)).toBeNull();
  });

  it("sums the todos of every member repo, and waits until every member's figure has landed", () => {
    const g = groupOfRow(row, groups, projects);
    const facts = { "C:/Work/zng-app": f(25, 1), "C:\\Work\\zng-api": f(2, 1) };
    expect(groupFactsOf(g, facts).todos).toEqual({ open: 27, claimed: 2 });
    expect(groupFactsOf(g, { "C:/Work/zng-app": f(25) })).toBeUndefined();
    expect(groupFactsOf(g, { "C:/Work/zng-app": f(25), "C:\\Work\\zng-api": null }).todos.open).toBe(25);
  });

  it("draws the summed count on the row's todos chip", () => {
    const g = groupOfRow(row, groups, projects);
    const p = project("app", ["working"], { projectId: "app", cwd: "C:/Work/zng-app", group: g });
    const facts = { "C:/Work/zng-app": f(25), "C:\\Work\\zng-api": f(2) };
    expect(deriveJarvisProjects(side({ projects: [p], facts })).rows[0].todos).toMatchObject({ open: 27 });
    expect(deriveJarvisProjects(side({ projects: [p], facts: { "C:/Work/zng-app": f(25) } })).rows[0].todos).toBe("loading");
  });
});

describe("ageWord", () => {
  it("names minutes, hours and days", () => {
    expect([30_000, 120_000, 3_600_000 * 3, 3_600_000 * 50].map(ageWord)).toEqual(["now", "2m", "3h", "2d"]);
  });
});
