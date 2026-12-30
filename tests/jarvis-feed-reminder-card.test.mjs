// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/jarvis-feed.ts, src/views/sessions/chat-dashboard/reminder-source.ts, src/views/sessions/chat-dashboard/feed-card-clearing.ts

// A reminder another project's chat set is a Feed card on the Jarvis chat with Done and Snooze (Joe, 2026-12-29: do everything
// from the Jarvis home screen). The reminder lives in that project's chat, so Done, Snooze and undo name the writing chat,
// never the Jarvis chat whose Feed draws the card.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
vi.mock("../src/shared/toast.ts", () => ({ showToast: () => () => {} }));

const { askCandidate } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");
const { feedStateOf } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { ReminderSource } = await import("../src/views/sessions/chat-dashboard/reminder-source.ts");
const { reminderHtml } = await import("../src/views/sessions/chat-dashboard/feed-reminder.ts");

const ask = (over = {}) => ({
  id: "zng-chat/reminder:rem-9:1000500", chatId: "zng-chat", projectId: "zng", kind: "reminder", title: "Send Bruno the estimate",
  text: "Send Bruno the estimate", ageMs: 1, rank: 1, at: 1_000_500, sourceId: "rem-9", cwd: "C:/zng", projectName: "zng", machineId: null, openId: "zng-main", ...over,
});

describe("another project's fired reminder on the Jarvis Feed", () => {
  it("is a reminder card that names the chat holding it and draws Done and Snooze", () => {
    const c = askCandidate(ask());
    expect(c.reminder).toEqual({ id: "rem-9", due: 0, done: false, chatId: "zng-chat" });
    const [row] = feedStateOf([c], undefined).live;
    expect(row.reminder?.chatId).toBe("zng-chat");
    const html = reminderHtml(row);
    expect(html).toContain('data-act="fd-rem-done"');
    expect(html).toContain('data-act="fd-rem-snooze"');
  });

  it("with no id to act on it stays a plain card", () => {
    expect(askCandidate(ask({ sourceId: "" })).reminder).toBeUndefined();
  });
});

describe("Done, Snooze and undo on it reach the writing chat's reminder", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (m) => (m === "reminders_list" ? { ok: true, reminders: [] } : { ok: true }));
  });
  afterEach(() => vi.useRealTimers());

  const calls = (m) => invokeMock.mock.calls.filter((c) => c[0] === m);

  it("Done names the writing chat, not the shown one", async () => {
    const src = new ReminderSource({ sessionId: () => "jarvis-chat", schedule: vi.fn(), unsent: vi.fn() });
    src.ensure();
    src.act("done", "rem-9", "ask:zng-chat/reminder:rem-9:1000500", "zng-chat");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls("reminder_done")).toEqual([["reminder_done", { id: "rem-9", sessionId: "zng-chat" }]]);
    src.dispose();
  });

  it("Snooze and its undo name the writing chat too", async () => {
    const src = new ReminderSource({ sessionId: () => "jarvis-chat", schedule: vi.fn(), unsent: vi.fn() });
    src.ensure();
    const held = src.act("snooze", "rem-9", "k", "zng-chat");
    await vi.advanceTimersByTimeAsync(0);
    held.undo();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls("reminder_snooze")).toEqual([["reminder_snooze", { id: "rem-9", sessionId: "zng-chat" }]]);
    expect(calls("reminder_undo")).toEqual([["reminder_undo", { id: "rem-9", sessionId: "zng-chat" }]]);
    src.dispose();
  });

  it("with no chat named it acts on the shown chat's own reminder, as before", async () => {
    const src = new ReminderSource({ sessionId: () => "chat-a", schedule: vi.fn(), unsent: vi.fn() });
    src.ensure();
    src.act("done", "rem-1", "k");
    await vi.advanceTimersByTimeAsync(0);
    expect(calls("reminder_done")).toEqual([["reminder_done", { id: "rem-1", sessionId: "chat-a" }]]);
    src.dispose();
  });
});
