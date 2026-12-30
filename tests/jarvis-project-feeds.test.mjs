// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/jarvis-feed.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/views/sessions/chat-dashboard/project-feeds.ts

// The Jarvis Feed holds every project's own Feed rows, not just the Jarvis chat's (Joe, 2026-12-28: "my feed is not getting the
// feed from other projects"; agreed 2026-12-23 in pc-2032: a project update appears in the Jarvis Feed with its project icon).
// A project's main chat is replayed undrawn (project-feeds.ts), its rows derived the way its own Feed derives them, and each
// row comes through under a key of its own with the project's face as its `ask`.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { toolUseEvent, userEvent } from "./helpers/chat-events.mjs";

// The two project transcripts the source reads: the store hands back events by chat id.
// ProjectFeeds reads each project's drafts store (to fold a note into its draft's card): an empty store here, answered at once.
vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn(async () => ({ drafts: [] })) }));
const TRANSCRIPTS = new Map();
const live = new Map();
const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { sessionEvents } = await import("../src/shared/chat/event-store.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { drawnState } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { feedCandidates } = await import("../src/shared/chat/dashboard/dashboard-feed.ts");
const { projectFeedCandidates, PROJECT_UPDATE_KIND } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");
const { ProjectFeeds, putAwayInProject, standingInProject, PROJECTS_MAX } = await import("../src/views/sessions/chat-dashboard/project-feeds.ts");
const { setFeedApi } = await import("../src/views/sessions/chat-dashboard/feed-api.ts");

const NOW = 1796040697134 + 3_600_000;
const T0 = 1796040697134;
const ok = (id) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 });

/** A transcript in which Joe asked and the chat then sent a do_this, a locked Feed kind. */
const transcript = (sendId, verdict) => [
  userEvent("go", T0 - 1000),
  toolUseEvent("mcp__cc_conductor__send_message", { kind: "do_this", verdict, text: "Open the console and paste the key." }, sendId, T0),
  ok(sendId),
  toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, `st-${sendId}`, T0 + 1),
  ok(`st-${sendId}`),
];

const project = (name, openId, over = {}) => ({
  key: openId, projectId: `p-${name}`, name, cwd: `C:/work/${name}`, machineId: null, openId, chats: [], ...over,
});

const rowsOf = (events, id) => {
  const r = new ChatRenderer(document.createElement("div"));
  for (const ev of events) r.handleEvent(ev);
  return feedCandidates({ input: { messages: r.messages, plans: [], sessionId: id, now: NOW, busy: false }, lastJoe: 0 });
};

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
  TRANSCRIPTS.clear();
  live.clear();
  // The store is the real one with its three reads answered from the fixtures above, so the renderer's own wiring stays intact.
  vi.spyOn(sessionEvents, "loadInitial").mockImplementation(async (id) => TRANSCRIPTS.get(id) ?? []);
  vi.spyOn(sessionEvents, "events").mockImplementation((id) => TRANSCRIPTS.get(id) ?? []);
  vi.spyOn(sessionEvents, "subscribe").mockImplementation((id, fn) => {
    live.set(id, fn);
    return () => live.delete(id);
  });
  setFeedApi({ load: async () => ({ dismissed: {}, restored: {}, gone: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, recaps: [] }) });
});

