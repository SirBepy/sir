// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

// Phone signal blips for a second or two constantly; the strip must stay
// hidden through those and only appear once the link has been down 5s.

vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => true }));
const note = vi.fn();
vi.mock("../src/shared/link-journal.ts", () => ({ note, tunnelJournalUrl: () => "http://127.0.0.1:27185/" }));
// Only the session tests at the bottom run inside the Android shell.
let shell = false;
vi.mock("../src/shared/mobile/android-shell.ts", () => ({ isAndroidShell: () => shell }));

const conn = await import("../src/shared/connection-state.ts");
const { mountReconnectStrip } = await import("../src/shared/reconnect-strip.ts");

describe("reconnect strip delay", () => {
  let unmount = () => {};

  beforeEach(() => {
    vi.useFakeTimers();
    conn.resetConnectionState();
    note.mockClear();
    unmount = mountReconnectStrip();
  });

  afterEach(() => {
    unmount();
    vi.useRealTimers();
  });

  const strip = () => document.querySelector(".reconnect-strip");

  it("stays hidden through a drop shorter than 5s", () => {
    conn.reportRequestFailure();
    vi.advanceTimersByTime(4_500);
    expect(strip()?.hidden).toBe(true);
    conn.reportRequestSuccess();
    vi.advanceTimersByTime(2_000);
    expect(strip()?.hidden).toBe(true);
  });

  it("shows once the link has been down 5s", () => {
    conn.reportRequestFailure();
    vi.advanceTimersByTime(5_500);
    expect(strip()?.hidden).toBe(false);
    expect(strip()?.textContent).toContain("Reconnecting to your PC");
  });

  it("journals why the strip came up", () => {
    conn.reportRequestFailure();
    vi.advanceTimersByTime(5_500);
    expect(note).toHaveBeenCalledWith("strip_show", expect.stringMatching(/^Reconnecting to your PC… \d+s cause=requests$/));
  });

  it("restarts the grace period and the count when the page becomes visible again", () => {
    conn.markLiveUp();
    conn.markLiveDown();
    vi.advanceTimersByTime(6_000);
    expect(strip()?.hidden).toBe(false);
    // Hidden for a long time: the strip's own tick does not run meanwhile.
    vi.setSystemTime(Date.now() + 400_000);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(strip()?.hidden).toBe(true);
    vi.advanceTimersByTime(4_500);
    expect(strip()?.hidden).toBe(true);
    vi.advanceTimersByTime(1_000);
    expect(strip()?.hidden).toBe(false);
    expect(strip()?.textContent).toMatch(/Reconnecting to your PC… [56]s/);
  });
});

// Journal 2026-11-13/14: five of the thirteen "Reconnecting 2226s"-style strip_show
// lines were followed by strip_hide within 1-10ms of the page becoming visible.
// A tick that began counting just before the page was hidden kept its start time
// through the whole stay, so the first tick after the return saw a link "down
// for 37 minutes", showed the strip and logged it, and the resume handler hid it
// again. Nothing was drawn, but the journal read as 37-minute outages.
describe("reconnect strip after a long stay hidden", () => {
  let unmount = () => {};
  const setVisibility = (state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    conn.resetConnectionState();
    unmount = mountReconnectStrip();
  });

  afterEach(() => {
    unmount();
    setVisibility("visible");
    vi.useRealTimers();
  });

  it("never flashes the strip on return from a stay that began mid-failure", () => {
    const strip = document.querySelector(".reconnect-strip");
    const writes = [];
    const desc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "hidden");
    Object.defineProperty(strip, "hidden", {
      configurable: true,
      get() { return desc.get.call(this); },
      set(v) { writes.push(v); desc.set.call(this, v); },
    });
    // A failing request starts the strip's grace count, then the page is hidden
    // before the 5s are up.
    conn.reportRequestFailure();
    vi.advanceTimersByTime(1_500);
    setVisibility("hidden");
    vi.setSystemTime(Date.now() + 2_226_000);
    writes.length = 0;
    // The interval's own flush tick is the first listener to run on return; the
    // strip must stay hidden through it, not only after the resume handler.
    setVisibility("visible");
    expect(writes).not.toContain(false);
    expect(strip.hidden).toBe(true);
  });
});

