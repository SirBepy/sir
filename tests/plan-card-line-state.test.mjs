// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/features-model.ts, src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/features-html.ts

// What a Plan card line's state says (Joe, 2026-12-18, a game project's card): "Tower site" held one
// finished-but-open sub and stayed under Running for 10h, and "Game polish round", where the one really
// working sub sat among 18 queued ones, read Queued. A line takes its state from ALL its chats: Running
// while any works or asks, Queued while some wait and none works, Today once every chat is done, and a
// stopped chat the daemon's history already holds a finish for is done even while its chat stays open.

import { describe, it, expect } from "vitest";

const { activeChatOf } = await import("../src/shared/chat/dashboard/features-model.ts");
const { deriveFeatures } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { listHtml } = await import("../src/views/sessions/chat-dashboard/features-html.ts");

const NOW = Date.parse("2026-12-18T12:00:00Z");
const HOUR = 3_600_000;
const iso = (t) => new Date(t).toISOString();

const item = (id, name, kind, startedAt, extra = {}) => ({
  id, name, kind, closing: false, model: "claude-sonnet-5-5", effort: "high", progress: kind,
  startedAt: startedAt === null ? null : iso(startedAt), finishedAt: kind === "finished" ? NOW - HOUR : null, ring: null, hover: null, ...extra,
});
const record = (id, name, finishedAt, extra = {}) => ({ sub_id: id, name, finished_at: finishedAt, verdict: "Tower site done, Joe approved", ...extra });

const derive = (subs, extra = {}) => deriveFeatures({ messages: [], plans: [], busy: false, now: NOW, sessionId: "main", mainChat: true, subs, ...extra });
const draw = (f) => {
  const el = document.createElement("div");
  el.innerHTML = listHtml(f, { open: null, selOf: activeChatOf }, NOW);
  return el;
};
const sections = (el) => [...el.querySelectorAll(".pf-sec")].map((s) => [s.querySelector(".pf-sec-w").textContent, s.dataset.sec]);
const lineIn = (el, section) => {
  const out = [];
  for (let n = el.querySelector(`.pf-sec[data-sec="${section}"]`)?.nextElementSibling; n && !n.classList.contains("pf-sec"); n = n.nextElementSibling) {
    if (n.classList.contains("pf-feat")) out.push(n);
  }
  return out;
};

describe("a finished-but-open sub", () => {
  // The sub finished (the daemon's history holds the finish) and its chat stayed open: its turn ended
  // and the row reads stopped, not finished.
  const tower = item("tower", "tower site", "stopped", NOW - 10 * HOUR, { idleSince: NOW - 3 * HOUR });

  it("moves its line from Running to Today", () => {
    const f = derive([tower], { doneHistory: [record("tower", "tower site", NOW - 3 * HOUR)] });
    expect(f.rows).toEqual([]);
    expect(f.done).toHaveLength(1);
    expect(f.done[0]).toMatchObject({ title: "Tower site", day: new Date(NOW).setHours(0, 0, 0, 0) });
    expect(f.done[0].chats[0]).toMatchObject({ id: "tower", state: "done", gone: false });
    const el = draw(f);
    expect(sections(el).map(([w]) => w)).toEqual(["Today"]);
  });

  it("is dated by the finish card when the history has not loaded it", () => {
    const card = { kind: "message", subCard: { id: "c1", sub_id: "tower", kind: "finish", ts: NOW - 3 * HOUR, verdict: "Tower site done" } };
    const f = derive([tower], { messages: [card] });
    expect(f.rows).toEqual([]);
    expect(f.done[0].chats[0].state).toBe("done");
  });

  it("keeps a stopped sub with no finish on record under Running: it stopped short and still needs a look", () => {
    const f = derive([tower]);
    expect(f.rows.map((r) => r.title)).toEqual(["Tower site"]);
    expect(f.rows[0].chats[0].state).toBe("idle");
    expect(f.done).toEqual([]);
    expect(sections(draw(f)).map(([, id]) => id)).toEqual(["running"]);
  });

  it("stays Running when it finished long ago, worked again and went idle well after the finish", () => {
    const again = item("tower", "tower site", "stopped", NOW - 10 * HOUR, { idleSince: NOW - HOUR });
    const f = derive([again], { doneHistory: [record("tower", "tower site", NOW - 5 * HOUR)] });
    expect(f.rows.map((r) => r.title)).toEqual(["Tower site"]);
    expect(f.done).toEqual([]);
  });

  it("is done when it went idle a minute after its finish", () => {
    const f = derive([item("tower", "tower site", "stopped", NOW - 10 * HOUR, { idleSince: NOW - 3 * HOUR + 60_000 })], { doneHistory: [record("tower", "tower site", NOW - 3 * HOUR)] });
    expect(f.rows).toEqual([]);
    expect(f.done).toHaveLength(1);
  });

  it("stays done beside a working chat of the same line", () => {
    const f = derive([tower, item("fix", "tower site fix", "working", NOW - HOUR)], { subFeatures: new Map([["tower", "Tower site"], ["fix", "Tower site"]]), doneHistory: [record("tower", "tower site", NOW - 3 * HOUR)] });
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0].chats.map((c) => c.state)).toEqual(["done", "working"]);
  });
});

