// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/jarvis-feed.ts, src/shared/chat/dashboard/dashboard-feed.ts, src/views/sessions/chat-dashboard/project-feeds.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts

// A message that says "the draft is ready" carries that draft as a tab on the same Feed card (Joe, 2026-12-30: "here's the draft that's
// ready for Lenar. And I don't see the draft... they should be together, so if I dismiss one, both get dismissed"). On the Jarvis Feed the
// pair lives in two places: the note (a Jarvis sub's answer, or a project chat's own message) and the draft, which sits in the store of
// the project the sub wrote it in. Fixtures are the Lenar reply of 2026-12-30: sub "lenar-earnin-reply" of Jarvis, running in zng.

import { describe, it, expect, beforeEach, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";
import { toolUseEvent, userEvent } from "./helpers/chat-events.mjs";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock("../src/shared/ipc.ts", () => ({ invoke: invokeMock }));

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { sessionEvents } = await import("../src/shared/chat/event-store.ts");
const { setSettings } = await import("../src/shared/state.ts");
const { setFeedApi } = await import("../src/views/sessions/chat-dashboard/feed-api.ts");
const { ChatDashboard } = await import("../src/views/sessions/chat-dashboard/chat-dashboard.ts");
const { ProjectFeeds } = await import("../src/views/sessions/chat-dashboard/project-feeds.ts");
const { state } = await import("../src/views/sessions/state.ts");
const { thinkingBarHtml } = await import("../src/views/sessions/session-thinking-bar.ts");
const { feedCandidates, deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { withJarvisAsks, askCandidate } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");
const { buildTopics } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { drawnState } = await import("../src/shared/chat/dashboard/topic-feed.ts");

const JARVIS = "jarvis-chat";
const ZNG = "zng-main";
const SUB = "sub-lenar";
const NOW = Date.now();
const wording = (recipient, body) => ({ recipient, handle_n: 1, current: 1, versions: [{ n: 1, body, author: "ai", note: "", created_at: "" }], person: null, platform: "Slack", sent: false, target: null });
const draft = (over = {}) => ({
  id: "d1", topic: "Reply to Lenar", brief: "", receipts: [], state: "needs-you", origin_session_id: SUB, origin_label: "lenar-earnin-reply", origin_main_session_id: JARVIS,
  turn: 4, created_at: new Date(NOW - 60_000).toISOString(), updated_at: new Date(NOW - 30_000).toISOString(), seen_by_origin: true, variants: [wording("Lenar", "Zirtue is fixed.")], ...over,
});
const answerCard = (over = {}) => ({
  id: "ans-1", ts: NOW - 20_000, parent_id: JARVIS, kind: "answer", sub_id: SUB, sub_name: "lenar-earnin-reply", verdict: "Yes, reply; draft ready",
  text: "Reply to Lenar: placeholder text waits on Airion. Draft in Drafts; no todo needed.", turn: 4, ...over,
});
/** The queue's draft item for the Jarvis sub's draft: it names Jarvis as the chat that shows it, zng as the project. */
const queueItem = (over = {}) => ({
  id: `${JARVIS}/draft:d1`, chat_id: JARVIS, project_id: "zng", kind: "draft", title: "Reply to Lenar", text: "Lenar", age_ms: 30_000,
  at_ms: NOW - 30_000, source: { source: "draft", id: "d1" }, rank: 1, ...over,
});
const jarvisAsk = (over = {}) => ({
  id: `${JARVIS}/draft:d1`, chatId: JARVIS, projectId: "zng", kind: "draft", title: "Reply to Lenar", text: "Lenar", ageMs: 30_000, rank: 1, at: NOW - 30_000,
  sourceId: "d1", cwd: "C:/zng", projectName: "zng", machineId: null, openId: ZNG, storeChat: ZNG, ...over,
});
const side = (asks) => ({ asks, projects: [], faces: {}, look: "p1" });

describe("the Jarvis Feed's draft of a Jarvis sub that ran in another project", () => {
  it("is a draft card although the queue names Jarvis as the chat holding it, once Jarvis's own store is read and does not hold it", () => {
    const own = { drafts: [], ids: [], sessionId: JARVIS };
    const asks = (store) => withJarvisAsks([], side([jarvisAsk()]), JARVIS, undefined, undefined, undefined, store).filter((c) => c.kind === "draft");
    const [card] = asks(true);
    expect(card.draftId).toBe("d1");
    // The card's edits, Send and Copy go to the project's store, never Jarvis's.
    expect(card.ask.storeChat).toBe(ZNG);
    expect(card.ask.chatId).toBe(JARVIS);
    // Before the store is read nothing is guessed: Jarvis's own project drafts would show twice.
    expect(asks(false)).toHaveLength(0);
    expect(own.drafts).toHaveLength(0);
  });

  it("never doubles a draft that Jarvis's own store already lists", () => {
    const own = [{ key: "draft:d1|Lenar", kind: "draft", draftId: "d1", tone: "primary", verdict: "x", text: "x", at: 1, order: -1, turn: null, writer: { id: null, name: "this chat", own: true }, live: false, contextKey: null, cleared: null }];
    const out = withJarvisAsks(own, side([jarvisAsk()]), JARVIS, undefined, undefined, undefined, true);
    expect(out.filter((c) => c.draftId === "d1")).toHaveLength(1);
  });

  it("is one card with the sub's answer: the draft leads, the answer is its Note tab, and one dismiss takes both", () => {
    const input = {
      messages: [], plans: [], sessionId: JARVIS, now: NOW, busy: false, subCards: [answerCard()], jarvis: side([jarvisAsk()]),
      draftStore: { drafts: [], ids: [], sessionId: JARVIS }, foreignDrafts: [draft()],
    };
    const cands = feedCandidates({ input, lastJoe: -1 });
    const note = cands.find((c) => c.kind === "answer");
    expect(note?.joinsDraft).toBe("d1");
    const { feed } = buildTopics(cands);
    expect(feed.map((c) => c.key)).toEqual(["draft:d1"]);
    expect(feed[0].head.kind).toBe("draft");
    expect(feed[0].members).toHaveLength(2);
    // Dismissing the card writes every member's key: the draft ask and the answer go together, and come back together.
    const d = deriveDashboard(input);
    const row = drawnState([...d.left, ...d.right].find((z) => z.id === "feed").state).live.find((r) => r.kind === "draft");
    expect(row.memberKeys).toHaveLength(2);
    expect(row.memberKeys).toEqual(expect.arrayContaining([note.key, "ask:" + jarvisAsk().id]));
  });

  it("leaves the answer alone when the draft is another turn's or another sub's", () => {
    for (const d of [draft({ turn: 3 }), draft({ origin_session_id: "sub-other" })]) {
      const input = { messages: [], plans: [], sessionId: JARVIS, now: NOW, busy: false, subCards: [answerCard()], jarvis: side([jarvisAsk()]), draftStore: { drafts: [], ids: [], sessionId: JARVIS }, foreignDrafts: [d] };
      expect(feedCandidates({ input, lastJoe: -1 }).find((c) => c.kind === "answer").joinsDraft).toBeUndefined();
    }
  });
});

describe("a project chat's own note and its same-turn draft on the Jarvis Feed", () => {
  const T0 = NOW - 120_000;
  const result = (id, obj) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: JSON.stringify(obj) }, is_error: false, timestamp: 0 });
  const transcript = () => [
    userEvent("reply to Lenar", T0 - 1000),
    toolUseEvent("mcp__cc_conductor__write_draft", { action: "add", topic: "Reply to Lenar", recipient: "Lenar", body: "Zirtue is fixed." }, "w1", T0),
    result("w1", { ok: true, draft: { id: "d1", topic: "Reply to Lenar", variants: [{ recipient: "Lenar", current: 1 }], turn: 4 } }),
    toolUseEvent("mcp__cc_conductor__send_message", { kind: "answer", verdict: "Draft ready", text: "The reply for Lenar is ready." }, "n1", T0 + 10),
    result("n1", { ok: true, message: 1, turn: 4 }),
    toolUseEvent("mcp__cc_conductor__report_turn_status", { status: "done" }, "s1", T0 + 20),
    result("s1", { ok: true }),
  ];
  const zngDraft = draft({ origin_session_id: ZNG, origin_main_session_id: null, turn: 4 });

  beforeEach(() => {
    document.body.innerHTML = "";
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd, args) => (cmd === "list_message_drafts" ? Promise.resolve({ drafts: args.sessionId === ZNG ? [zngDraft] : [] }) : Promise.resolve(undefined)));
    vi.spyOn(sessionEvents, "loadInitial").mockImplementation(async () => transcript());
    vi.spyOn(sessionEvents, "events").mockImplementation(() => transcript());
    vi.spyOn(sessionEvents, "subscribe").mockImplementation(() => () => {});
    setFeedApi({ load: async () => ({ dismissed: {}, restored: {}, gone: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, recaps: [] }) });
  });

  it("joins the note to the draft inside the project's own derive, because that derive reads the project's store (red before: it read none)", async () => {
    const feeds = new ProjectFeeds(ChatRenderer, () => {});
    const listed = [{ key: ZNG, projectId: "zng", name: "zng", cwd: "C:/zng", machineId: null, openId: ZNG, chats: [] }];
    feeds.sync(listed, JARVIS, NOW);
    await vi.waitFor(() => expect(feeds.loading()).toBe(false));
    const rows = feeds.sync(listed, JARVIS, NOW)[0].rows;
    const note = rows.find((c) => c.verdict === "Draft ready");
    expect(note?.joinsDraft).toBe("d1");
    expect(invokeMock.mock.calls.some(([cmd, a]) => cmd === "list_message_drafts" && a.sessionId === ZNG)).toBe(true);
    // With the project's draft ask (the queue's), the two are one card.
    const jarvis = side([jarvisAsk({ chatId: ZNG })]);
    const all = withJarvisAsks([], jarvis, JARVIS, feeds.sync(listed, JARVIS, NOW), undefined, undefined, true);
    const { feed } = buildTopics(all);
    expect(feed.filter((c) => c.key === "draft:d1")).toHaveLength(1);
    expect(feed.find((c) => c.key === "draft:d1").members).toHaveLength(2);
    feeds.dispose();
  });

  it("reads the store again when a draft changes, so a copy takes the note with it", async () => {
    const feeds = new ProjectFeeds(ChatRenderer, () => {});
    const listed = [{ key: ZNG, projectId: "zng", name: "zng", cwd: "C:/zng", machineId: null, openId: ZNG, chats: [] }];
    feeds.sync(listed, JARVIS, NOW);
    await vi.waitFor(() => expect(feeds.loading()).toBe(false));
    expect(feeds.sync(listed, JARVIS, NOW)[0].rows.some((c) => c.verdict === "Draft ready")).toBe(true);
    const copied = { ...zngDraft, state: "copied", variants: [{ ...zngDraft.variants[0], sent: true }] };
    invokeMock.mockImplementation((cmd) => (cmd === "list_message_drafts" ? Promise.resolve({ drafts: [copied] }) : Promise.resolve(undefined)));
    feeds.refreshDrafts();
    await vi.waitFor(() => expect(feeds.sync(listed, JARVIS, NOW)[0].rows.some((c) => c.verdict === "Draft ready")).toBe(false));
    feeds.dispose();
  });
});

