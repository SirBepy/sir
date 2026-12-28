// @vitest-environment jsdom
// asserts: src/views/sessions/permission-modal/asker-project-face.ts, src/views/sessions/permission-modal/question-ui-templates.ts

import { describe, it, expect, beforeEach } from "vitest";
import { state } from "../src/views/sessions/state.ts";
import { askerProjectFaceHtml, projectOfChat } from "../src/views/sessions/permission-modal/asker-project-face.ts";
import { askersStripHtml, fromChipHtml } from "../src/views/sessions/permission-modal/question-ui-templates.ts";

const row = (session_id, name, cwd, extra = {}) => ({ session_id, name, cwd, model: "claude-sonnet-4-5", effort: "high", ...extra });

const box = (html) => {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
};

describe("a question card's chips lead with the project icon, not the chat type icon", () => {
  beforeEach(() => {
    state.sessions = [
      row("main-a", "Alpha main", "C:\\Projects\\alpha"),
      row("sub-a", "Review session code", "C:\\Projects\\alpha\\.claude\\worktrees\\sub-a\\tree", { subchat_of: "main-a" }),
      row("main-b", "Beta main", "C:\\Projects\\beta"),
    ];
  });

  it("a sub stands for its main chat's project, because its own folder is a worktree", () => {
    expect(projectOfChat(state.sessions, "sub-a")).toEqual({ cwd: "C:\\Projects\\alpha", name: "alpha", machineId: null });
    expect(projectOfChat(state.sessions, "main-b")?.name).toBe("beta");
  });

  it("a chat that is not in the list has no project", () => {
    expect(projectOfChat(state.sessions, "ghost")).toBeNull();
    expect(askerProjectFaceHtml("ghost")).toBeNull();
  });

  it("every asker chip carries its project's face and none carries a chat type icon", () => {
    const html = askersStripHtml([
      { askerId: "main-a", label: "Main chat", count: 1, isMain: true, active: true },
      { askerId: "sub-a", label: "Review session code", count: 2, isMain: false, active: false },
      { askerId: "main-b", label: "Beta main", count: 1, isMain: true, active: false },
    ]);
    const el = box(html);
    const faces = [...el.querySelectorAll(".prompt-asker")].map((c) => c.querySelector(".proj-face")?.getAttribute("data-proj-face"));
    expect(faces).toEqual(["C:\\Projects\\alpha", "C:\\Projects\\alpha", "C:\\Projects\\beta"]);
    expect(el.querySelector(".chat-kind-glyph")).toBeNull();
    expect(el.querySelector(".ph-chat-circle-text")).toBeNull();
  });

  it("a permission and a secret keep their own icons", () => {
    const el = box(askersStripHtml([
      { askerId: "main-a", label: "Main chat", count: 1, isMain: true, active: true, blocking: true },
      { askerId: "main-b", label: "Beta main", count: 1, isMain: true, active: false, secret: true },
    ]));
    expect(el.querySelector(".ph-shield-warning")).not.toBeNull();
    expect(el.querySelector(".ph-lock-key")).not.toBeNull();
    expect(el.querySelector(".proj-face")).toBeNull();
  });

  it("the header chip leads with the project face for a sub and for the main chat", () => {
    const sub = box(fromChipHtml({ id: "sub-a", name: "Review session code" }));
    expect(sub.querySelector(".prompt-from > .proj-face")?.getAttribute("data-proj-mono")).toBe("alpha");
    expect(sub.querySelector(".chat-kind-glyph")).toBeNull();
    const main = box(fromChipHtml({ id: "main-b", name: "Main chat", main: true }));
    expect(main.querySelector(".prompt-from--main > .proj-face")?.getAttribute("data-proj-face")).toBe("C:\\Projects\\beta");
  });

  it("a chat with no known project keeps the chat type icon", () => {
    const el = box(fromChipHtml({ id: "unlisted", name: "Review session code" }));
    expect(el.querySelector(".chat-kind-glyph")).not.toBeNull();
    expect(el.querySelector(".proj-face")).toBeNull();
  });
});
