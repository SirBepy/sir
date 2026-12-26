// @vitest-environment jsdom
//
// asserts: src/views/sessions/permission-modal/pending-snapshot.ts
// asserts: src/views/sessions/chat-dashboard/tiny-source.ts
// asserts: src/views/sessions/chat-dashboard/reminder-source.ts
// asserts: src/views/sessions/chat-seen.ts
// asserts: src/views/sessions/sidebar.ts
//
// Phone heat round 3 (.for_bepy/phone-heat/diagnosis.md, cause 3): with a chat open the page made 60-75 requests a
// minute, so the phone's radio never rested. The pending-question list was read by two pollers (the prompt feed and the
// Feed's tiny yes/no cards, 30 a minute together), the read marks 15 a minute and on while hidden, the reminders 12 a
// minute (each derive read them, on top of their own timer), and a 500 ms chat-list timer kept the hidden reads going.
// These count requests per simulated minute with fake timers, open and hidden.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

const { calls } = vi.hoisted(() => ({ calls: [] }));

vi.mock("../src/shared/ipc.ts", () => ({
  invoke: vi.fn(async (method, args) => {
    calls.push(method);
    if (method === "list_pending_prompts") return [];
    if (method === "reminders_list") return { ok: true, reminders: [] };
    if (method === "chat_seen_list") return {};
    if (method === "chat_seen_mark") return { viewed_at: Date.now() };
    if (method === "list_message_drafts") return { drafts: [] };
    return {};
  }),
}));
vi.mock("../src/shared/toast.ts", () => ({ showToast: () => () => {} }));
vi.mock("../src/shared/transport.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  isTauri: () => false,
  isRemote: () => true,
  getTransport: () => ({
    listen: async () => () => {},
    call: async (method) => {
      calls.push(method);
      return method === "list_pending_prompts" ? [] : {};
    },
  }),
}));
// The global stream is open and speaking, as on a phone with a healthy link.
vi.mock("../src/shared/global-stream.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  globalStreamLive: () => true,
  onGlobalStreamResync: () => () => {},
  onGlobalStreamOpen: () => () => {},
}));

const { invoke } = await import("../src/shared/ipc.ts");
const snap = await import("../src/views/sessions/permission-modal/pending-snapshot.ts");
const { TinySource } = await import("../src/views/sessions/chat-dashboard/tiny-source.ts");
const { ReminderSource } = await import("../src/views/sessions/chat-dashboard/reminder-source.ts");
const seen = await import("../src/views/sessions/chat-seen.ts");
const { renderSidebar } = await import("../src/views/sessions/sidebar.ts");
const { state } = await import("../src/views/sessions/state.ts");
const { startRemotePromptPoll } = await import("../src/views/sessions/permission-modal/index.ts");

const MINUTE = 60_000;
/** The prompt feed's fallback read (permission-modal/index.ts PROMPT_FALLBACK_POLL_MS). */
const FEED_MS = 3_500;

let visibility = "visible";
function setVisibility(v) {
  visibility = v;
  document.dispatchEvent(new Event("visibilitychange"));
}
const count = (m) => calls.filter((c) => c === m).length;

/** The phone's prompt feed as index.ts runs it: one read per tick, shared through pending-snapshot.ts. In the shell it
 *  pauses while hidden (visibleInterval), which this fake copies. */
function startFakeFeed() {
  const tick = () => void snap.readSharedPending(() => invoke("list_pending_prompts"));
  snap.registerPendingFeed(tick);
  tick();
  const timer = setInterval(() => { if (visibility !== "hidden") tick(); }, FEED_MS);
  return () => clearInterval(timer);
}

/** A busy chat derives its dashboard every 250 ms; each derive calls the sources' `ensure`. */
async function deriveFor(ms, sources, step = 250) {
  for (let t = 0; t < ms; t += step) {
    for (const s of sources) s.ensure();
    await vi.advanceTimersByTimeAsync(step);
  }
}

let clockBase = Date.now();
beforeEach(() => {
  calls.length = 0;
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  clockBase += 3_600_000;
  vi.useFakeTimers({ now: clockBase });
  snap.resetPendingSnapshotForTests();
  seen.setSeenApi(null);
});
afterEach(() => {
  snap.resetPendingSnapshotForTests();
  vi.useRealTimers();
});

const deps = () => ({ sessionId: () => "chat-a", schedule: vi.fn(), unsent: vi.fn() });

