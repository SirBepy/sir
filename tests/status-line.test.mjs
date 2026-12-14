// asserts: src/shared/chat/status-line.ts, src/views/sessions/chat-dashboard/chat-sheet-gate.ts, src/views/sessions/chat-dashboard/status-icon.ts
// @vitest-environment jsdom
import { describe, it, expect } from "vitest";

const { statusLine } = await import("../src/shared/chat/status-line.ts");
const { chatSheetOn, readChatSheet } = await import("../src/views/sessions/chat-dashboard/chat-sheet-gate.ts");
const { tipText } = await import("../src/views/sessions/chat-dashboard/status-icon.ts");

const base = {
  busy: true, frozen: false, idleOnBackground: false, silent: false, dash: true,
  activity: null, activityIdle: false, todoActivity: null, progressN: null, progressM: 0,
};

describe("statusLine", () => {
  it("says the running call, and 'thinking' once the call returned", () => {
    expect(statusLine({ ...base, activity: "Reading a.ts" })).toBe("Reading a.ts");
    expect(statusLine({ ...base, activity: "Reading a.ts", activityIdle: true })).toBe("Reading a.ts - thinking…");
  });
  it("says Thinking, then Not responding after the silence budget", () => {
    expect(statusLine(base)).toBe("Thinking…");
    expect(statusLine({ ...base, silent: true })).toBe("Not responding - no output from the session");
  });
  it("a turn that only waits on a background task is idle", () => {
    expect(statusLine({ ...base, idleOnBackground: true, silent: true, activity: "Bash" })).toBe("Idle - waiting on a background task");
  });
  it("held-only (not busy) is Waiting to send, or Frozen", () => {
    expect(statusLine({ ...base, busy: false, activity: "Bash" })).toBe("Waiting to send");
    expect(statusLine({ ...base, busy: false, frozen: true })).toBe("Frozen - will send once unfrozen");
  });
  it("outside the dashboard the plan step and todo win over the call", () => {
    expect(statusLine({ ...base, dash: false, progressN: 2, progressM: 5, activity: "Bash" })).toBe("Step 2 of 5");
    expect(statusLine({ ...base, dash: false, todoActivity: "Writing tests", progressN: 2, progressM: 5 })).toBe("Writing tests");
    expect(statusLine({ ...base, dash: true, progressN: 2, progressM: 5, activity: "Bash" })).toBe("Bash");
  });
});

describe("chatSheetOn", () => {
  it("needs a desktop dashboard in a local window or the phone's pages, a non-sub, and no setting", () => {
    expect(chatSheetOn("desktop", false, false)).toBe(true);
    expect(chatSheetOn("desktop", true, false)).toBe(false);
    expect(chatSheetOn(null, false, false)).toBe(false);
    expect(chatSheetOn("desktop", false, true)).toBe(false);
  });
  it("is on for the phone's pages, which only ever draw in a remote window", () => {
    expect(chatSheetOn("pages", false, true)).toBe(true);
    expect(chatSheetOn("pages", true, true)).toBe(false);
    expect(chatSheetOn(null, false, true)).toBe(false);
  });
});

describe("status icon tip", () => {
  it("repeats the status line with the elapsed time and the open hint", () => {
    const tip = tipText({ busy: true, text: "Reading a.ts", startedAt: 1000 }, null, 43_000);
    expect(tip).toBe("Reading a.ts · 0:42 · click to open the chat");
  });
  it("rests on Idle since the time", () => {
    expect(tipText({ busy: false, text: "", startedAt: 0 }, null, 0)).toBe("Idle · click to open the chat");
    expect(tipText({ busy: false, text: "", startedAt: 0 }, Date.now(), 0)).toMatch(/^Idle since .+ · click to open the chat$/);
  });
});