describe("the Lenar row on the Jarvis dashboard", () => {
  beforeEach(() => {
    // The describe above stubs the event store with a transcript of its own.
    vi.restoreAllMocks();
    document.body.innerHTML = "";
    invokeMock.mockReset();
    invokeMock.mockImplementation((cmd, args) => {
      if (cmd === "load_history_page") return Promise.resolve({ events: [], oldest_seq: 0, newest_seq: -1, has_more: false });
      if (cmd === "load_dashboard_digest") return Promise.resolve({ events: [], continues_from: null });
      if (cmd === "attention_queue") return Promise.resolve({ items: [queueItem()] });
      // The store is per project: only zng's holds the draft the Jarvis sub wrote there.
      if (cmd === "list_message_drafts") return Promise.resolve({ drafts: args.sessionId === ZNG ? [draft()] : [] });
      // The real card is a finish: it has a question and no turn.
      if (cmd === "list_subchat_cards") return Promise.resolve([answerCard({ kind: "finish", id: "finish-1", turn: undefined, question: "Should Joe reply to Lenar?" })]);
      if (cmd === "list_channel_messages") return Promise.resolve({ messages: [] });
      if (cmd === "get_skipped_question_marks" || cmd === "list_previews" || cmd === "ask_list_threads") return Promise.resolve([]);
      return Promise.resolve(undefined);
    });
    state.renderer = null;
    state.sessions = [
      { session_id: JARVIS, jarvis: true, project_id: "jarvis", cwd: "C:/jarvis" },
      { session_id: ZNG, project_id: "zng", cwd: "C:/zng", name: "zng" },
      { session_id: SUB, project_id: "zng", cwd: "C:/zng", name: "lenar-earnin-reply", subchat_of: JARVIS },
    ];
    globalThis.window.__TAURI__ = {};
    globalThis.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} };
    setSettings({});
  });

  it("is one card holding the draft with its Copy and the answer as its Note tab", async () => {
    const pane = document.createElement("div");
    pane.className = "session-pane";
    pane.innerHTML = `<div class="session-messages"></div><div class="composer-shell">${thinkingBarHtml()}<div class="session-composer"></div></div>`;
    document.body.appendChild(pane);
    const r = new ChatRenderer(pane.querySelector(".session-messages"));
    await r.attach(JARVIS);
    await r.loadFromStore();
    state.renderer = r;
    new ChatDashboard(pane, r);
    await vi.waitFor(() => expect(pane.querySelector(".fd-item .fd-dr-text")?.textContent ?? "").toContain("Zirtue is fixed."), { timeout: 4000, interval: 20 });
    // A row that joined a card is still drawn while it leaves; the day header and the empty History line are not cards.
    const items = [...pane.querySelectorAll(".fd-item.has-face:not(.is-leaving)")];
    expect(items).toHaveLength(1);
    const tabs = [...items[0].querySelectorAll(".fd-ctabs .fd-tab")].map((b) => b.textContent);
    expect(tabs).toEqual(["Draft", "Note"]);
    expect(items[0].querySelector(".fd-cnote").textContent).toContain("Draft in Drafts");
    items[0].querySelector(".fd-dr-text").click();
    await vi.waitFor(() => expect(pane.querySelector(".fd-item .fd-dr-ed [data-act='fd-dr-copy']")).not.toBeNull(), { timeout: 4000, interval: 20 });
  });
});