describe("the pending-question list on the phone", { timeout: 30_000 }, () => {
  it("is read once for both the floating cards and the tiny yes/no cards", async () => {
    const stop = startFakeFeed();
    const tiny = new TinySource(deps());
    await deriveFor(MINUTE, [tiny]);
    // The feed alone: one read at the start and one per 3.5 s tick. The tiny cards' own 5 s timer and per-derive reads
    // added 12 to 24 more.
    expect(count("list_pending_prompts")).toBeLessThanOrEqual(Math.ceil(MINUTE / FEED_MS) + 1);
    tiny.dispose();
    stop();
  });

  it("a tiny question the feed reads reaches the Feed without a read of its own", async () => {
    const d = deps();
    const tiny = new TinySource(d);
    snap.registerPendingFeed(() => {});
    tiny.ensure();
    await snap.readSharedPending(async () => [
      { id: "q1", event: "question-requested", payload: { session_id: "chat-a", tiny: true, questions: [{ question: "Ship it?" }] } },
    ]);
    expect(tiny.side().open.map((p) => p.id)).toEqual(["q1"]);
    expect(d.schedule).toHaveBeenCalled();
    expect(count("list_pending_prompts")).toBe(0);
    tiny.dispose();
  });

  it("a newly shown chat draws from the feed's last snapshot at once", async () => {
    snap.registerPendingFeed(() => {});
    await snap.readSharedPending(async () => [
      { id: "q2", event: "question-requested", payload: { session_id: "chat-a", tiny: true, questions: [{ question: "Merge?" }] } },
    ]);
    const tiny = new TinySource(deps());
    tiny.ensure();
    expect(tiny.side().open.map((p) => p.id)).toEqual(["q2"]);
    tiny.dispose();
  });

  it("an older snapshot answering after a newer one is dropped", async () => {
    const tiny = new TinySource(deps());
    snap.registerPendingFeed(() => {});
    tiny.ensure();
    let releaseOld;
    const old = snap.readSharedPending(() => new Promise((r) => { releaseOld = r; }));
    await snap.readSharedPending(async () => []);
    releaseOld([{ id: "q3", event: "question-requested", payload: { session_id: "chat-a", tiny: true, questions: [{ question: "Old?" }] } }]);
    await old;
    expect(tiny.side().open).toEqual([]);
    tiny.dispose();
  });

  it("the desktop, with no feed, keeps its own read", async () => {
    const tiny = new TinySource(deps());
    tiny.ensure();
    await vi.advanceTimersByTimeAsync(0);
    expect(count("list_pending_prompts")).toBe(1);
    tiny.dispose();
  });
});

describe("the reminders", { timeout: 30_000 }, () => {
  it("are read on their own 10 s timer only, never per derive", async () => {
    const rem = new ReminderSource(deps());
    await deriveFor(MINUTE, [rem]);
    // One read when the chat shows, then one per 10 s tick. Per-derive reads made it 24.
    expect(count("reminders_list")).toBeLessThanOrEqual(7);
    rem.dispose();
  });

  it("are not read while the page is hidden, and once when it shows again", async () => {
    const rem = new ReminderSource(deps());
    rem.ensure();
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;
    setVisibility("hidden");
    await deriveFor(5 * MINUTE, [rem], 1000);
    expect(calls).toHaveLength(0);
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(count("reminders_list")).toBe(1);
    rem.dispose();
  });
});

describe("the read marks", { timeout: 30_000 }, () => {
  it("are read at most once a minute", async () => {
    for (let t = 0; t < 5 * MINUTE; t += 500) {
      seen.refreshViewed(["a", "b"]);
      await vi.advanceTimersByTimeAsync(500);
    }
    // Every 4 s made it 75 in five minutes.
    expect(count("chat_seen_list")).toBeLessThanOrEqual(5);
    expect(seen.LIST_GAP_PHONE_MS).toBeGreaterThanOrEqual(MINUTE);
  });

  it("are not read while hidden, and read once when the page shows again", async () => {
    seen.refreshViewed(["a"]);
    await vi.advanceTimersByTimeAsync(0);
    calls.length = 0;
    setVisibility("hidden");
    for (let t = 0; t < 5 * MINUTE; t += 500) {
      seen.refreshViewed(["a"]);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(calls).toHaveLength(0);
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(count("chat_seen_list")).toBe(1);
  });
});

function chat(id, project) {
  return {
    session_id: id, pid: 1, cwd: `/p/${project}`, project_id: project, kind: "interactive", is_remote: false,
    started_at: "2026-12-26T00:00:00Z", transcript_path: null, busy: false, ended_at: null, subchat_of: null,
  };
}

describe("a phone with a chat open", { timeout: 60_000 }, () => {
  let list;
  beforeEach(() => {
    document.body.innerHTML = "";
    list = document.createElement("ul");
    list.id = "sessions-list";
    document.body.appendChild(list);
    state.parkedDrafts = [];
    state.filter = "";
    state.pendingNewSession = null;
    state.sessions = [chat("chat-a", "pa"), chat("chat-b", "pb")];
    state.selectedId = "chat-a";
  });
  afterEach(async () => {
    state.sessions = [];
    state.selectedId = null;
    renderSidebar(list);
    await vi.advanceTimersByTimeAsync(1000);
  });

  /** One minute of a busy open chat: the sidebar draws every 2 s, the dashboard derives every 250 ms, the feed ticks. */
  async function openMinute(tiny, rem) {
    for (let t = 0; t < MINUTE; t += 250) {
      if (t % 2000 === 0) renderSidebar(list);
      tiny.ensure();
      rem.ensure();
      await vi.advanceTimersByTimeAsync(250);
    }
  }

  it("makes 25 requests a minute or fewer, and none while hidden", async () => {
    // The real prompt feed, in the Android shell (its timer pauses while hidden).
    window.ConductorPush = {};
    startRemotePromptPoll();
    const tiny = new TinySource(deps());
    const rem = new ReminderSource(deps());
    // A first minute warms everything up (first reads of drafts, marks and reminders); the second is the steady rate.
    await openMinute(tiny, rem);
    calls.length = 0;
    await openMinute(tiny, rem);
    // Measured: 6 pending-prompt reads, 6 reminders, 2 drafts (one per shown project), 1 read-mark list, 1 mark, 1 schedule.
    expect(calls.length).toBeLessThanOrEqual(25);
    expect(calls.filter((c) => c === "list_pending_prompts").length).toBeLessThanOrEqual(6);

    calls.length = 0;
    setVisibility("hidden");
    // Hidden, nothing draws or derives on its own except through timers; a stray render must read nothing either.
    for (let t = 0; t < 5 * MINUTE; t += 5000) {
      renderSidebar(list);
      await vi.advanceTimersByTimeAsync(5000);
    }
    expect(calls).toEqual([]);
    tiny.dispose();
    rem.dispose();
    delete window.ConductorPush;
  });
});
