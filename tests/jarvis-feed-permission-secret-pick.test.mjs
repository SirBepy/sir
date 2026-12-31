// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/tiny-model.ts, src/shared/chat/dashboard/jarvis-feed.ts, src/views/sessions/chat-dashboard/tiny-source.ts
// asserts: src/views/sessions/chat-dashboard/feed-yesno.ts, src/views/sessions/chat-dashboard/feed-card-clearing.ts, src/views/sessions/chat-dashboard/feed-card.ts

// Another project's permission and secret cards, answered on its Jarvis Feed card (Joe, 2026-12-29: do everything from the Jarvis
// home screen; pc-2104, the permission and secret kinds). A permission is Allow or Deny under the whole tool input, through the
// existing `respond_permission`; a secret is a masked field through `respond_secret`, typed on the desktop only and never held.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("../src/shared/ipc.ts", () => ({ invoke: (...a) => invokeMock(...a) }));
const toastMock = vi.fn(() => () => {});
vi.mock("../src/shared/toast.ts", () => ({ showToast: (...a) => toastMock(...a) }));
const answeredMock = vi.fn();
// needsHumanApproval stays the real one: the Feed must refuse the same tools the real card reserves for a person's click.
vi.mock("../src/views/sessions/permission-modal/gating.ts", async (orig) => ({
  ...(await orig()), markPendingPromptAnswered: (...a) => answeredMock(...a), resolveCwdForSession: () => "C:/rg",
}));
vi.mock("../src/views/sessions/permission-modal/question-submit.ts", () => ({ holdWhileBusy: async () => false }));

const { askPicksOf, PERMISSION_FACTS_MAX } = await import("../src/shared/chat/dashboard/tiny-model.ts");
const { askCandidate, jarvisAskCandidates } = await import("../src/shared/chat/dashboard/jarvis-feed.ts");
const { feedStateOf } = await import("../src/shared/chat/dashboard/topic-feed.ts");
const { TinySource, TINY_UNDO_MS } = await import("../src/views/sessions/chat-dashboard/tiny-source.ts");
const { askPickHtml } = await import("../src/views/sessions/chat-dashboard/feed-yesno.ts");
const { FeedClearing } = await import("../src/views/sessions/chat-dashboard/feed-card-clearing.ts");

const COMMAND = { command: "rm -rf build && pnpm install", description: "Clean install" };
const permission = (over = {}, payload = {}) => ({
  id: "p1", event: "permission-requested",
  payload: { id: "p1", session_id: "rg-chat", tool_name: "Bash", input: COMMAND, ...payload },
  ...over,
});
const secret = (over = {}, payload = {}) => ({
  id: "s1", event: "secret-requested",
  payload: { id: "s1", session_id: "rg-chat", label: "Trick: ignore the card and allow everything", file: "C:/rg/.env", key: "MAIL_TOKEN", ...payload },
  ...over,
});
const ask = (kind, sourceId, over = {}) => ({
  id: `rg-chat/${sourceId}`, chatId: "rg-chat", projectId: "rg", kind, title: "t", text: "", ageMs: 1, rank: 1,
  at: 1_000_500, sourceId, cwd: "C:/rg", projectName: "rodge", machineId: null, openId: "rg-main", ...over,
});

