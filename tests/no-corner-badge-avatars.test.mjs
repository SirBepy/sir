// @vitest-environment jsdom
// asserts: src/views/sessions/session-header.ts, src/views/sessions/session-header.css, src/views/sessions/chat-heads.ts, src/views/sessions/sub-list.ts, src/views/sessions/sessions-helpers.ts

// No avatar wears a small icon stuck on its corner (Joe, 2026-12-26: "We shouldn't have that
// anywhere"), and a chat with no name yet is titled by its project alone, with no grey
// "New chat" beside it.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("../src/shared/ipc", () => ({ invoke: vi.fn(async () => null) }));

globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 16);
if (!globalThis.CSS) globalThis.CSS = window.CSS ?? { escape: (s) => s };

const { SessionHeader, syncHeaderName } = await import("../src/views/sessions/session-header.ts");
const { buildHeadEntries } = await import("../src/views/sessions/chat-heads.ts");
const { subListHtml } = await import("../src/views/sessions/sub-list.ts");
const { state } = await import("../src/views/sessions/state.ts");

const chat = (session_id, name, over = {}) => ({
  session_id, name, cwd: "C:/Projects/windows_taskbar_widgets", project_id: "p", kind: "interactive", model: "claude-opus-4-5",
  effort: "high", busy: false, started_at: "2026-12-26T10:00:00Z", progress: { plan: null, state_since: null },
  subchat_of: null, ...over,
});

const box = (html) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return d;
};

describe("the chat header", () => {
  beforeEach(() => { state.sessions = []; });

  it("a draft shows the project as its title and no project line, never 'New chat'", () => {
    const h = new SessionHeader({ title: "windows_taskbar_widgets", meta: "windows_taskbar_widgets", unnamed: true });
    h.setAvatar("");
    expect(h.el.querySelector(".title").textContent).toBe("windows_taskbar_widgets");
    expect(h.el.classList.contains("is-unnamed")).toBe(true);
    expect(h.el.textContent).not.toContain("New chat");
    // The class is what hides the repeated project line.
    const css = readFileSync(join(process.cwd(), "src/views/sessions/session-header.css"), "utf8");
    expect(css).toMatch(/\.session-header\.is-unnamed:not\(\.is-project-main, \.is-sub-view\) \.meta-proj \{ display: none; \}/);
  });

  it("an unnamed chat reads as its project until Claude names it, then shows the name and the project", () => {
    const s = chat("s1", "");
    state.sessions = [s];
    const h = new SessionHeader({ title: "", meta: "windows_taskbar_widgets" });
    syncHeaderName(h.el, s, false);
    expect(h.el.querySelector(".title").textContent).toBe("windows_taskbar_widgets");
    expect(h.el.classList.contains("is-unnamed")).toBe(true);
    const named = { ...s, name: "Taskbar clock widget" };
    state.sessions = [named];
    syncHeaderName(h.el, named, false);
    expect(h.el.querySelector(".title").textContent).toBe("Taskbar clock widget");
    expect(h.el.classList.contains("is-unnamed")).toBe(false);
  });

  it("the avatar is the type icon alone: no project badge on its corner", () => {
    state.sessions = [chat("s1", "Fix the footer")];
    const h = new SessionHeader({ title: "Fix the footer", meta: "windows_taskbar_widgets" });
    h.bindSession({ sessionId: "s1", readOnly: false, status: "st-done", cwd: "C:/Projects/windows_taskbar_widgets" });
    const wrap = h.el.querySelector(".session-header-avatar-wrap");
    expect(wrap.children).toHaveLength(1);
    expect(wrap.querySelector(".proj-face")).toBeNull();
    expect(wrap.querySelector(".session-header-avatar .chat-kind-glyph")).not.toBeNull();
  });
});

describe("chat heads and sub rows", () => {
  it("a plain chat's head and a draft's head carry only the picture and no bottom-corner badge", () => {
    state.sessions = [chat("plain", "Fix the footer")];
    state.pendingNewSession = {
      placeholderId: "draft-1", projectPath: "C:/Projects/windows_taskbar_widgets", projectName: "windows_taskbar_widgets",
      config: {}, firstMessageSent: false, preExistingSessionIds: new Set(),
    };
    try {
      const list = box(`<ul>${buildHeadEntries(new Map(), new Set(), () => {}).entries.map((e) => e.html).join("")}</ul>`);
      for (const sel of ['[data-session-id="plain"]', '[data-placeholder-id="draft-1"]']) {
        const face = list.querySelector(`${sel} .chat-head-face`);
        expect(face, sel).not.toBeNull();
        expect([...face.children].map((c) => c.className)).toEqual([expect.stringContaining("chat-head-portrait")]);
      }
      // A draft head has no hover card, so its tooltip names the project the badge used to show.
      expect(list.querySelector('[data-placeholder-id="draft-1"]').getAttribute("title")).toBe("Draft, windows_taskbar_widgets");
    } finally {
      state.pendingNewSession = null;
    }
  });

  it("an idle sub's avatar is its type icon and ring only; the state is the row's words", () => {
    const sub = { id: "q", name: "Header", kind: "stopped", progress: "stopped without finishing", tier: "", closing: false, hover: {}, startedAt: null, machine: null };
    const host = box(subListHtml([sub], [], false));
    const dot = host.querySelector('.sub-row[data-sub-id="q"] .sub-dot');
    expect(dot).not.toBeNull();
    expect([...dot.children].filter((c) => !c.matches(".chat-kind-glyph, svg.avatar-ring"))).toHaveLength(0);
    expect(host.querySelector('.sub-row[data-sub-id="q"] .sub-status').textContent).toBe("stopped without finishing");
  });
});
