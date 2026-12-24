// asserts: src/shared/chat/held-messages.ts
// Overlapping send runs for one chat deliver each held item at most once, and a
// claim names only the items the page holds (pc-1939, pc-1940, pc-1949 item 3).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { JSDOM } from "jsdom";

const { addHeldMessage, updateHeldMessage, removeHeldMessage, clearHeldMessages, getSessionDrafts } = vi.hoisted(() => ({
  addHeldMessage: vi.fn(),
  updateHeldMessage: vi.fn(),
  removeHeldMessage: vi.fn(),
  clearHeldMessages: vi.fn(),
  getSessionDrafts: vi.fn(),
}));

vi.mock("../src/shared/chat/session-draft-sync.ts", () => ({
  addHeldMessage: (...a) => addHeldMessage(...a),
  updateHeldMessage: (...a) => updateHeldMessage(...a),
  removeHeldMessage: (...a) => removeHeldMessage(...a),
  clearHeldMessages: (...a) => clearHeldMessages(...a),
  getSessionDrafts: (...a) => getSessionDrafts(...a),
}));

const { HeldMessages } = await import("../src/shared/chat/held-messages.ts");

const text = (s) => [{ type: "text", text: s }];
const answer = () => text('<auq-answer id="card-1"/>Q: pick\nA: yes');

function makeHarness() {
  const anchor = document.createElement("div");
  anchor.className = "session-thinking";
  const chipSlot = document.createElement("span");
  anchor.appendChild(chipSlot);
  document.body.appendChild(anchor);
  const send = vi.fn(async () => {});
  const state = { busy: true };
  const interrupt = vi.fn(async () => {
    state.busy = false;
  });
  const held = new HeldMessages();
  const attach = {
    sessionId: "sess-A",
    chipSlot,
    anchor,
    send,
    interrupt,
    getDraftBlocks: () => [],
    isDraftEmpty: () => true,
    isComposing: () => false,
    clearComposer: vi.fn(),
    focusComposer: vi.fn(),
    getIsBusy: () => state.busy,
    onChange: () => held.renderChip(),
  };
  held.attach(attach);
  return { held, attach, send, interrupt, state };
}

/** The daemon's list as a real one keeps it: a claim removes only what it names. */
function fakeDaemon() {
  const list = [];
  let next = 40;
  addHeldMessage.mockImplementation(async (_sid, blocks) => {
    const id = ++next;
    list.push({ id, blocks });
    return { id, updated_at: "t" };
  });
  clearHeldMessages.mockImplementation(async (_sid, ids) => {
    const gone = list.filter((i) => !ids || ids.includes(i.id));
    for (const g of gone) list.splice(list.indexOf(g), 1);
    return { updated_at: "t", removed_ids: gone.map((g) => g.id), injected_ids: [], taken_ids: [] };
  });
  getSessionDrafts.mockImplementation(async () => ({
    composer: null, auq: null, held_updated_at: "t", held: list.map((i) => ({ ...i, updated_at: "t" })),
  }));
  return list;
}