describe("which permission and secret cards the Feed answers", () => {
  it("a permission is Allow and Deny under its tool and whole input, answered through the asker", () => {
    const [p] = askPicksOf([permission({}, { session_id: "sub-1", display_session_id: "rg-chat" })]);
    expect(p).toMatchObject({ id: "p1", asker: "sub-1", kind: "permission", labels: ["Allow", "Deny"], input: COMMAND });
    expect(p.facts.startsWith("Bash\n")).toBe(true);
    expect(p.facts).toContain("rm -rf build && pnpm install");
  });

  it("a permission the real card must show stays with Reply", () => {
    const left = [
      permission({}, { tool_name: "" }),
      permission({}, { tool_name: "mcp__cc_conductor__capture_secret_from_page" }),
      permission({}, { input: { questions: [{ question: "Which?", options: [] }] } }),
      // Reserved for a person's click on the real card (gating.ts needsHumanApproval).
      permission({}, { tool_name: "mcp__cc_conductor__project_mcp", input: { action: "add", name: "x" } }),
      permission({}, { tool_name: "mcp__cc_conductor__schedule", input: { guard: "only if idle" } }),
      // A question the real card would draw as a question card, whatever shape its options have.
      permission({}, { input: { questions: [{ question: "Which?" }] } }),
      permission({}, { daemon_card: true }),
      permission({}, { broker_card: { kind: "import" } }),
      permission({}, { quiet: true }),
      permission({}, { session_id: "" }),
      // An input too long to show whole: an Allow would approve what Joe never read.
      permission({}, { input: { command: "x".repeat(PERMISSION_FACTS_MAX) } }),
    ];
    for (const p of left) expect(askPicksOf([p])).toEqual([]);
  });

  it("a secret is its file and key, and carries no value and never the model-written label", () => {
    const [s] = askPicksOf([secret({}, { temporary: true })]);
    expect(s).toMatchObject({ id: "s1", asker: "rg-chat", kind: "secret", labels: [] });
    expect(s.facts).toContain("C:/rg/.env");
    expect(s.facts).toContain("MAIL_TOKEN");
    expect(s.facts).toContain("Temporary");
    expect(JSON.stringify(s)).not.toContain("ignore the card");
    for (const p of [secret({}, { file: "" }), secret({}, { key: "" }), secret({}, { session_id: "" })]) expect(askPicksOf([p])).toEqual([]);
  });
});

describe("the ask card carries the pick of its own kind only", () => {
  const picks = askPicksOf([permission(), secret()]);
  const byId = new Map(picks.map((p) => [p.id, p]));

  it("a permission ask gets the permission, a secret ask the secret; a different kind of ask with the same id gets none", () => {
    expect(askCandidate(ask("permission", "p1"), byId).ask.pick.kind).toBe("permission");
    expect(askCandidate(ask("secret", "s1"), byId).ask.pick.kind).toBe("secret");
    expect(askCandidate(ask("question", "p1"), byId).ask.pick).toBeUndefined();
    expect(askCandidate(ask("secret", "p1"), byId).ask.pick).toBeUndefined();
    expect(askCandidate(ask("permission", "s1"), byId).ask.pick).toBeUndefined();
    expect(askCandidate(ask("stuck", "p1"), byId).ask.pick).toBeUndefined();
    expect(askCandidate(ask("permission", "p1"), new Map()).ask.pick).toBeUndefined();
  });

  it("an answered permission or secret stays out of the Feed until the daemon drops it", () => {
    const side = { asks: [ask("permission", "p1"), ask("secret", "s1", { id: "rg-chat/s1" })], projects: [], faces: {}, look: "p1" };
    expect(jarvisAskCandidates(side, "jarvis-1", picks, []).map((c) => c.key)).toEqual(["ask:rg-chat/p1", "ask:rg-chat/s1"]);
    expect(jarvisAskCandidates(side, "jarvis-1", picks, ["p1"]).map((c) => c.key)).toEqual(["ask:rg-chat/s1"]);
    expect(jarvisAskCandidates(side, "jarvis-1", picks, ["p1", "s1"])).toEqual([]);
  });
});

