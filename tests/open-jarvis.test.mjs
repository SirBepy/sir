// @vitest-environment jsdom
// Jarvis is the home inside the Chats view: desktop and phone both get-or-spawn
// the singleton and select it there. Desktop never opens a Jarvis window of its
// own, and boot lands on Jarvis only while nothing else owns the pane.

import { describe, it, expect, vi, beforeEach } from "vitest";

let remote = false;
vi.mock("../src/shared/transport.ts", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, isRemote: () => remote };
});

const invoke = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invoke(...a) }));

let activeView = "sessions";
vi.mock("../src/shared/navigation.ts", () => ({ getActiveView: () => activeView }));

const showToast = vi.fn();
vi.mock("../src/shared/toast.ts", () => ({ showToast: (...a) => showToast(...a) }));

const selectInChats = vi.fn();
let queued = false;
vi.mock("../src/views/sessions/session-controls.ts", () => ({
  selectInChats: (...a) => selectInChats(...a),
  hasQueuedOpen: () => queued,
}));

const state = { selectedId: null, pendingNewSession: null, dashboardOpen: false };
vi.mock("../src/views/sessions/state.ts", () => ({ state }));

const { openJarvis, bootOntoJarvis } = await import("../src/views/sessions/open-jarvis.ts");

beforeEach(() => {
  remote = false;
  activeView = "sessions";
  queued = false;
  Object.assign(state, { selectedId: null, pendingNewSession: null, dashboardOpen: false });
  invoke.mockReset();
  showToast.mockReset();
  selectInChats.mockReset();
  delete window.__TAURI__;
});

describe("openJarvis", () => {
  it("on the phone, ensures the Jarvis session and opens it in the Chats view", async () => {
    remote = true;
    invoke.mockResolvedValueOnce({ session_id: "jarvis-1" });
    await openJarvis();
    expect(invoke).toHaveBeenCalledWith("ensure_jarvis_session");
    expect(selectInChats).toHaveBeenCalledWith("jarvis-1");
  });

  it("on desktop, selects Jarvis in the Chats window and never opens a window of its own", async () => {
    window.__TAURI__ = {};
    invoke.mockResolvedValueOnce({ session_id: "jarvis-1" });
    await openJarvis();
    expect(invoke).toHaveBeenCalledWith("ensure_jarvis_session");
    expect(invoke).not.toHaveBeenCalledWith("open_jarvis_window");
    expect(selectInChats).toHaveBeenCalledWith("jarvis-1");
  });

  it("a failed spawn shows a toast instead of a dead click, on either platform", async () => {
    for (const r of [true, false]) {
      remote = r;
      showToast.mockReset();
      invoke.mockRejectedValueOnce(new Error("no default account"));
      await expect(openJarvis()).rejects.toThrow("no default account");
      expect(showToast).toHaveBeenCalledWith("Couldn't open Jarvis: no default account");
    }
    expect(selectInChats).not.toHaveBeenCalled();
  });
});

describe("bootOntoJarvis", () => {
  it("lands on Jarvis when nothing was queued and the pane is free", async () => {
    invoke.mockResolvedValueOnce({ session_id: "jarvis-1" });
    await bootOntoJarvis([Promise.resolve(false), Promise.resolve(false)]);
    expect(selectInChats).toHaveBeenCalledWith("jarvis-1");
  });

  it("leaves a pending chat in place", async () => {
    invoke.mockResolvedValueOnce({ session_id: "jarvis-1" });
    await bootOntoJarvis([Promise.resolve(true), Promise.resolve(false)]);
    expect(selectInChats).not.toHaveBeenCalled();
  });

  for (const [what, take] of [
    ["a selected chat", () => { state.selectedId = "chat-7"; }],
    ["a queued open", () => { queued = true; }],
    ["a draft new chat", () => { state.pendingNewSession = { placeholderId: "p" }; }],
    ["the project page", () => { state.dashboardOpen = true; }],
    ["another screen", () => { activeView = "history"; }],
  ]) {
    it(`does not take the pane from ${what}, even when it arrives while the id loads`, async () => {
      let answer;
      invoke.mockReturnValueOnce(new Promise((r) => { answer = r; }));
      const done = bootOntoJarvis([]);
      await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith("ensure_jarvis_session"));
      take();
      answer({ session_id: "jarvis-1" });
      await done;
      expect(selectInChats).not.toHaveBeenCalled();
    });
  }

  it("a failed spawn at boot is logged, never thrown or toasted: nobody clicked", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockRejectedValueOnce(new Error("no default account"));
    await expect(bootOntoJarvis([])).resolves.toBeUndefined();
    expect(selectInChats).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("waits out a daemon link that is not up yet on a cold start", async () => {
    const waits = [];
    invoke
      .mockRejectedValueOnce("daemon client not connected")
      .mockRejectedValueOnce("daemon client not connected")
      .mockResolvedValueOnce({ session_id: "jarvis-1" });
    await bootOntoJarvis([], async (ms) => { waits.push(ms); });
    expect(waits).toEqual([250, 500]);
    expect(selectInChats).toHaveBeenCalledWith("jarvis-1");
  });

  it("stops waiting for the daemon link once something takes the pane", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockRejectedValue("daemon client not connected");
    await bootOntoJarvis([], async () => { state.selectedId = "chat-7"; });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(selectInChats).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("gives up on the daemon link after a bounded wait, and never retries any other failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockRejectedValue("daemon client not connected");
    await bootOntoJarvis([], async () => {});
    expect(invoke).toHaveBeenCalledTimes(8);
    invoke.mockReset();
    invoke.mockRejectedValue(new Error("no default account"));
    await bootOntoJarvis([], async () => {});
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(selectInChats).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("a reply without an id opens nothing", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    invoke.mockResolvedValueOnce(null);
    await bootOntoJarvis([]);
    expect(selectInChats).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});
