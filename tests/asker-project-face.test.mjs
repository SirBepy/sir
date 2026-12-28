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

  it("a sub in its own worktree stands for that worktree's repo", () => {
    expect(projectOfChat(state.sessions, "sub-a")).toEqual({ cwd: "C:\\Projects\\alpha", name: "alpha", machineId: null });
    expect(projectOfChat(state.sessions, "main-b")?.name).toBe("beta");
  });

  // Jarvis sits in its own home folder and starts subs in every project, so a Jarvis sub's card shows the project it works
  // in, and its name loses the repo prefix that icon already says (Joe, 2026-12-28: "prefix the question card with the
  // project icon").
  it("a Jarvis sub's chips show the repo it works in, not Jarvis's home, and drop the repo from its name", () => {
    state.sessions = [
      row("jarvis", "Jarvis", "C:\\Users\\joe\\AppData\\Roaming\\claude-conductor\\jarvis-home"),
      row("j-sub", "claude_conductor-mic-mode-placement-variants", "C:\\Projects\\claude_conductor\\.claude\\worktrees\\j-sub\\tree", { subchat_of: "jarvis" }),
      row("j-ro", "Zng app fix header", "C:\\Projects\\zng_app", { subchat_of: "jarvis" }),
    ];
    const from = box(fromChipHtml({ id: "j-sub", name: "claude_conductor-mic-mode-placement-variants" }));
    expect(from.querySelector(".prompt-from > .proj-face")?.getAttribute("data-proj-face")).toBe("C:\\Projects\\claude_conductor");
    expect(from.querySelector(".prompt-from__name")?.textContent).toBe("mic-mode-placement-variants");
    const strip = box(askersStripHtml([
      { askerId: "j-sub", label: "Claude conductor mic mode placement variants", count: 1, isMain: false, active: true },
      { askerId: "j-ro", label: "Zng app fix header", count: 1, isMain: false, active: false },
    ]));
    const chips = [...strip.querySelectorAll(".prompt-asker")];
    expect(chips.map((c) => c.querySelector(".proj-face")?.getAttribute("data-proj-face"))).toEqual(["C:\\Projects\\claude_conductor", "C:\\Projects\\zng_app"]);
    expect(chips.map((c) => c.querySelector(".prompt-asker__name")?.textContent)).toEqual(["Mic mode placement variants", "Fix header"]);
  });

  it("keeps the name of a chat in no project, whose icon names no repo", () => {
    state.sessions = [row("np", "Conductor no project notes", "C:\\Users\\joe\\conductor-no-project")];
    expect(box(fromChipHtml({ id: "np", name: "Conductor no project notes" })).querySelector(".prompt-from__name")?.textContent).toBe("Conductor no project notes");
  });

  it("keeps a name that does not start with the repo, or is only the repo", () => {
    const el = box(askersStripHtml([
      { askerId: "main-a", label: "Alpha", count: 1, isMain: true, active: true },
      { askerId: "sub-a", label: "Review alpha code", count: 1, isMain: false, active: false },
    ]));
    expect([...el.querySelectorAll(".prompt-asker__name")].map((n) => n.textContent)).toEqual(["Alpha", "Review alpha code"]);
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