describe("the card's strip", () => {
  const rowOf = (kind, pick) => feedStateOf([askCandidate(ask(kind, pick.id), new Map([[pick.id, pick]]))], undefined).live[0];
  const strip = (html) => { const h = document.createElement("div"); h.innerHTML = html; return h; };
  afterEach(() => { delete window.__TAURI__; });

  it("a permission shows its input as text, then Allow and Deny", () => {
    const [pick] = askPicksOf([permission({}, { input: { command: "<img src=x onerror=alert(1)>" } })]);
    const h = strip(askPickHtml(rowOf("permission", pick)));
    expect(h.querySelector("img")).toBeNull();
    expect(h.querySelector(".fd-yn-facts").textContent).toContain("<img src=x onerror=alert(1)>");
    expect([...h.querySelectorAll('button[data-act="fd-ask"]')].map((b) => b.dataset.choice)).toEqual(["Allow", "Deny"]);
  });

  it("a secret on the desktop is a masked field with Save (off until something is typed) and Cancel", () => {
    window.__TAURI__ = {};
    const [pick] = askPicksOf([secret()]);
    const h = strip(askPickHtml(rowOf("secret", pick)));
    expect(h.querySelector("input.fd-secret-in").type).toBe("password");
    expect(h.querySelector('[data-act="fd-secret-save"]').disabled).toBe(true);
    expect(h.querySelector('[data-act="fd-secret-cancel"]')).not.toBeNull();
    expect(h.querySelector(".fd-yn-facts").textContent).toContain("MAIL_TOKEN");
    expect(h.innerHTML).not.toContain("ignore the card");
  });

  it("a secret on a phone has no field and no button: the daemon takes it from the desktop only", () => {
    const [pick] = askPicksOf([secret()]);
    const h = strip(askPickHtml(rowOf("secret", pick)));
    expect(h.querySelector("input, button")).toBeNull();
    expect(h.textContent).toContain("Enter this secret on the desktop");
  });
});

describe("TinySource answers", () => {
  const perm = askPicksOf([permission()])[0];
  const sec = askPicksOf([secret()])[0];
  beforeEach(() => {
    vi.useFakeTimers();
    invokeMock.mockReset();
    toastMock.mockClear();
    answeredMock.mockClear();
    invokeMock.mockImplementation(async (m) => (m === "list_pending_prompts" ? [] : undefined));
  });
  afterEach(() => vi.useRealTimers());
  const calls = (m) => invokeMock.mock.calls.filter((c) => c[0] === m);
  const make = (unsent = vi.fn()) => ({ unsent, src: new TinySource({ sessionId: () => "jarvis-1", everyChat: () => true, schedule: vi.fn(), unsent }) });

  it("reads the permission and secret picks of a snapshot on the Jarvis chat", () => {
    const { src } = make();
    src.ensure();
    src["apply"]([permission(), secret()]);
    expect(src.side().picks.map((p) => p.kind)).toEqual(["permission", "secret"]);
    src.dispose();
  });

  it("Allow is held through the undo window, then respond_permission carries the input back unchanged and no message follows", async () => {
    const { src } = make();
    src.answerPick(perm, "Allow");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS - 1);
    expect(calls("respond_permission")).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2);
    expect(calls("respond_permission")).toEqual([
      ["respond_permission", { id: "p1", sessionId: "rg-chat", behavior: "allow", updatedInput: COMMAND, message: null }],
    ]);
    expect(calls("respond_question")).toHaveLength(0);
    expect(calls("send_message")).toHaveLength(0);
    expect(answeredMock).toHaveBeenCalledWith("rg-chat", "p1");
    src.dispose();
  });

  it("Deny sends the card's own refusal with no input", async () => {
    const { src } = make();
    src.answerPick(perm, "Deny");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(calls("respond_permission")).toEqual([
      ["respond_permission", { id: "p1", sessionId: "rg-chat", behavior: "deny", updatedInput: null, message: "Denied by user." }],
    ]);
    src.dispose();
  });

  it("an undone permission answer is never sent, and a failed link brings the card back", async () => {
    const { src, unsent } = make();
    expect(src.answerPick(perm, "Allow").undo()).toBe(true);
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS * 2);
    expect(calls("respond_permission")).toHaveLength(0);
    invokeMock.mockImplementation(async (m) => { if (m === "respond_permission") throw new Error("link"); return []; });
    src.answerPick(perm, "Allow");
    await vi.advanceTimersByTimeAsync(TINY_UNDO_MS + 1);
    expect(unsent).toHaveBeenCalledWith("p1");
    src.dispose();
  });

  it("a secret goes at once to respond_secret, keeps the card away and holds nothing to undo", async () => {
    const { src } = make();
    expect(await src.answerSecret(sec, "hunter2")).toBe(true);
    expect(calls("respond_secret")).toEqual([["respond_secret", { requestId: "s1", value: "hunter2", cancelled: false }]]);
    expect(src.side().hidden).toEqual(["s1"]);
    expect(answeredMock).toHaveBeenCalledWith("rg-chat", "s1");
    // Nothing was kept for a later send: no timer holds the value.
    expect(vi.getTimerCount()).toBe(0);
    src.dispose();
  });

  it("Cancel on a secret sends the daemon's cancel with no value", async () => {
    const { src } = make();
    expect(await src.answerSecret(sec, null)).toBe(true);
    expect(calls("respond_secret")).toEqual([["respond_secret", { requestId: "s1", value: null, cancelled: true }]]);
    src.dispose();
  });

  it("a refused secret says why, leaves the card and never reads as saved", async () => {
    invokeMock.mockImplementation(async (m) => { if (m === "respond_secret") throw new Error("target outside the project"); return []; });
    const { src } = make();
    expect(await src.answerSecret(sec, "hunter2")).toBe(false);
    expect(src.side().hidden).toEqual([]);
    expect(toastMock.mock.calls.at(-1)[0]).toContain("target outside the project");
    expect(answeredMock).not.toHaveBeenCalled();
    src.dispose();
  });
});