beforeEach(() => {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Node = dom.window.Node;
  addHeldMessage.mockReset().mockResolvedValue({ id: 41, updated_at: "t" });
  updateHeldMessage.mockReset().mockResolvedValue({ updated_at: "t" });
  removeHeldMessage.mockReset().mockResolvedValue({ updated_at: "t" });
  clearHeldMessages.mockReset().mockResolvedValue({ updated_at: "t", removed_ids: [] });
  getSessionDrafts.mockReset().mockResolvedValue({ composer: null, auq: null, held: [], held_updated_at: null });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a second Send now beside a run in flight", () => {
  it("waits for the rescue's run, so the held answer is never pushed back to the daemon twice (pc-1939)", async () => {
    vi.useFakeTimers();
    const list = fakeDaemon();
    const { held, interrupt, send } = makeHarness();
    // The turn takes the interrupt and never ends, so every run puts the answer back.
    interrupt.mockImplementation(async () => true);
    await vi.advanceTimersByTimeAsync(0);
    held.stage(answer());
    await vi.advanceTimersByTimeAsync(0);
    expect(list).toHaveLength(1);

    // The rescue fuse fires, and Joe presses "Send now" while it waits out the turn.
    await vi.advanceTimersByTimeAsync(60_000);
    const manual = held.sendNow();
    await vi.advanceTimersByTimeAsync(120_000);
    await expect(manual).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);

    expect(send).not.toHaveBeenCalled();
    expect(list.map((i) => i.blocks)).toEqual([answer()]);
    expect(held.itemsForActive()).toHaveLength(1);
  });

  it("joins a manual run in flight and reports its result instead of sending again", async () => {
    vi.useFakeTimers();
    fakeDaemon();
    const { held, send, state, interrupt } = makeHarness();
    let release;
    interrupt.mockImplementation(() => new Promise((r) => { release = () => { state.busy = false; r(undefined); }; }));
    await vi.advanceTimersByTimeAsync(0);
    held.stage(text("queued"));
    await vi.advanceTimersByTimeAsync(0);

    const first = held.sendNow();
    await vi.advanceTimersByTimeAsync(10);
    const second = held.sendNow();
    release();
    await vi.advanceTimersByTimeAsync(1_000);

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(text("queued"));
  });
});

