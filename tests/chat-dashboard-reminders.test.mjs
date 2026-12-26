// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/reminder-model.ts
// asserts: src/views/sessions/chat-dashboard/reminder-source.ts
// asserts: src/views/sessions/chat-dashboard/feed-reminder.ts
// The reminder cards' Feed side (PLAN-topic-cards.md round 13): which of the daemon's reminders become cards, what a card says,
// and how Done and Snooze go to the daemon and come back through undo.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
const toastMock = vi.fn(() => () => {});
vi.mock("../src/shared/toast.ts", () => ({ showToast: (...a) => toastMock(...a) }));

const { remindersOf, reminderCandidates, reminderKey, REMINDER_TITLE_MAX } = await import("../src/shared/chat/dashboard/reminder-model.ts");
const { feedStateOf } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { topicKeyOf } = await import("../src/shared/chat/dashboard/topic-keys.ts");
const { ReminderSource } = await import("../src/views/sessions/chat-dashboard/reminder-source.ts");
const { reminderHtml } = await import("../src/views/sessions/chat-dashboard/feed-reminder.ts");

const item = (over = {}) => ({ id: "rem-1", text: "Send Bruno the estimate", topic: "", due_ms: 1_000_000, fired_ms: 1_000_500, state: "fired", ...over });

describe("remindersOf", () => {
  it("keeps the showing and the cleared ones and drops anything unreadable", () => {
    const answer = { ok: true, reminders: [item(), item({ id: "rem-2", state: "done" }), item({ id: "rem-3", state: "pending" }), { id: "" }, null, { id: "rem-4", state: "fired" }] };
    expect(remindersOf(answer).map((r) => [r.id, r.state])).toEqual([["rem-1", "fired"], ["rem-2", "done"], ["rem-4", "fired"]]);
    expect(remindersOf(answer)[2]).toMatchObject({ text: "", topic: "", due_ms: 0, fired_ms: 0 });
  });

  it("reads a refusal or a missing list as no reminders", () => {
    expect([remindersOf({ ok: false, error: "x" }), remindersOf(null), remindersOf("x")]).toEqual([[], [], []]);
  });
});

describe("reminderCandidates", () => {
  const cards = (items, chat = "chat-a") => reminderCandidates({ items }, chat, 1_000_000);

  it("a showing reminder is its own quiet card titled by its text, with no question to answer", () => {
    const [c] = cards([item()]);
    expect(c.key).toBe("reminder:rem-1:1000500");
    expect(c.verdict).toBe("Send Bruno the estimate");
    expect(c.topicKind).toBe("reminder");
    expect(c.reminder).toEqual({ id: "rem-1", due: 1_000_000, done: false });
    expect(c.cleared).toBeNull();
    expect(c.asks).toBeUndefined();
    const live = feedStateOf([c], undefined).live;
    expect(live.map((r) => r.key)).toEqual(["reminder:rem-1:1000500"]);
    expect(live[0].reminder?.id).toBe("rem-1");
    expect(live[0].topicKind).toBe("reminder");
  });

  it("a long text sits under a plain title, and the topic and the due time are told", () => {
    const long = "x".repeat(REMINDER_TITLE_MAX + 5);
    const [c] = cards([item({ text: long, topic: "the invoice" })]);
    expect(c.verdict).toBe("Reminder");
    expect(c.text.split("\n")[0]).toBe(long);
    expect(c.text).toContain("About the invoice.");
    expect(c.text).toMatch(/Set for .+\d/);
  });

  it("two reminders are two cards, never one topic", () => {
    const [a, b] = cards([item(), item({ id: "rem-2", text: "Renew the domain" })]);
    expect(topicKeyOf(a)).not.toBe(topicKeyOf(b));
    expect(feedStateOf([a, b], undefined).live).toHaveLength(2);
  });

  it("a snoozed reminder that shows again is a new card, so the marks the snooze wrote never hide it", () => {
    const first = item({ fired_ms: 10 });
    const again = item({ fired_ms: 99 });
    expect(reminderKey(first)).not.toBe(reminderKey(again));
    const [old] = cards([first]);
    const [fresh] = cards([again]);
    const state = feedStateOf([fresh], { dismissed: new Set([old.key]), restored: new Set() });
    expect(state.live.map((r) => r.key)).toEqual([fresh.key]);
  });

  it("a cleared reminder is a History line that reads Done, even with no marks", () => {
    const [c] = cards([item({ state: "done" })]);
    expect(c.reminder.done).toBe(true);
    const state = feedStateOf([c], undefined);
    expect(state.live).toEqual([]);
    expect(state.hidden.map((r) => [r.key, r.reason])).toEqual([[c.key, "Done"]]);
  });

  it("nothing without a chat or a list", () => {
    expect(reminderCandidates(undefined, "chat-a")).toEqual([]);
    expect(reminderCandidates({ items: [item()] }, null)).toEqual([]);
  });
});

describe("reminderHtml", () => {
  const row = (over = {}) => ({ reminder: { id: "rem-1", due: 1, done: false }, reason: null, ...over });

  it("draws Done and Snooze on a showing card", () => {
    const html = reminderHtml(row());
    expect(html).toContain('data-act="fd-rem-done"');
    expect(html).toContain('data-act="fd-rem-snooze"');
  });

  it("a cleared card, a History line and a row with no reminder have none", () => {
    expect(reminderHtml(row({ reminder: { id: "rem-1", due: 1, done: true } }))).toBe("");
    expect(reminderHtml(row({ reason: "Done" }))).toBe("");
    expect(reminderHtml({ reason: null })).toBe("");
  });
});

