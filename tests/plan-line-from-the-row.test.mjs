// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/features-model.ts, src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/sub-kinds.ts, src/views/sessions/chat-dashboard/subs-source.ts

// The Plan card groups a sub from the `plan_line` its row carries (the daemon fixes it at spawn), so a
// Mac whose PC refuses it every brief draws the same lines as the PC. A row without one (an older peer
// daemon, old history) still groups the way it always did.

import { describe, it, expect, vi, beforeEach } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => Promise.resolve(invokeMock(...a)) }));

const { deriveFeatures } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { SubKinds } = await import("../src/views/sessions/chat-dashboard/sub-kinds.ts");

const at = (min) => new Date(Date.UTC(2026, 10, 23, 10, min)).toISOString();
const item = (id, name, kind, startMin, extra = {}) => ({
  id, name, kind, closing: false, model: "claude-sonnet-5-5", effort: "high", progress: kind,
  startedAt: at(startMin), finishedAt: null, ring: null, hover: null, ...extra,
});
const LINE = { key: "feature:gemini slice 1", title: "Gemini Slice 1" };
// The Mac case: no brief was ever read, so subFeatures and subKinds are empty.
const input = (subs, over = {}) => ({ messages: [], mainChat: true, subs, subKinds: new Map(), subFeatures: new Map(), ...over });

describe("grouping from the row's plan line", () => {
  it("puts subs that name no common word on one titled line, with no brief read and nothing pending", () => {
    const f = deriveFeatures(input([
      item("a", "Gemini s1c1 shim tools", "working", 1, { planLine: LINE, subKind: "build" }),
      item("b", "Gemini s1c2 permissions", "queued", 2, { planLine: LINE, subKind: "build" }),
      item("c", "s1h hardening", "queued", 3, { planLine: LINE, subKind: "review" }),
    ]));
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0].key).toBe("feature:gemini slice 1");
    expect(f.rows[0].title).toBe("Gemini Slice 1");
    expect(f.rows[0].chats.map((c) => c.id).sort()).toEqual(["a", "b", "c"]);
    expect(f.rows[0].chats.find((c) => c.id === "c").kind).toBe("review");
    expect(f.pending).toBeFalsy();
  });

  it("keeps a fixed task line apart from a sibling whose name would merge it into a feature", () => {
    const f = deriveFeatures(input([
      item("a", "bridge sub 1", "working", 1, { planLine: { key: "task:bridge", title: "Bridge" } }),
      item("b", "bridge sub 2", "working", 2, { planLine: { key: "feature:other", title: "Other" } }),
    ]));
    expect(f.rows.map((r) => r.key).sort()).toEqual(["feature:other", "task:bridge"]);
  });

  it("an unlined sibling's todo id or phrase never moves a lined sub off its fixed key", () => {
    const f = deriveFeatures(input([
      item("a", "pc-9 bridge sub 1", "working", 1, { planLine: { key: "task:bridge", title: "Bridge" } }),
      item("b", "pc-9 bridge sub 2", "working", 2, { planLine: { key: "todo:pc-9", title: "Nine" } }),
      item("c", "pc-9 bridge sub 3", "working", 3),
    ], { subFeatures: new Map([["c", "Named"]]) }));
    const keyOf = (id) => f.rows.find((r) => r.chats.some((c) => c.id === id)).key;
    expect(keyOf("a")).toBe("task:bridge");
    expect(keyOf("b")).toBe("todo:pc-9");
  });

  it("a row with no plan line groups as before: by the brief's feature, else by the name", () => {
    const f = deriveFeatures(input([
      item("a", "alpha one", "working", 1),
      item("b", "beta two", "working", 2),
      item("c", "bridge sub 3 x", "working", 3),
      item("d", "bridge sub 4 y", "working", 4),
    ], { subFeatures: new Map([["a", "Gemini Slice 1"], ["b", "Gemini Slice 1"]]) }));
    expect(f.rows.map((r) => [r.key, r.chats.length]).sort()).toEqual([["feature:gemini slice 1", 2], ["task:bridge", 2]]);
  });

  it("an old-shape sub stays out of the lines while its brief is read, a lined one never waits", () => {
    const f = deriveFeatures(input([
      item("a", "Gemini s1c1", "working", 1, { planLine: LINE }),
      item("b", "old one", "working", 2),
    ], { subsWaiting: new Set(["b"]) }));
    expect(f.rows.map((r) => r.key)).toEqual(["feature:gemini slice 1"]);
  });

  it("a done-history record carries its plan line", () => {
    const f = deriveFeatures({
      ...input([]),
      doneHistory: [
        { sub_id: "h1", name: "zzz one", finished_at: Date.now() - 1000, verdict: "ok", plan_line: LINE },
        { sub_id: "h2", name: "yyy two", finished_at: Date.now() - 2000, verdict: "ok", plan_line: LINE },
      ],
    });
    const rows = f.done ?? [];
    expect(rows.map((r) => r.title)).toContain("Gemini Slice 1");
    expect(rows.filter((r) => r.title === "Gemini Slice 1")).toHaveLength(1);
  });
});

describe("SubKinds with a lined sub", () => {
  beforeEach(() => invokeMock.mockReset());

  it("never waits for a lined sub, reads its task once, and does not retry a null brief", async () => {
    invokeMock.mockReturnValue({ brief: null });
    const k = new SubKinds(() => {});
    k.ensure(["a", "b"], new Set(["a"]));
    expect([...k.waiting(["a", "b"])]).toEqual(["b"]);
    for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 0)); k.ensure(["a"], new Set(["a"])); }
    expect(invokeMock.mock.calls.filter((c) => c[1].sessionId === "a")).toHaveLength(1);
    k.dispose();
  });

  it("takes only the task from a lined sub's brief, never its feature or kind", async () => {
    invokeMock.mockReturnValue({ brief: { task: "Do it\nmore", kind: "fix", feature: "Elsewhere" } });
    const k = new SubKinds(() => {});
    k.ensure(["a"], new Set(["a"]));
    await new Promise((r) => setTimeout(r, 0));
    expect(k.tasks.get("a")).toBe("Do it");
    expect(k.features.has("a")).toBe(false);
    expect(k.kinds.has("a")).toBe(false);
    k.dispose();
  });
});
