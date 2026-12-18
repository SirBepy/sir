// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/chat-card.ts, src/views/sessions/chat-dashboard/chat-card-html.ts, src/views/sessions/chat-dashboard/subs-source.ts, src/views/sessions/chat-dashboard/sub-kinds.ts

// A queued chat's card: Steps shows the plan its main chat wrote at spawn (`plannedSteps`), Chat shows the first message,
// the foot says "Starts after X" as a button; a chat with no plan says so, and a paired machine, which is refused the
// brief, says the message is kept on the PC.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

vi.mock("../src/views/sessions/chat-dashboard/sub-composer.ts", () => ({
  mountSubComposer: () => ({ destroy: () => {}, refreshOfflineState: () => {}, isDraftEmpty: () => true }),
}));

if (!globalThis.CSS) globalThis.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, "\\$&") };

let ChatCard;
const cards = [];

beforeEach(async () => {
  vi.resetModules();
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = { core: { invoke: async () => null }, event: { listen: async () => () => {} } };
  (await import("../src/shared/transport.ts")).resetTransportForTests();
  ({ ChatCard } = await import("../src/views/sessions/chat-dashboard/chat-card.ts"));
});

afterEach(() => {
  for (const c of cards.splice(0)) c.dispose();
});

const queued = (over = {}) => ({
  id: "q", name: "sc-2 queued job", kind: "fix", state: "queued", why: "Waits for mac plan grouping, next in line", steps: null,
  startedAt: null, finishedAt: null, verdict: null, gone: false,
  item: {
    id: "q", name: "sc-2 queued job", kind: "queued", closing: false, model: "claude-sonnet-5-5", effort: "high", progress: "queued",
    startedAt: null, finishedAt: null, hover: { stateWord: "Queued", step: null, action: null, queue: { waitingFor: "waiting for mac plan grouping", place: 1, behind: null }, resetsAt: null, gaming: false },
    waitsOn: ["run"], plannedSteps: ["Read the plan", "Write the field"], ...over,
  },
});

function mount(deps) {
  const root = document.createElement("div");
  root.innerHTML = `<div class="pf-hd"></div><div class="pf-in"></div><div class="pf-foot"></div>`;
  document.body.appendChild(root);
  const card = new ChatCard({
    cwd: () => null, instance: () => undefined, previews: () => [], openChat: () => {}, answer: () => {}, correct: () => {}, ...deps,
  });
  cards.push(card);
  return { card, root };
}

const text = (root, sel) => [...root.querySelectorAll(sel)].map((e) => e.textContent);

describe("a queued chat", () => {
  it("shows the planned lines under Steps and a Starts after button that shows the chat it waits for", () => {
    const shown = [];
    const { card, root } = mount({ waitTarget: (id) => (id === "run" ? "mac plan grouping" : null), startsAfter: (id) => shown.push(id) });
    card.show(root, queued());
    expect(text(root, ".cdash-step-l")).toEqual(["Read the plan", "Write the field"]);
    const button = root.querySelector(".pf-foot .pf-after");
    expect(button.textContent).toBe("Starts after mac plan grouping");
    expect(root.querySelector(".pf-foot").hidden).toBe(false);
    // The frame (dashboard, window or sheet) calls `act` from its click delegation.
    expect(card.act("pf-starts-after", button)).toBe(true);
    expect(shown).toEqual(["run"]);
  });

  it("says No plan written when the main chat wrote none", () => {
    const { card, root } = mount({ waitTarget: () => null });
    card.show(root, queued({ plannedSteps: undefined }));
    expect(root.querySelector(".pf-empty").textContent).toBe("No plan written.");
    expect(root.querySelectorAll(".cdash-step").length).toBe(0);
  });

  it("shows the first message under Chat, a quiet reading state before it is read and a note when this machine has none", () => {
    const { card, root } = mount({ firstMessage: () => "Job: Do it\n\nGoal: Well" });
    card.show(root, queued());
    card.pickView("chat");
    expect(root.querySelector(".pf-first").textContent).toBe("Job: Do it\n\nGoal: Well");

    const unread = mount({ firstMessage: () => undefined });
    unread.card.show(unread.root, queued());
    unread.card.pickView("chat");
    expect(unread.root.querySelector(".pf-first")).toBeNull();
    expect(unread.root.querySelector(".pf-empty")?.getAttribute("aria-busy")).toBe("true");

    const mirror = mount({ firstMessage: () => null });
    mirror.card.show(mirror.root, queued());
    mirror.card.pickView("chat");
    expect(mirror.root.querySelector(".pf-empty").textContent).toContain("kept on the PC");
  });

  it("names what it waits for, with nothing to press, when that is no chat on the card", () => {
    const { card, root } = mount({ waitTarget: () => null });
    card.show(root, queued({ waitsOn: undefined }));
    const foot = root.querySelector(".pf-foot .pf-after");
    expect(foot.tagName).toBe("SPAN");
    expect(foot.textContent).toBe("Waits for mac plan grouping");
  });

  it("escapes what the main chat wrote", () => {
    const { card, root } = mount({ firstMessage: () => "<img src=x onerror=alert(1)>" });
    card.show(root, queued({ plannedSteps: ["<b>bold</b>"] }));
    expect(root.querySelector(".cdash-step-l").innerHTML).toBe("&lt;b&gt;bold&lt;/b&gt;");
    card.pickView("chat");
    expect(root.querySelector(".pf-first img")).toBeNull();
  });
});