describe("a send that finds a claim in flight", () => {
  it("does not bundle a held answer the turn may already have been handed (pc-1939, pc-1949 item 3)", async () => {
    vi.useFakeTimers();
    addHeldMessage.mockResolvedValue({ id: 41, updated_at: "t" });
    const { held, send, state, interrupt } = makeHarness();
    interrupt.mockImplementation(async () => true);
    let answerClaim;
    // Only the claim waits: a later clear must not hold this chat's write lane for good.
    clearHeldMessages.mockImplementationOnce(() => new Promise((r) => { answerClaim = r; }));
    await vi.advanceTimersByTimeAsync(0);
    held.stage(answer());
    await vi.advanceTimersByTimeAsync(60_000);
    // The rescue interrupted and is asking the daemon what it already handed over.
    expect(clearHeldMessages).toHaveBeenCalledTimes(1);
    state.busy = false;

    // Joe sends a plain message meanwhile, as the composer does for a chat with held items.
    const sent = held.flushHeldWithDraft(text("hello"));
    await expect(sent).resolves.toBe(true);
    expect(send).not.toHaveBeenCalled();

    // The nudge had already given the answer to the turn.
    answerClaim({ updated_at: "t", removed_ids: [], injected_ids: [41] });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(text("hello"));
  });

  it("sends nothing while a manual Send now's claim waits, even when the turn ends meanwhile (pc-1940)", async () => {
    vi.useFakeTimers();
    addHeldMessage.mockResolvedValue({ id: 41, updated_at: "t" });
    const { held, send, state } = makeHarness();
    let answerClaim;
    // Only the claim waits: a later clear must not hold this chat's write lane for good.
    clearHeldMessages.mockImplementationOnce(() => new Promise((r) => { answerClaim = r; }));
    await vi.advanceTimersByTimeAsync(0);
    held.stage(text("queued"));
    await vi.advanceTimersByTimeAsync(0);

    const run = held.sendNow();
    await vi.advanceTimersByTimeAsync(10);
    state.busy = false;
    held.onCompletion("sess-A", false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(send).not.toHaveBeenCalled();

    // The turn the item was injected into just ended: it is sent already.
    answerClaim({ updated_at: "t", removed_ids: [], injected_ids: [41] });
    await vi.advanceTimersByTimeAsync(1_000);
    await run;

    expect(send).not.toHaveBeenCalled();
    expect(held.hasItemsForActive()).toBe(false);
  });
});

describe("a claim names the items this page holds", () => {
  it("sends the item ids and a page name, and drops an item another page's claim took first (pc-1939)", async () => {
    addHeldMessage.mockResolvedValue({ id: 41, updated_at: "t" });
    clearHeldMessages.mockResolvedValue({ updated_at: "t", removed_ids: [], injected_ids: [], taken_ids: [41] });
    const { held, send, interrupt } = makeHarness();
    held.stage(text("queued"));

    await expect(held.sendNow()).resolves.toBe(true);

    expect(clearHeldMessages).toHaveBeenCalledWith("sess-A", [41], expect.any(String));
    expect(interrupt).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(held.hasItemsForActive()).toBe(false);
  });

  it("names the daemon's id for an item flushed while its add was still in flight (it would stay held there)", async () => {
    let answerAdd;
    addHeldMessage.mockImplementation(() => new Promise((r) => { answerAdd = r; }));
    clearHeldMessages.mockResolvedValue({ updated_at: "t", removed_ids: [77], injected_ids: [] });
    const { held, send, state } = makeHarness();
    state.busy = false;
    held.stage(text("queued"));

    await expect(held.flushHeldWithDraft(text("typed"))).resolves.toBe(true);
    answerAdd({ id: 77, updated_at: "t" });
    await vi.waitFor(() => expect(clearHeldMessages).toHaveBeenCalled());

    expect(clearHeldMessages).toHaveBeenCalledWith("sess-A", [77], expect.any(String));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("names no id of an item whose add never reached the daemon (its old id may be another message there)", async () => {
    addHeldMessage.mockRejectedValue(new Error("offline"));
    clearHeldMessages.mockResolvedValue({ updated_at: "t", removed_ids: [], injected_ids: [] });
    const { held, send } = makeHarness();
    held.stage(text("queued offline"));

    await expect(held.sendNow()).resolves.toBe(true);

    expect(clearHeldMessages).toHaveBeenCalledWith("sess-A", [], expect.any(String));
    expect(send).toHaveBeenCalledWith(text("queued offline"));
  });
});

describe("what a claim leaves behind when another run owns the chat (pc-1940)", () => {
  /** The pane of `sessionId`, as makeHarness builds it. */
  function paneFor(held, sessionId, over = {}) {
    const anchor = document.createElement("div");
    anchor.className = "session-thinking";
    const chipSlot = document.createElement("span");
    anchor.appendChild(chipSlot);
    document.body.appendChild(anchor);
    const pane = {
      sessionId, chipSlot, anchor, send: vi.fn(async () => {}), interrupt: vi.fn(() => new Promise(() => {})),
      getDraftBlocks: () => [], isDraftEmpty: () => true, isComposing: () => false, clearComposer: vi.fn(),
      focusComposer: vi.fn(), getIsBusy: () => true, onChange: () => held.renderChip(), ...over,
    };
    held.attach(pane);
    return pane;
  }

  it("drops what the PC sent when a background claim yields to a Send now opened meanwhile", async () => {
    fakeDaemon();
    const held = new HeldMessages();
    // The page of another chat is mounted; "sess-B" is hidden and its item is queued.
    paneFor(held, "sess-A");
    held.stageFor("sess-B", text("queued in B"));
    await vi.waitFor(() => expect(addHeldMessage).toHaveBeenCalledTimes(1));
    const sent = vi.fn(async () => {});
    let answerBackgroundClaim;
    clearHeldMessages.mockImplementationOnce(() => new Promise((r) => { answerBackgroundClaim = r; }));
    const sweep = held.flushBackground("sess-B", sent, { pcSendsToo: true });
    await vi.waitFor(() => expect(answerBackgroundClaim).toBeTypeOf("function"));

    // B is opened and "Send now" runs; it waits behind the claim on the chat's write lane.
    paneFor(held, "sess-B");
    void held.sendNow();
    // The PC had already sent the item to B's running turn.
    answerBackgroundClaim({ updated_at: "t", removed_ids: [], injected_ids: [41] });
    await sweep;

    expect(sent).not.toHaveBeenCalled();
    expect(held.map.get("sess-B")).toEqual([]);
  });

  it("leaves the open chat's draft and render alone when the claim answers after a switch to another chat", async () => {
    const daemonList = fakeDaemon();
    const held = new HeldMessages();
    const paneA = paneFor(held, "sess-A", { getDraftBlocks: () => text("typed in A"), isDraftEmpty: () => false });
    held.stage(text("one"));
    held.stage(text("two"));
    await vi.waitFor(() => expect(addHeldMessage).toHaveBeenCalledTimes(2));
    let answerClaim;
    clearHeldMessages.mockImplementationOnce(() => new Promise((r) => { answerClaim = r; }));
    const run = held.sendNow();
    await vi.waitFor(() => expect(answerClaim).toBeTypeOf("function"));

    // Joe opens another chat while the PC is asked.
    paneFor(held, "sess-B");
    addHeldMessage.mockClear();
    // The running turn had been handed "one" by the nudge; the claim empties the PC's list.
    daemonList.length = 0;
    answerClaim({ updated_at: "t", removed_ids: [42], injected_ids: [41] });
    await expect(run).resolves.toBe(true);
    await vi.waitFor(() => expect(addHeldMessage).toHaveBeenCalled());

    expect(paneA.clearComposer).not.toHaveBeenCalled();
    expect(addHeldMessage.mock.calls.map((c) => c[1])).toEqual([text("two")]);
    expect(held.map.get("sess-A").map((i) => i.blocks)).toEqual([text("two")]);
  });

  it("puts back only its own items when the chat is renamed onto one that already had queued items", async () => {
    // Two chats' lists restart their ids alike, so both items are 41 to the PC.
    addHeldMessage.mockResolvedValue({ id: 41, updated_at: "t" });
    clearHeldMessages.mockResolvedValue({ updated_at: "t", removed_ids: [], injected_ids: [] });
    vi.useFakeTimers();
    const held = new HeldMessages();
    held.stageFor("sess-R", text("already on R"));
    paneFor(held, "sess-P", { getIsBusy: () => true, interrupt: vi.fn(async () => {}) });
    held.stage(text("from P"));
    await vi.advanceTimersByTimeAsync(0);
    let answerClaim;
    clearHeldMessages.mockImplementationOnce(() => new Promise((r) => { answerClaim = r; }));
    const run = held.sendNow();
    await vi.advanceTimersByTimeAsync(0);

    held.renameSession("sess-P", "sess-R");
    addHeldMessage.mockClear();
    answerClaim({ updated_at: "t", removed_ids: [41], injected_ids: [] });
    // The turn ignores the interrupt, so the claimed items are put back.
    await vi.advanceTimersByTimeAsync(25_000);
    await expect(run).resolves.toBe(false);

    expect(addHeldMessage.mock.calls.map((c) => c[1])).toEqual([text("from P")]);
  });

  it("drops an item the claim reports as injected from the chat's NEW id when it was renamed during the claim (pc-1988)", async () => {
    const daemonList = fakeDaemon();
    vi.useFakeTimers();
    const held = new HeldMessages();
    paneFor(held, "sess-P", { getIsBusy: () => true, interrupt: vi.fn(async () => {}) });
    held.stage(text("handed to the turn"));
    await vi.advanceTimersByTimeAsync(0);
    let answerClaim;
    clearHeldMessages.mockImplementationOnce(() => new Promise((r) => { answerClaim = r; }));
    const run = held.sendNow();
    await vi.advanceTimersByTimeAsync(0);

    held.renameSession("sess-P", "sess-R");
    addHeldMessage.mockClear();
    // The turn was handed the item, so it has been sent and must leave the list.
    daemonList.length = 0;
    answerClaim({ updated_at: "t", removed_ids: [], injected_ids: [41] });
    await expect(run).resolves.toBe(true);
    await vi.advanceTimersByTimeAsync(0);

    expect(held.map.get("sess-R") ?? []).toEqual([]);
    expect(addHeldMessage).not.toHaveBeenCalled();
  });
});