describe("ReminderSource", () => {
  const listing = (items) => ({ ok: true, reminders: items });
  let server;
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    toastMock.mockClear();
    server = { items: [item()], ok: true };
    invokeMock.mockImplementation(async (m) => {
      if (m === "reminders_list") return listing(server.items);
      return server.ok ? { ok: true } : { ok: false, error: "nothing to undo" };
    });
  });
  afterEach(() => vi.useRealTimers());

  const make = () => {
    const deps = { sessionId: () => "chat-a", schedule: vi.fn(), unsent: vi.fn() };
    const src = new ReminderSource(deps);
    src.ensure();
    return { src, deps };
  };
  const calls = (m) => invokeMock.mock.calls.filter((c) => c[0] === m);
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("reads the shown chat's reminders and the Feed derives from them", async () => {
    const { src, deps } = make();
    await settle();
    expect(calls("reminders_list")).toEqual([["reminders_list", { sessionId: "chat-a" }, { background: true }]]);
    expect(src.side().items.map((r) => r.id)).toEqual(["rem-1"]);
    expect(deps.schedule).toHaveBeenCalled();
    src.dispose();
  });

  it("Done shows at once, is sent, and keeps the cleared item for History", async () => {
    const { src } = make();
    await settle();
    src.act("done", "rem-1", "reminder:rem-1:1000500");
    expect(src.side().items[0].state).toBe("done");
    await settle();
    expect(calls("reminder_done")).toEqual([["reminder_done", { id: "rem-1", sessionId: "chat-a" }]]);
    src.dispose();
  });

  it("Snooze takes the card out until it is due again, and undo puts it back and tells the daemon", async () => {
    const { src } = make();
    await settle();
    const held = src.act("snooze", "rem-1", "reminder:rem-1:1000500");
    expect(src.side().items).toEqual([]);
    await settle();
    expect(calls("reminder_snooze")).toEqual([["reminder_snooze", { id: "rem-1", sessionId: "chat-a" }]]);
    expect(held.undo()).toBe(true);
    expect(src.side().items.map((r) => [r.id, r.state])).toEqual([["rem-1", "fired"]]);
    await settle();
    expect(calls("reminder_undo")).toEqual([["reminder_undo", { id: "rem-1", sessionId: "chat-a" }]]);
    src.dispose();
  });

  it("Done then undo puts the card back as showing, and the undo is sent after the done, never before", async () => {
    const { src } = make();
    await settle();
    const order = [];
    invokeMock.mockImplementation(async (m) => {
      if (m === "reminders_list") return listing(server.items);
      if (m === "reminder_done") await new Promise((r) => setTimeout(r, 50));
      order.push(m);
      return { ok: true };
    });
    const held = src.act("done", "rem-1", "k");
    expect(held.undo()).toBe(true);
    expect(src.side().items[0].state).toBe("fired");
    await vi.advanceTimersByTimeAsync(100);
    expect(order).toEqual(["reminder_done", "reminder_undo"]);
    src.dispose();
  });

  it("a refused Done brings the card back with a word", async () => {
    const { src, deps } = make();
    await settle();
    server.ok = false;
    src.act("done", "rem-1", "reminder:rem-1:1000500");
    await settle();
    expect(deps.unsent).toHaveBeenCalledWith("reminder:rem-1:1000500");
    expect(src.side().items[0].state).toBe("fired");
    expect(toastMock.mock.calls[0][0]).toContain("nothing to undo");
    src.dispose();
  });

  it("a failed link brings the card back and an undo of it sends nothing", async () => {
    const { src, deps } = make();
    await settle();
    invokeMock.mockImplementation(async (m) => { if (m === "reminders_list") return listing(server.items); throw new Error("link"); });
    const held = src.act("snooze", "rem-1", "k");
    await settle();
    expect(deps.unsent).toHaveBeenCalledWith("k");
    expect(src.side().items).toHaveLength(1);
    held.undo();
    await settle();
    expect(calls("reminder_undo")).toEqual([]);
    src.dispose();
  });

  it("a read that started before Joe's action never writes over it", async () => {
    const { src } = make();
    await settle();
    let release;
    invokeMock.mockImplementation((m) => (m === "reminders_list" ? new Promise((r) => { release = () => r(listing([item()])); }) : Promise.resolve({ ok: true })));
    // The timer's next read: a derive alone reads nothing.
    src.ensure();
    expect(release).toBeUndefined();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(release).toBeTypeOf("function");
    src.act("snooze", "rem-1", "k");
    release();
    await settle();
    expect(src.side().items).toEqual([]);
    src.dispose();
  });

  it("another chat starts from nothing", async () => {
    let sid = "chat-a";
    const src = new ReminderSource({ sessionId: () => sid, schedule: vi.fn(), unsent: vi.fn() });
    src.ensure();
    await settle();
    expect(src.side().items).toHaveLength(1);
    server.items = [];
    sid = "chat-b";
    src.ensure();
    expect(src.side().items).toEqual([]);
    src.dispose();
  });

  it("a chat switch while the old chat's read is in flight reads the new chat when it ends", async () => {
    let sid = "chat-a";
    const release = [];
    invokeMock.mockImplementation((m, args) => (m === "reminders_list"
      ? new Promise((r) => { release.push(() => r(listing(args.sessionId === "chat-a" ? [item()] : []))); })
      : Promise.resolve({ ok: true })));
    const src = new ReminderSource({ sessionId: () => sid, schedule: vi.fn(), unsent: vi.fn() });
    src.ensure();
    sid = "chat-b";
    src.ensure();
    expect(calls("reminders_list")).toHaveLength(1);
    release[0]();
    await settle();
    expect(calls("reminders_list").map((c) => c[1].sessionId)).toEqual(["chat-a", "chat-b"]);
    src.dispose();
  });
});
