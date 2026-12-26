// @vitest-environment jsdom
//
// asserts: src/shared/background-read-queue.ts
// asserts: src/shared/http-transport.ts
//
// A dashboard open on the phone fired 15 to 20 background reads at once; on a slow relay they
// held every stream of the link and a read the user waited on queued past the 35 s timeout
// (.for_bepy/phone-disconnects/diagnosis.md, cause 3). Background reads now run at most 4 at a
// time, a read the user waits on never waits for them, and inside the Android shell none starts
// while the page is hidden.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const { HttpTransport } = await import("../src/shared/http-transport.ts");

let inFlight = 0;
let maxInFlight = 0;
let sent = [];
let pending = [];
let visibility = "visible";

/** A fake link: each request stays open until the test answers it, so concurrency is visible. */
function fakeFetch(_url, init) {
  const body = JSON.parse(init.body);
  sent.push(body);
  inFlight++;
  maxInFlight = Math.max(maxInFlight, inFlight);
  return new Promise((resolve) => {
    pending.push(() => {
      inFlight--;
      resolve({ ok: true, status: 200, headers: new Headers(), json: async () => ({ ok: true, method: body.method }) });
    });
  });
}

/** Answers every open request and lets the queue start the next ones. */
async function answerAll() {
  for (let i = 0; i < 50 && pending.length > 0; i++) {
    const now = pending;
    pending = [];
    for (const answer of now) answer();
    await vi.advanceTimersByTimeAsync(0);
  }
}

function setVisibility(v) {
  visibility = v;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  inFlight = 0;
  maxInFlight = 0;
  sent = [];
  pending = [];
  visibility = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  globalThis.fetch = vi.fn(fakeFetch);
  localStorage.setItem("rc_token", "tok");
  vi.useFakeTimers();
});

afterEach(() => {
  delete window.ConductorPush;
  vi.useRealTimers();
});

const burst = (t, n) => Array.from({ length: n }, (_, i) => t.call("get_sub_brief", { sessionId: `s${i}` }, { background: true }));

describe("background reads on the phone link", () => {
  it("a burst of 20 background reads holds at most 4 requests open at once, and all are answered", async () => {
    const t = new HttpTransport();
    const all = Promise.all(burst(t, 20));
    await vi.advanceTimersByTimeAsync(0);
    expect(inFlight).toBe(4);
    await answerAll();
    const answers = await all;
    expect(answers).toHaveLength(20);
    expect(maxInFlight).toBe(4);
    expect(sent).toHaveLength(20);
  });

  it("a read the user waits on goes out at once while the background slots are full", async () => {
    const t = new HttpTransport();
    const bg = Promise.all(burst(t, 12));
    await vi.advanceTimersByTimeAsync(0);
    const waited = t.call("load_history_page", { sessionId: "open", limit: 5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((b) => b.method)).toContain("load_history_page");
    expect(inFlight).toBe(5);
    await answerAll();
    await Promise.all([bg, waited]);
  });

  it("inside the Android shell no background read goes out in a minute hidden, and they run when it shows", async () => {
    window.ConductorPush = {};
    const t = new HttpTransport();
    setVisibility("hidden");
    // A poller that fires every 5 s for a minute: each tick is a new read.
    const reads = [];
    for (let i = 0; i < 12; i++) {
      reads.push(t.call("reminders_list", { sessionId: `s${i}` }, { background: true }));
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(sent).toHaveLength(0);
    setVisibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(inFlight).toBe(4);
    await answerAll();
    await Promise.all(reads);
    expect(sent).toHaveLength(12);
    expect(maxInFlight).toBe(4);
  });

  it("a read the user waits on is not held while the shell is hidden", async () => {
    window.ConductorPush = {};
    const t = new HttpTransport();
    setVisibility("hidden");
    const waited = t.call("load_history_page", { sessionId: "open", limit: 5 });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((b) => b.method)).toEqual(["load_history_page"]);
    await answerAll();
    await waited;
  });

  it("a hidden browser tab outside the shell keeps its background reads going", async () => {
    const t = new HttpTransport();
    setVisibility("hidden");
    const read = t.call("get_sub_brief", { sessionId: "s1" }, { background: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    await answerAll();
    await read;
  });

  it("a failed background read frees its slot for the next one", async () => {
    globalThis.fetch = vi.fn(async (url, init) => {
      const body = JSON.parse(init.body);
      if (String(body.params?.session_id).startsWith("bad")) return { ok: false, status: 500, headers: new Headers(), json: async () => ({ message: "boom" }) };
      return fakeFetch(url, init);
    });
    const t = new HttpTransport();
    const bad = Array.from({ length: 4 }, (_, i) => t.call("get_sub_brief", { sessionId: `bad${i}` }, { background: true }).catch((e) => e));
    const good = t.call("get_sub_brief", { sessionId: "good" }, { background: true });
    await vi.advanceTimersByTimeAsync(0);
    await Promise.all(bad);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((b) => b.params.session_id)).toContain("good");
    await answerAll();
    await good;
  });
});