describe("a group line takes its state from all its chats", () => {
  const members = (working, queued) => [
    ...Array.from({ length: working }, (_, i) => item(`w${i}`, `round aa house ${i}`, "working", NOW - 2 * HOUR + i)),
    ...Array.from({ length: queued }, (_, i) => item(`q${i}`, `round qa ${i}`, "queued", null, { waitsOn: ["w0"], hover: { queue: { waitingFor: "waiting for round aa house", place: i + 1, behind: null } } })),
  ];
  const features = (subs) => derive(subs, { subFeatures: new Map(subs.map((s) => [s.id, "Game polish round"])) });

  it("is one Running line when one chat works and 18 wait, and says so on hover", () => {
    const f = features(members(1, 18));
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]).toMatchObject({ title: "Game polish round", inQueue: false });
    const el = draw(f);
    expect(sections(el).map(([, id]) => id)).toEqual(["running"]);
    const line = lineIn(el, "running");
    expect(line).toHaveLength(1);
    expect(line[0].querySelector(".pf-title").getAttribute("title")).toBe("Game polish round: 1 working, 18 queued");
    // One icon per chat, a +N folding the rest, each tinted by its own state.
    expect(line[0].querySelector(".pf-fold").dataset.tip).toMatch(/queued/);
  });

  it("is Queued when every open chat waits", () => {
    const f = features(members(0, 3));
    expect(sections(draw(f)).map(([, id]) => id)).toEqual(["queued"]);
    expect(f.rows[0].inQueue).toBe(true);
  });

  it("is Today once every chat finished", () => {
    const subs = [item("a", "polish a", "finished", NOW - 5 * HOUR), item("b", "polish b", "finished", NOW - 4 * HOUR)];
    const f = derive(subs, { subFeatures: new Map([["a", "Game polish round"], ["b", "Game polish round"]]) });
    expect(f.rows).toEqual([]);
    expect(f.done).toHaveLength(1);
    expect(sections(draw(f)).map(([w]) => w)).toEqual(["Today"]);
  });

  it("has no hover sentence on a line of one chat", () => {
    const f = derive([item("solo", "solo job", "working", NOW - HOUR)]);
    expect(draw(f).querySelector(".pf-title").getAttribute("title")).toBe("Solo job");
  });
});

describe("rows from before the change", () => {
  it("render as they did: no history, no card, no new field", () => {
    const f = derive([item("a", "pc-1804 build", "working", NOW - HOUR), item("b", "pc-1804 docs", "queued", null)]);
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0].chats.map((c) => c.state)).toEqual(["working", "queued"]);
    expect(f.done).toEqual([]);
  });
});