// Bridge v2 round 9: with a `/1` session the tunnel says whether the session is
// attached, and the strip comes up only for one detached longer than 6s. The
// page's own sockets stay open across a detach, so nothing on the page looks
// wrong and the shell has to be asked anyway.
describe("reconnect strip with a phone-link session", () => {
  let unmount = () => {};
  let link;
  let asked;
  // When the PC last refused a resume (pc-1867): the tunnel reports its age as `fresh_ms`.
  let freshAt;
  const strip = () => document.querySelector(".reconnect-strip");
  const attached = () => { link = { session: "attached" }; };
  const detach = () => { link = { session: "detached", since: Date.now() }; };
  const noSession = (up) => { link = { session: "none", up, since: Date.now() }; };
  const reply = () => {
    const gone = link.since === undefined ? 0 : Date.now() - link.since;
    const up = link.session === "attached" || link.up === true;
    return {
      v: 1,
      up,
      down_ms: up ? 0 : gone,
      session: link.session,
      detached_ms: link.session === "detached" ? gone : 0,
      fresh_ms: freshAt === undefined ? null : Date.now() - freshAt,
    };
  };
  const pendingLoad = () =>
    conn.trackRequest("load_history_page", { snapshot: () => ({ phase: "waiting", fraction: null, totalBytes: null }) });
  /** Advances `ms`, returning whether the strip was ever up on the way. */
  const everShown = async (ms) => {
    let shown = false;
    for (let t = 0; t < ms; t += 100) {
      await vi.advanceTimersByTimeAsync(100);
      shown ||= !strip().hidden;
    }
    return shown;
  };
  const setVisibility = (state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    shell = true;
    asked = 0;
    freshAt = undefined;
    attached();
    globalThis.fetch = vi.fn(async () => {
      asked++;
      const body = reply();
      return { ok: true, json: async () => body };
    });
    conn.resetConnectionState();
    note.mockClear();
    unmount = mountReconnectStrip();
    conn.markLiveUp();
  });

  afterEach(() => {
    unmount();
    shell = false;
    setVisibility("visible");
    vi.useRealTimers();
  });

  it("strip_hidden_when_detached_under_6s", async () => {
    const done = pendingLoad();
    await vi.advanceTimersByTimeAsync(3_000);
    detach();
    conn.markLiveDown();
    expect(await everShown(5_900)).toBe(false);
    attached();
    conn.markLiveUp();
    done();
    expect(await everShown(8_000)).toBe(false);
    expect(note).not.toHaveBeenCalledWith("strip_show", expect.anything());
  });

  it("strip_shown_when_detached_over_6s", async () => {
    await vi.advanceTimersByTimeAsync(3_000);
    // A load parked by the detach: nothing else on the page looks wrong yet.
    const done = pendingLoad();
    detach();
    expect(await everShown(5_900)).toBe(false);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(strip().hidden).toBe(false);
    expect(strip().textContent).toMatch(/Reconnecting to your PC… [67]s/);
    expect(note).toHaveBeenCalledWith("strip_show", expect.stringContaining("cause=session"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(strip().textContent).toMatch(/Reconnecting to your PC… 1[12]s/);
    attached();
    await vi.advanceTimersByTimeAsync(1_600);
    // The parked load's clock starts over: the detach was not the PC being slow.
    expect(strip().hidden).toBe(true);
    done();
  });

  it("strip_old_rule_when_no_session", async () => {
    // A closed connection nobody is waiting on is not an outage.
    noSession(false);
    expect(await everShown(9_000)).toBe(false);
    expect(asked).toBeGreaterThan(0);
    conn.markLiveDown();
    noSession(false);
    await vi.advanceTimersByTimeAsync(4_500);
    expect(strip().hidden).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(strip().hidden).toBe(false);
    expect(note).toHaveBeenCalledWith("strip_show", expect.stringContaining("cause=tunnel"));
  });

  it("counts a detach only from the return when the app was hidden", async () => {
    await vi.advanceTimersByTimeAsync(3_000);
    detach();
    await vi.advanceTimersByTimeAsync(1_000);
    setVisibility("hidden");
    vi.setSystemTime(Date.now() + 400_000);
    setVisibility("visible");
    expect(strip().hidden).toBe(true);
    expect(await everShown(5_900)).toBe(false);
    await vi.advanceTimersByTimeAsync(1_600);
    expect(strip().hidden).toBe(false);
    expect(strip().textContent).toMatch(/Reconnecting to your PC… [678]s/);
  });

  it("keeps the strip up through one failed state read", async () => {
    await vi.advanceTimersByTimeAsync(3_000);
    detach();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(strip().hidden).toBe(false);
    globalThis.fetch.mockImplementationOnce(async () => { throw new Error("aborted"); });
    for (let t = 0; t < 3_000; t += 100) {
      await vi.advanceTimersByTimeAsync(100);
      expect(strip().hidden).toBe(false);
    }
    expect(note).not.toHaveBeenCalledWith("strip_hide", expect.anything());
  });

  it("never calls a load stalled while the session is detached", async () => {
    const stalled = conn.createStallClock();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(stalled()).toBe(false);
    detach();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(stalled()).toBe(false);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(stalled()).toBe(false);
  });

  // A refused resume (the app hid longer than the PC keeps a session) resets every socket:
  // the global stream drops, requests fail, a load is parked. The new session is up within a
  // second and the page starts over; the user is told nothing.
  const resetSockets = () => {
    conn.markLiveDown();
    conn.reportRequestFailure();
  };

  it("refused_resume_is_a_quiet_fresh_start", async () => {
    const done = pendingLoad();
    await vi.advanceTimersByTimeAsync(3_000);
    resetSockets();
    freshAt = Date.now();
    expect(await everShown(14_000)).toBe(false);
    expect(note).not.toHaveBeenCalledWith("strip_show", expect.anything());
    expect(conn.linkSnapshot().kind).toBe("ok");
    conn.markLiveUp();
    conn.reportRequestSuccess();
    done();
    expect(await everShown(4_000)).toBe(false);
  });

  it("the same reset without a refused resume does show the strip", async () => {
    pendingLoad();
    await vi.advanceTimersByTimeAsync(3_000);
    resetSockets();
    expect(await everShown(14_000)).toBe(true);
  });

  it("a PC that stays unreachable shows the strip once the quiet window is over", async () => {
    await vi.advanceTimersByTimeAsync(3_000);
    resetSockets();
    freshAt = Date.now();
    expect(await everShown(14_000)).toBe(false);
    // The tunnel stays up and attached (a PC whose daemon is dead answers nothing): past the
    // quiet window the ordinary rules apply, and requests that keep failing show the strip.
    expect(await everShown(30_000)).toBe(true);
    expect(note).toHaveBeenCalledWith("strip_show", expect.stringContaining("cause=stream+requests"));
  });

  it("a PC whose tunnel goes down right after a fresh start shows the strip", async () => {
    await vi.advanceTimersByTimeAsync(3_000);
    resetSockets();
    freshAt = Date.now();
    expect(await everShown(2_000)).toBe(false);
    noSession(false);
    expect(await everShown(8_000)).toBe(true);
    expect(note).toHaveBeenCalledWith("strip_show", expect.stringContaining("cause=tunnel"));
  });

  it("a fresh start restarts the clocks of a request that was already waiting", async () => {
    pendingLoad();
    await vi.advanceTimersByTimeAsync(9_000);
    freshAt = Date.now();
    // Read once while the quiet window is open, then past it with the request re-sent.
    await vi.advanceTimersByTimeAsync(1_500);
    expect(conn.linkSnapshot().kind).toBe("ok");
    await vi.advanceTimersByTimeAsync(15_000);
    // 25.5 s after the request began, 16.5 s minus the poll delay after the fresh start:
    // without the restart the age would be the whole 25.5 s.
    const snap = conn.linkSnapshot();
    expect(snap.kind).toBe("slow");
    expect(snap.elapsedMs).toBeLessThan(20_000);
  });
});
