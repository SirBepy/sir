// The Jarvis screen's pure derives (src/shared/chat/dashboard/jarvis-model.ts): the seven chat slots of P1, the "+N"
// chip's colour, the P2 status circle, the P3 bars, the totals, view B's tiles and which view draws which zone.
import { describe, it, expect } from "vitest";
import {
  ageWord, deriveJarvisNeeds, deriveJarvisProjects, deriveJarvisTiles, moreChipOf, sameQueue, sortedChats, worstOf,
} from "../src/shared/chat/dashboard/jarvis-model.ts";
import { deriveDashboard } from "../src/shared/chat/dashboard/dashboard-model.ts";

const chat = (id, state) => ({ id, name: id, isSub: true, state, note: state });
const project = (key, states, over = {}) => ({
  key, projectId: `p-${key}`, name: key, cwd: `C:/work/${key}`, machineId: null, openId: key,
  chats: states.map((s, i) => chat(`${key}-${i}`, s)), ...over,
});
const ask = (id, projectId, over = {}) => ({
  id, chatId: `${id}-chat`, projectId, kind: "question", title: `T ${id}`, text: "x", ageMs: 120_000, rank: 1,
  cwd: "C:/work/s", projectName: "s", machineId: null, ...over,
});
const side = (over = {}) => ({ asks: [], projects: [], view: "a", look: "p1", ...over });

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

describe("status, bars and totals (P2, P3)", () => {
  it("takes the worst state for a project's circle: red over yellow over grey over green", () => {
    expect(worstOf({ asking: 0, working: 0, queued: 0, finished: 2 })).toBe("finished");
    expect(worstOf({ asking: 0, working: 0, queued: 1, finished: 2 })).toBe("queued");
    expect(worstOf({ asking: 0, working: 1, queued: 1, finished: 2 })).toBe("working");
    expect(worstOf({ asking: 1, working: 1, queued: 1, finished: 2 })).toBe("asking");
    expect(worstOf({ asking: 0, working: 0, queued: 0, finished: 0 })).toBeNull();
  });

  it("splits a project's work bar by its own running and queued chats", () => {
    const s = deriveJarvisProjects(side({ look: "p3", projects: [project("s", ["working", "queued", "queued", "queued", "asking"])] }));
    expect(s.rows[0].bar).toEqual({ working: 0.25, queued: 0.75 });
  });

  it("sums every project for the line at rest", () => {
    const s = deriveJarvisProjects(side({ look: "p2", projects: [project("a", ["working", "queued"]), project("b", ["working", "finished", "asking"])] }));
    expect(s.totals).toEqual({ asking: 1, working: 2, queued: 1, finished: 1 });
  });

  it("leaves out a project with no chats and draws nothing at all when none has", () => {
    expect(deriveJarvisProjects(side({ projects: [project("a", [])] }))).toBeNull();
  });
});

describe("which view draws which zone", () => {
  it("view A draws Needs you and the Projects card, never the tiles", () => {
    const input = { messages: [], plans: [], jarvis: side({ asks: [ask("1", "p-s")], projects: [project("s", ["working"])] }) };
    const d = deriveDashboard(input);
    const ids = [...d.left, ...d.right].map((z) => z.id);
    expect(ids).toContain("jarvisNeeds");
    expect(ids).toContain("jarvisProjects");
    expect(ids).not.toContain("jarvisTiles");
  });

  it("view B draws the tiles and neither of the others", () => {
    const input = { messages: [], plans: [], jarvis: side({ view: "b", asks: [ask("1", "p-s")], projects: [project("s", ["working"])] }) };
    const ids = [...deriveDashboard(input).left, ...deriveDashboard(input).right].map((z) => z.id);
    expect(ids).toContain("jarvisTiles");
    expect(ids).not.toContain("jarvisNeeds");
    expect(ids).not.toContain("jarvisProjects");
  });

  it("a chat that is not Jarvis draws none of the three", () => {
    const ids = [...deriveDashboard({ messages: [], plans: [] }).left, ...deriveDashboard({ messages: [], plans: [] }).right].map((z) => z.id);
    expect(ids.filter((id) => id.startsWith("jarvis"))).toEqual([]);
  });
});

describe("Needs you", () => {
  it("lists the asks in the queue's order", () => {
    const n = deriveJarvisNeeds(side({ asks: [ask("1", "a", { rank: 1 }), ask("2", "b", { rank: 2 })] }));
    expect(n.asks.map((a) => a.id)).toEqual(["1", "2"]);
    expect(n.unavailable).toBe(false);
  });

  it("says the queue is unreadable (phone) instead of drawing an empty list", () => {
    expect(deriveJarvisNeeds(side({ asks: null }))).toEqual({ asks: [], unavailable: true });
  });

  it("draws nothing when nothing asks", () => {
    expect(deriveJarvisNeeds(side({ asks: [] }))).toBeNull();
  });

  // Joe, 2026-12-25: the card sat blank while it loaded. No asks before the queue's first answer is not "nothing needs you".
  it("stands as loading until the queue's first read answers, and leaves only once that read finds nothing", () => {
    expect(deriveJarvisNeeds(side({ asks: [], loading: true }))).toEqual({ asks: [], unavailable: false, loading: true });
    expect(deriveJarvisNeeds(side({ asks: [], loading: false }))).toBeNull();
    expect(deriveJarvisNeeds(side({ asks: [ask("1", "a")], loading: true })).loading).toBeFalsy();
  });
});

describe("project tiles (view B)", () => {
  it("groups each project's asks under its tile, the project with the first ask first", () => {
    const t = deriveJarvisTiles(side({
      view: "b",
      asks: [ask("1", "p-b", { rank: 1 }), ask("2", "p-a", { rank: 2 }), ask("3", "p-b", { rank: 3 })],
      projects: [project("a", ["working"]), project("b", ["working", "working"])],
    }));
    expect(t.tiles.map((x) => x.project.key)).toEqual(["b", "a"]);
    expect(t.tiles[0].asks).toHaveLength(2);
    expect(t.tiles[0].running).toHaveLength(2);
  });

  it("gives an ask whose project has no open chat a tile of its own", () => {
    const t = deriveJarvisTiles(side({ view: "b", asks: [ask("1", "p-z", { projectName: "z" })], projects: [] }));
    expect(t.tiles[0].project.name).toBe("z");
  });

  it("shows an ask on one tile only when two projects share a project id", () => {
    const t = deriveJarvisTiles(side({
      view: "b",
      asks: [ask("1", "p-x")],
      projects: [project("a", ["working"], { projectId: "p-x" }), project("b", ["working"], { projectId: "p-x" })],
    }));
    expect(t.tiles.flatMap((x) => x.asks)).toHaveLength(1);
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
});

describe("ageWord", () => {
  it("names minutes, hours and days", () => {
    expect([30_000, 120_000, 3_600_000 * 3, 3_600_000 * 50].map(ageWord)).toEqual(["now", "2m", "3h", "2d"]);
  });
});