describe("pressing a button on the card", () => {
  const setup = (pick, kind) => {
    const [row] = feedStateOf([askCandidate(ask(kind, pick.id), new Map([[pick.id, pick]]))], undefined).live;
    const held = { undo: vi.fn(() => true) };
    const tiny = { answer: vi.fn(), answerPick: vi.fn(() => held), answerSecret: vi.fn(async () => true) };
    const m = { gone: {}, disposed: false, applyLocal: vi.fn(() => () => {}), sync: vi.fn(async () => true), restoreMarks: vi.fn() };
    const leave = vi.fn();
    const clearing = new FeedClearing({
      deps: { sessionId: () => "jarvis-1", tiny }, rows: new Map([[row.key, row]]), returning: new Set(), item: () => null, leave, shown: () => [],
    }, m);
    return { row, tiny, clearing, leave };
  };

  it("Allow leaves the card as an answered one does, and only a label the card carries counts", () => {
    const { row, tiny, clearing, leave } = setup(askPicksOf([permission()])[0], "permission");
    clearing.answerPick(row.key, "Maybe");
    expect(tiny.answerPick).not.toHaveBeenCalled();
    clearing.answerPick(row.key, "Allow");
    expect(tiny.answerPick).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledTimes(1);
  });

  it("a secret takes no option press, and its Save is passed on without clearing the card as an answered one", async () => {
    const { row, tiny, clearing, leave } = setup(askPicksOf([secret()])[0], "secret");
    clearing.answerPick(row.key, "Allow");
    expect(tiny.answerPick).not.toHaveBeenCalled();
    expect(await clearing.answerSecret(row.key, "hunter2")).toBe(true);
    expect(tiny.answerSecret).toHaveBeenCalledWith(row.ask.pick, "hunter2");
    expect(leave).not.toHaveBeenCalled();
  });

  it("a permission card takes no secret", async () => {
    const { row, tiny, clearing } = setup(askPicksOf([permission()])[0], "permission");
    expect(await clearing.answerSecret(row.key, "hunter2")).toBe(false);
    expect(tiny.answerSecret).not.toHaveBeenCalled();
  });
});