describe("a project's rows on the Jarvis Feed", () => {
  it("come through under a key of their own, led by the project's face, never folded into another project's card", () => {
    const a = rowsOf(transcript("send-a", "Sign in to A"), "main-a");
    const b = rowsOf(transcript("send-a", "Sign in to B"), "main-b");
    expect(a.length).toBeGreaterThan(0);
    const feeds = [
      { chatId: "main-a", cwd: "C:/work/a", name: "alpha", machineId: null, openId: "main-a", rows: a },
      { chatId: "main-b", cwd: "C:/work/b", name: "beta", machineId: null, openId: "main-b", rows: b },
    ];
    const out = projectFeedCandidates(feeds, "jarvis");
    // The two transcripts reuse one send id on purpose: only the project in the key keeps their rows apart.
    expect(new Set(out.map((c) => c.key)).size).toBe(out.length);
    expect(out.every((c) => c.key.startsWith("pf:main-a:") || c.key.startsWith("pf:main-b:"))).toBe(true);
    const first = out.find((c) => c.key.startsWith("pf:main-a:"));
    expect(first.ask).toEqual({ chatId: "main-a", kind: PROJECT_UPDATE_KIND, cwd: "C:/work/a", projectName: "alpha", machineId: null, openId: "main-a" });
    expect(first.writer).toEqual({ id: null, name: "alpha", own: false });
    expect(first.contextKey).toBeNull();
    expect(first.turn).toBeNull();
  });

  it("leave out the Jarvis chat's own transcript and any row that acts through its own chat's store", () => {
    const rows = rowsOf(transcript("send-j", "Sign in"), "jarvis");
    const own = projectFeedCandidates([{ chatId: "jarvis", cwd: "C:/j", name: "jarvis", machineId: null, openId: "jarvis", rows }], "jarvis");
    expect(own).toEqual([]);
    const bound = [{ ...rows[0], draftId: "d1" }, { ...rows[0], key: "t", tiny: { id: "q" } }, { ...rows[0], key: "r", reminder: { id: "r1" } }];
    expect(projectFeedCandidates([{ chatId: "m", cwd: "C:/m", name: "m", machineId: null, openId: "m", rows: bound }], "jarvis")).toEqual([]);
  });

  it("show on the Jarvis chat's Feed, which draws none of them without the projects' rows (red before this change)", () => {
    const rows = rowsOf(transcript("send-x", "Sign in to X"), "main-x");
    const base = { messages: [], plans: [], sessionId: "jarvis", now: NOW, jarvis: { asks: [], projects: [], faces: {}, look: "p1" } };
    const liveKeys = (input) => {
      const zone = [...deriveDashboard(input).left, ...deriveDashboard(input).right].find((z) => z.id === "feed");
      return zone ? drawnState(zone.state).live.flatMap((c) => c.memberKeys ?? [c.key]) : [];
    };
    expect(liveKeys(base).some((k) => k.startsWith("pf:"))).toBe(false);
    const withFeeds = { ...base, projectFeeds: [{ chatId: "main-x", cwd: "C:/work/x", name: "xray", machineId: null, openId: "main-x", rows }] };
    expect(liveKeys(withFeeds).some((k) => k.startsWith("pf:main-x:"))).toBe(true);
  });
});

describe("the rows a project's own Feed put away", () => {
  const row = (key) => ({ key });
  it("stay out here, unless Joe restored them afterwards", () => {
    const marks = { dismissed: { a: 10, b: 10 }, restored: { b: 20 }, gone: { c: { reason: "answered", at: 5, batch: null } } };
    expect(putAwayInProject([row("a"), row("b"), row("c"), row("d")], marks).map((c) => c.key)).toEqual(["b", "d"]);
    expect(putAwayInProject([row("a")], null).map((c) => c.key)).toEqual(["a"]);
  });
});

// A project's old message came back on Jarvis's Feed when Joe opened a new chat in it (Joe, 2026-12-29: "he randomly opened up
// hubbub and showed me a message from the 27th of December"): the project's rows were read with no marks but its dismissals, so
// everything its own Feed had already aged out, seen, or put away looked new here.
describe("what stands in a project's own Feed", () => {
  const DAY = 86_400_000;
  const maps = (over = {}) => ({ dismissed: {}, restored: {}, gone: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, recaps: [], ...over });
  const own = { id: null, name: "this chat", own: true };
  const c = (key, kind, at, extra = {}) => ({
    key, kind, tone: kind === "do_this" ? "warning" : "primary", verdict: key, text: key, at, order: 1, writer: own, live: false, turn: null,
    cleared: null, contextKey: null, ...extra,
  });
  const keys = (rows) => rows.map((r) => r.key);

  it("drops a card Joe saw before today began, as the project's own Feed does (red before: it stood here)", () => {
    const rows = [c("a1", "answer", NOW - 26 * 3_600_000)];
    expect(keys(standingInProject(rows, maps(), NOW))).toEqual(["a1"]);
    expect(keys(standingInProject(rows, maps({ seen: { "own:answer": NOW - 25 * 3_600_000 } }), NOW))).toEqual([]);
  });

  it("drops a quiet message older than two days, but keeps an old one that still waits on Joe", () => {
    const rows = [c("old-answer", "answer", NOW - 3 * DAY), c("old-ask", "do_this", NOW - 3 * DAY, { writer: { id: "s1", name: "s", own: false } }), c("new", "do_this", NOW - 60_000, { writer: { id: "s2", name: "s", own: false } })];
    expect(keys(standingInProject(rows, maps(), NOW)).sort()).toEqual(["new", "old-ask"]);
  });

  it("drops a card Joe cleared there and a muted topic's news, and keeps the card a later ask reopened", () => {
    const sub = { id: "s1", name: "s", own: false };
    const gone = { "sub:s1": { reason: "answered", at: NOW - 3_600_000, batch: null } };
    expect(keys(standingInProject([c("r", "report", NOW - 7_200_000, { writer: sub })], maps({ gone }), NOW))).toEqual([]);
    expect(keys(standingInProject([c("r", "report", NOW - 7_200_000, { writer: sub }), c("q", "do_this", NOW - 60_000, { writer: sub })], maps({ gone }), NOW))).toEqual(["q"]);
    expect(keys(standingInProject([c("r", "report", NOW - 7_200_000, { writer: sub })], maps({ muted: { "sub:s1": 1 } }), NOW))).toEqual([]);
  });
});

