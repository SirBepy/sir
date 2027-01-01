// asserts: src/shared/chat/status-line.ts, src/views/sessions/chat-dashboard/chat-sheet-gate.ts, src/views/sessions/chat-dashboard/status-icon.ts, src/views/sessions/chat-dashboard/status-tip.ts
// @vitest-environment jsdom
import { describe, it, expect } from "vitest";

const { statusLine } = await import("../src/shared/chat/status-line.ts");
const { chatSheetOn, readChatSheet } = await import("../src/views/sessions/chat-dashboard/chat-sheet-gate.ts");
const { tipRows, tipLabel, midTruncate } = await import("../src/views/sessions/chat-dashboard/status-tip.ts");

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
  it("needs a desktop dashboard in a local window or the phone's pages, and no setting", () => {
    expect(chatSheetOn("desktop", false)).toBe(true);
    expect(chatSheetOn(null, false)).toBe(false);
    expect(chatSheetOn("desktop", true)).toBe(false);
  });
  it("is on for the phone's pages, which only ever draw in a remote window", () => {
    expect(chatSheetOn("pages", true)).toBe(true);
    expect(chatSheetOn(null, true)).toBe(false);
  });
  it("has no sub exception: a sub's dashboard opens its chat through the same icon (pc-2054)", () => {
    expect(chatSheetOn.length).toBeLessThanOrEqual(2);
    expect(chatSheetOn("desktop", false)).toBe(true);
    expect(chatSheetOn("pages", true)).toBe(true);
  });
});

describe("status icon tip rows", () => {
  const busy = { busy: true, startedAt: 1000, activity: null, activityIdle: false, detail: null, silent: false, background: false };
  const PATH = "C:/Users/tecno/Desktop/Projects/claude_conductor/src/views/sessions/chat-dashboard/status-icon.ts";
  it("a running call is the action, the clock and the full target apart", () => {
    const r = tipRows({ ...busy, activity: "Reading status-icon.ts", detail: { tool: "Read", text: PATH } }, null, 43_000);
    expect(r).toMatchObject({ kind: "tool", action: "Reading a file", time: "0:42", full: PATH, note: "" });
    expect(r.target.length).toBeLessThanOrEqual(40);
    expect(r.target.endsWith("status-icon.ts")).toBe(true);
    expect(r.target).toContain("…");
  });
  it("a command names itself as one", () => {
    const r = tipRows({ ...busy, activity: "Running: rg", detail: { tool: "PowerShell", text: "rg -n prompt-card src" } }, null, 43_000);
    expect(r).toMatchObject({ kind: "tool", action: "Running a command", target: "rg -n prompt-card src", time: "0:42" });
  });
  it("thinking only says so plainly, with no target", () => {
    const r = tipRows(busy, null, 43_000);
    expect(r).toMatchObject({ kind: "thinking", action: "Thinking", target: "", time: "0:42", note: "No file or command, Claude is only thinking" });
  });
  it("between calls it is thinking about the call that returned", () => {
    const r = tipRows({ ...busy, activity: "Reading a.ts", activityIdle: true, detail: { tool: "Read", text: "a.ts" } }, null, 43_000);
    expect(r).toMatchObject({ kind: "thinking", target: "", note: "Finished with the file, now thinking it over" });
  });
  it("a sentence of its own stays the action, a silent session says it is not responding, a background wait is not work", () => {
    expect(tipRows({ ...busy, activity: "Waiting for your answer…" }, null, 2000)).toMatchObject({ kind: "label", action: "Waiting for your answer…", target: "", note: "Nothing to open for this step" });
    expect(tipRows({ ...busy, silent: true }, null, 2000)).toMatchObject({ kind: "silent", action: "Not responding" });
    expect(tipRows({ ...busy, background: true }, null, 2000)).toMatchObject({ kind: "background", action: "Waiting" });
  });
  it("a call with no argument says so instead of leaving the row empty", () => {
    const r = tipRows({ ...busy, activity: "Cc Conductor…", detail: { tool: "Cc Conductor", text: null } }, null, 2000);
    expect(r).toMatchObject({ kind: "tool", action: "Cc Conductor", target: "", note: "No file or command for this call" });
  });
  it("rests on Idle with no clock", () => {
    const idle = { busy: false, startedAt: 0, activity: null, activityIdle: false, detail: null, silent: false, background: false };
    expect(tipRows(idle, null, 0)).toMatchObject({ kind: "idle", action: "Idle", time: "", note: "Nothing is running" });
    expect(tipRows(idle, Date.now(), 0).note).toMatch(/^Since /);
  });
  it("never says click to open, and the screen reader line is the rows in order", () => {
    const r = tipRows({ ...busy, activity: "x", detail: { tool: "Read", text: "a.ts" } }, null, 43_000);
    expect(tipLabel(r)).toBe("Reading a file, 0:42, a.ts");
    expect(JSON.stringify(r)).not.toMatch(/click/i);
  });
  it("cuts the middle and keeps the end", () => {
    expect(midTruncate("short.ts")).toBe("short.ts");
    const cut = midTruncate("a".repeat(30) + "/" + "b".repeat(30) + "/name.ts", 40);
    expect(cut).toHaveLength(40);
    expect(cut.endsWith("/name.ts")).toBe(true);
  });
});
