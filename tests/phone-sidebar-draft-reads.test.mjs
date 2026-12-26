// @vitest-environment jsdom
//
// asserts: src/views/sessions/sidebar.ts
//
// The phone re-read every project's whole drafts store every 10 s for the heads' pencils, and on a
// slow relay one round of it outlasted the poll: list_message_drafts was 2,475 of 5,092 failed phone
// requests (.for_bepy/phone-disconnects/diagnosis.md, cause 3). Now the sidebar reads only the
// projects of the chats it draws, only while the page shows, at most once a minute, and the store's
// change frame reads only the project it names.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

const { reads, listeners } = vi.hoisted(() => ({ reads: [], listeners: new Map() }));

vi.mock("../src/shared/ipc.ts", () => ({
  invoke: vi.fn(async (method, args) => {
    if (method === "list_message_drafts") reads.push(args.sessionId);
    return method === "list_message_drafts" ? { drafts: [] } : {};
  }),
}));
vi.mock("../src/shared/transport.ts", async (importOriginal) => ({
  ...(await importOriginal()),
  isTauri: () => false,
  isRemote: () => true,
  getTransport: () => ({
    listen: async (event, cb) => {
      listeners.set(event, cb);
      return () => listeners.delete(event);
    },
    call: async () => ({}),
  }),
}));

const { renderSidebar, DRAFTS_POLL_MS } = await import("../src/views/sessions/sidebar.ts");
const { state } = await import("../src/views/sessions/state.ts");

let visibility = "visible";
function setVisibility(v) {
  visibility = v;
  document.dispatchEvent(new Event("visibilitychange"));
}

function chat(id, project, extra = {}) {
  return {
    session_id: id, pid: 1, cwd: `/p/${project}`, project_id: project, kind: "interactive", is_remote: false,
    started_at: "2026-12-26T00:00:00Z", transcript_path: null, busy: false, ended_at: null, subchat_of: null, ...extra,
  };
}

let list;
/** Each test's clock starts an hour past the last one's: the sidebar's read times are module state. */
let clockBase = Date.now();
/** The sidebar draws every few seconds, as a busy chat list does on the phone (more often than the old 10 s poll). */
async function runFor(ms, step = 5000) {
  for (let t = 0; t < ms; t += step) {
    renderSidebar(list);
    await vi.advanceTimersByTimeAsync(Math.min(step, ms - t));
  }
}
const readsOf = (sid) => reads.filter((r) => r === sid).length;

beforeEach(() => {
  reads.length = 0;
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  document.body.innerHTML = "";
  list = document.createElement("ul");
  list.id = "sessions-list";
  document.body.appendChild(list);
  clockBase += 3_600_000;
  vi.useFakeTimers({ now: clockBase });
  state.parkedDrafts = [];
  state.filter = "";
  state.selectedId = null;
  state.pendingNewSession = null;
  // A hidden sub of a third project whose main chat is not in the list: no head draws it or its
  // main chat, so its project's drafts are never read.
  state.sessions = [chat("a1", "pa"), chat("b1", "pb"), chat("c-sub", "pc", { subchat_of: "gone" })];
});

afterEach(async () => {
  // Drops every project's memory so the next test starts unread.
  state.sessions = [];
  renderSidebar(list);
  await vi.advanceTimersByTimeAsync(1000);
  vi.useRealTimers();
});

// Ten simulated minutes of renders take a few seconds on a loaded machine.
describe("the phone's sidebar draft reads", { timeout: 30_000 }, () => {
  it("reads each shown project at most once a minute while visible, and never a hidden sub's project", async () => {
    await runFor(10 * 60_000);
    // 10 minutes: the first read plus one per minute. The old 10 s poll made 60 per project.
    expect(readsOf("a1")).toBeLessThanOrEqual(11);
    expect(readsOf("b1")).toBeLessThanOrEqual(11);
    expect(readsOf("a1")).toBeGreaterThanOrEqual(10);
    expect(readsOf("c-sub")).toBe(0);
    expect(DRAFTS_POLL_MS).toBeGreaterThanOrEqual(60_000);
  });

  it("reads the project of a drawn main chat's sub that works in another repo, since its draft marks the main head", async () => {
    state.sessions = [...state.sessions, chat("g-sub", "pg", { subchat_of: "a1" })];
    await runFor(2000);
    expect(readsOf("g-sub")).toBe(1);
  });

  it("reads nothing while the page is hidden", async () => {
    await runFor(2000);
    reads.length = 0;
    setVisibility("hidden");
    await runFor(5 * 60_000);
    expect(reads).toHaveLength(0);
  });

  it("a change frame reads only the project it names", async () => {
    await runFor(2000);
    reads.length = 0;
    listeners.get("message-drafts-changed")({ project_id: "pb" });
    await runFor(1000);
    expect(reads).toEqual(["b1"]);
  });

  it("a burst of change frames is one read", async () => {
    await runFor(2000);
    reads.length = 0;
    const fire = listeners.get("message-drafts-changed");
    for (let i = 0; i < 5; i++) fire({ project_id: "pa" });
    await runFor(1000);
    expect(reads).toEqual(["a1"]);
  });

  it("a change frame heard while hidden is read when the page shows again", async () => {
    await runFor(2000);
    reads.length = 0;
    setVisibility("hidden");
    listeners.get("message-drafts-changed")({ project_id: "pa" });
    await runFor(3000);
    expect(reads).toHaveLength(0);
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toEqual(["a1"]);
  });

  it("a frame for a project with no chat on screen reads nothing", async () => {
    await runFor(2000);
    reads.length = 0;
    listeners.get("message-drafts-changed")({ project_id: "pc" });
    await runFor(1000);
    expect(reads).toHaveLength(0);
  });
});