describe("ProjectFeeds", () => {
  it("draws no row of a project before its own marks are read, and is still loading until they are (red before: every old row flashed)", async () => {
    TRANSCRIPTS.set("main-a", transcript("send-1", "Sign in to A"));
    let release;
    setFeedApi({ load: () => new Promise((res) => { release = () => res({ dismissed: {}, restored: {}, gone: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, recaps: [] }); }) });
    const feeds = new ProjectFeeds(ChatRenderer, () => {});
    feeds.sync([project("alpha", "main-a")], "jarvis", NOW);
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    expect(feeds.sync([project("alpha", "main-a")], "jarvis", NOW)[0].rows).toEqual([]);
    expect(feeds.loading()).toBe(true);
    release();
    await vi.waitFor(() => expect(feeds.loading()).toBe(false));
    expect(feeds.sync([project("alpha", "main-a")], "jarvis", NOW)[0].rows.some((c) => c.verdict === "Sign in to A")).toBe(true);
    feeds.dispose();
  });

  it("stops waiting for a project whose marks cannot be read, and shows none of its rows", async () => {
    TRANSCRIPTS.set("main-a", transcript("send-1", "Sign in to A"));
    setFeedApi({ load: async () => { throw new Error("daemon down"); } });
    const feeds = new ProjectFeeds(ChatRenderer, () => {});
    feeds.sync([project("alpha", "main-a")], "jarvis", NOW);
    await vi.waitFor(() => expect(feeds.loading()).toBe(false));
    expect(feeds.sync([project("alpha", "main-a")], "jarvis", NOW)[0].rows).toEqual([]);
    feeds.dispose();
  });

  it("replays each listed project's main chat, returns its rows, and follows its live events", async () => {
    TRANSCRIPTS.set("main-a", transcript("send-1", "Sign in to A"));
    const changed = vi.fn();
    const feeds = new ProjectFeeds(ChatRenderer, changed);
    expect(feeds.sync([project("alpha", "main-a")], "jarvis", NOW)).toEqual([]);
    expect(feeds.loading()).toBe(true);
    await vi.waitFor(() => expect(feeds.loading()).toBe(false));
    const got = feeds.sync([project("alpha", "main-a")], "jarvis", NOW);
    expect(got).toHaveLength(1);
    expect(got[0].name).toBe("alpha");
    expect(got[0].rows.some((c) => c.verdict === "Sign in to A")).toBe(true);
    // A live event of that chat reaches the rows and asks for a redraw.
    changed.mockClear();
    live.get("main-a")(toolUseEvent("mcp__cc_conductor__send_message", { kind: "do_this", verdict: "Second thing", text: "Do the other one." }, "send-2", T0 + 5000));
    live.get("main-a")(ok("send-2"));
    expect(changed).toHaveBeenCalled();
    const after = feeds.sync([project("alpha", "main-a")], "jarvis", NOW);
    expect(after[0].rows.some((c) => c.verdict === "Second thing")).toBe(true);
    feeds.dispose();
    expect(live.size).toBe(0);
  });

  it("reads no Jarvis chat, no paired machine's project and no more than the cap, and lets go of a project that left the list", async () => {
    TRANSCRIPTS.set("main-a", transcript("send-1", "A"));
    const feeds = new ProjectFeeds(ChatRenderer, () => {});
    const many = Array.from({ length: PROJECTS_MAX + 4 }, (_, i) => project(`p${i}`, `main-${i}`));
    feeds.sync([project("jarvis", "jarvis"), project("far", "main-far", { machineId: "mac" }), ...many], "jarvis", NOW);
    await vi.waitFor(() => expect(feeds.loading()).toBe(false));
    const got = feeds.sync([project("jarvis", "jarvis"), project("far", "main-far", { machineId: "mac" }), ...many], "jarvis", NOW);
    expect(got.map((f) => f.openId)).not.toContain("jarvis");
    expect(got.map((f) => f.openId)).not.toContain("main-far");
    expect(got.length).toBeLessThanOrEqual(PROJECTS_MAX);
    feeds.sync([project("alpha", "main-a")], "jarvis", NOW);
    expect(live.has("main-0")).toBe(false);
    feeds.dispose();
  });

  it("drops a row the project's own Feed already dismissed", async () => {
    TRANSCRIPTS.set("main-a", transcript("send-1", "Sign in to A"));
    setFeedApi({ load: async () => ({ dismissed: { "send-1": NOW }, restored: {}, gone: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, recaps: [] }) });
    const feeds = new ProjectFeeds(ChatRenderer, () => {});
    feeds.sync([project("alpha", "main-a")], "jarvis", NOW);
    await vi.waitFor(() => expect(feeds.loading()).toBe(false));
    await vi.waitFor(() => expect(feeds.sync([project("alpha", "main-a")], "jarvis", NOW)[0].rows.some((c) => c.key === "send-1")).toBe(false));
    feeds.dispose();
  });
});
