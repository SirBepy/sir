// @vitest-environment jsdom
// asserts: src/views/sessions/chat-kind-glyph.ts, src/views/sessions/sidebar-hover-card.ts, src/views/sessions/sidebar-hover-card-html.ts, src/views/history/history-render.ts

// The chat type icon stands wherever a character portrait or initials stood, and the chat's
// hover card names the model and effort under its title, with no battery and no sub count.

import { describe, it, expect, beforeEach, vi } from "vitest";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (cmd, args) => (cmd === "get_sub_brief" && args.sessionId === "briefed" ? { brief: { kind: "research" } } : null)),
}));
vi.mock("../src/shared/ipc", () => ({ invoke }));

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

const { chatKindGlyphHtml, chatKindIcon, rememberSubKind } = await import("../src/views/sessions/chat-kind-glyph.ts");
const { rowCardHtml } = await import("../src/views/sessions/sidebar-hover-card.ts");
const { renderList } = await import("../src/views/history/history-render.ts");
const { updateHeaderAvatarStatus } = await import("../src/views/sessions/active-session.ts");
const { state } = await import("../src/views/sessions/state.ts");
const { adoptSubchatsOn } = await import("../src/views/sessions/permission-modal/gating.ts");

const chat = (session_id, name, over = {}) => ({
  session_id, name, cwd: "C:/Projects/rodge", project_id: "p", kind: "interactive", model: "claude-sonnet-4-5",
  effort: "medium", busy: true, started_at: "2026-11-05T10:00:00Z", progress: { plan: null, state_since: null }, ...over,
});
const box = (html) => {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
};

beforeEach(() => {
  document.body.innerHTML = "";
});

describe("the chat type icon", () => {
  it("draws a chat that is no sub from its name, else a plain bubble, and reads no brief", () => {
    invoke.mockClear();
    expect(chatKindIcon("solo", "Fix the footer", false)).toBe("bandaids");
    expect(chatKindIcon("solo", "Footer", false)).toBe("chat-circle");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("draws a sub's guess at once, then repaints every glyph of that sub with its stored kind", async () => {
    document.body.innerHTML = chatKindGlyphHtml("briefed", "Footer", true) + chatKindGlyphHtml("briefed", "Footer", true);
    const glyphs = [...document.body.querySelectorAll("i")];
    expect(glyphs[0].classList.contains("ph-briefcase")).toBe(true);
    await vi.waitFor(() => expect(glyphs.every((g) => g.classList.contains("ph-books"))).toBe(true));
    expect(chatKindIcon("briefed", "Footer", true)).toBe("books");
  });
});

describe("a kind another surface already read", () => {
  it("is drawn as it is and never read a second time", () => {
    invoke.mockClear();
    rememberSubKind("planned", "research");
    document.body.innerHTML = chatKindGlyphHtml("planned", "Footer", true);
    expect(document.body.querySelector("i").classList.contains("ph-books")).toBe(true);
    expect(chatKindIcon("planned", "Footer", true)).toBe("books");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("is what the Plan card's own brief read hands over", async () => {
    invoke.mockClear();
    const { SubKinds } = await import("../src/views/sessions/chat-dashboard/sub-kinds.ts");
    const kinds = new SubKinds(() => {});
    kinds.ensure(["briefed"]);
    await vi.waitFor(() => expect(kinds.kinds.get("briefed")).toBe("research"));
    invoke.mockClear();
    expect(chatKindIcon("briefed", "Footer", true)).toBe("books");
    expect(invoke).not.toHaveBeenCalled();
    kinds.dispose();
  });
});

describe("a glyph that outlives its first draw", () => {
  it("repaints the open chat's header icon when the chat gets its name", () => {
    const pane = box('<div class="session-header-avatar st-working"><i class="ph ph-chat-circle chat-kind-glyph"></i></div>');
    updateHeaderAvatarStatus(pane, chat("late", "Fix the footer"));
    expect(pane.querySelector("i").classList.contains("ph-bandaids")).toBe(true);
  });

  it("asks for a sub's kind again after a failed read, but not on the next redraw", async () => {
    vi.useFakeTimers();
    try {
      invoke.mockClear();
      invoke.mockRejectedValueOnce(new Error("link down"));
      chatKindIcon("flaky", "Footer", true);
      await vi.advanceTimersByTimeAsync(1000);
      chatKindIcon("flaky", "Footer", true);
      expect(invoke).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(30_000);
      chatKindIcon("flaky", "Footer", true);
      expect(invoke).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the header icon", () => {
  const sessions = (subOver) => [
    chat("main", "CV redesign"),
    chat("sub-f", "Stevan reply sc-57127", { subchat_of: "main", busy: false, ...subOver }),
  ];

  it("is the mark the project lists give the chat: a finished sub wears the check, not its type icon", () => {
    state.sessions = sessions({ subchat_finished: true });
    adoptSubchatsOn("main");
    const pane = box('<div class="session-header-avatar st-done"><i class="ph ph-chats-circle chat-kind-glyph"></i></div>');
    updateHeaderAvatarStatus(pane, state.sessions[1]);
    const mark = pane.querySelector(".session-header-avatar > i");
    expect(mark.classList.contains("ph-check")).toBe(true);
    expect(pane.querySelector(".chat-kind-glyph")).toBeNull();
  });

  it("goes back to the type icon while the sub works", () => {
    state.sessions = sessions({ busy: true });
    adoptSubchatsOn("main");
    const pane = box('<div class="session-header-avatar st-done"><i class="ph ph-check chat-state-glyph"></i></div>');
    updateHeaderAvatarStatus(pane, state.sessions[1]);
    expect(pane.querySelector("i.chat-kind-glyph")).not.toBeNull();
    expect(pane.querySelector("i.ph-check")).toBeNull();
  });
});

describe("a chat's card", () => {
  beforeEach(() => {
    state.sessions = [
      chat("main", "CV redesign"),
      chat("sub-a", "Footer", { subchat_of: "main", pinned_to_sidebar: true }),
      chat("plain", "Fix the footer"),
    ];
    adoptSubchatsOn("main");
  });

  it("names model and effort under the title, with no battery and no sub count", () => {
    const card = box(rowCardHtml(null, "main"));
    expect(card.querySelector(".hc-title + .hc-sub").textContent).toBe("Sonnet medium");
    expect(card.querySelector("[class*='ph-battery']")).toBeNull();
    expect(card.querySelector(".hc-facts")).toBeNull();
  });
});

describe("the History list", () => {
  it("leads a row with its project icon, never a character", () => {
    const list = document.createElement("ul");
    renderList(list, [{ session_id: "h", cwd: "C:/Projects/rodge", title: "Old chat", started_at: 1, ended_at: 2, model: "" }], null);
    expect(list.querySelector("li[data-session-id] > .history-proj-icon")).not.toBeNull();
    expect(list.querySelector("img.char-avatar, .session-avatar")).toBeNull();
  });
});
