// @vitest-environment jsdom
// asserts: src/shared/chat/project-mentions.ts
// asserts: src/shared/chat/caret-popup/providers/project.ts
// asserts: src/shared/chat/caret-popup/popup.ts
// asserts: src/views/sessions/project-page.ts
// asserts: src/views/sessions/project-main-chats.ts
// asserts: src/views/sessions/active-session-composer.ts

// Joe, 2026-12-29, to Jarvis: "From Jarvis if i do @ i should be able to @ a project"; 2026-12-31 (pc-2062) he picked "#" as the
// character that names a project, "@" stays on files. Typing "#" in Jarvis's box lists the projects (filtered as he types), picking
// one writes "#name", and sending tags the message "For project X (path):" the way the project dashboard's box does, so Jarvis
// starts the work in that repo with no guessing.

import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../src/views/sessions/session-controls", () => ({ selectInChats: vi.fn() }));
vi.mock("../src/shared/transport", async (orig) => ({ ...(await orig()), isRemote: () => false }));
vi.mock("../src/shared/ipc", () => ({ invoke: vi.fn(async () => ({ session_id: "jarvis-1" })) }));

const { state } = await import("../src/views/sessions/state.ts");
const page = await import("../src/views/sessions/project-page.ts");
const { setProjectMainChatsForTest, projectChoices } = await import("../src/views/sessions/project-main-chats.ts");
const { matchProjects, mentionedProjects } = await import("../src/shared/chat/project-mentions.ts");
const { ProjectProvider } = await import("../src/shared/chat/caret-popup/providers/project.ts");
const { CaretSuggestPopup } = await import("../src/shared/chat/caret-popup/popup.ts");

const text = (t) => ({ type: "text", text: t });
const PROJECTS = [
  { name: "sir_rodge", path: "C:/work/sir_rodge" },
  { name: "sir", path: "C:/work/sir" },
  { name: "claude_conductor", path: "C:/work/claude_conductor" },
];

beforeEach(() => {
  state.projectPage = null;
  state.sessions = [{ session_id: "jarvis-1", kind: "interactive", jarvis: true, cwd: "C:/jarvis", project_id: "p-j" }];
  setProjectMainChatsForTest([
    { id: "p-r", path: "C:/work/sir_rodge", name: "sir_rodge", mainChatId: null },
    { id: "p-c", path: "C:/work/claude_conductor", name: "claude_conductor", mainChatId: null },
    { id: "p-n", path: "C:/data/conductor-no-project", name: "No project", mainChatId: null },
  ]);
});

describe("filtering the project list as Joe types", () => {
  it("lists every project for a bare #, name-prefix hits first, then name, then path", () => {
    expect(matchProjects(PROJECTS, "").map((p) => p.name)).toEqual(["sir_rodge", "sir", "claude_conductor"]);
    expect(matchProjects(PROJECTS, "COND").map((p) => p.name)).toEqual(["claude_conductor"]);
    expect(matchProjects(PROJECTS, "rodge").map((p) => p.name)).toEqual(["sir_rodge"]);
    expect(matchProjects(PROJECTS, "work/sir").map((p) => p.name)).toEqual(["sir_rodge", "sir"]);
    expect(matchProjects(PROJECTS, "zzz")).toEqual([]);
  });
});

describe("the picker in the box", () => {
  function mount(getProjects) {
    const anchor = document.createElement("div");
    const ta = document.createElement("textarea");
    anchor.appendChild(ta);
    document.body.appendChild(anchor);
    const popup = new CaretSuggestPopup({ anchor, textarea: ta, providers: [new ProjectProvider(getProjects)] });
    const type = (value) => {
      ta.value = value;
      ta.setSelectionRange(value.length, value.length);
      popup.handleInput();
    };
    return { ta, popup, type, rows: () => anchor.querySelectorAll(".caret-popup .row") };
  }

  it("opens on # with a row per project showing its face and name, narrows as he types, and Enter writes #name", () => {
    const { ta, popup, type, rows } = mount(() => PROJECTS);
    type("fix this in #");
    expect(popup.isOpen()).toBe(true);
    expect(rows()).toHaveLength(3);
    expect(rows()[0].querySelector(".proj-face")).not.toBeNull();
    expect(rows()[0].querySelector(".head").textContent).toBe("#sir_rodge");
    type("fix this in #cond");
    expect(rows()).toHaveLength(1);
    popup.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(ta.value).toBe("fix this in #claude_conductor ");
    expect(popup.isOpen()).toBe(false);
  });

  it("takes a tap on a row", () => {
    const { ta, type, rows } = mount(() => PROJECTS);
    type("#");
    rows()[2].dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    expect(ta.value).toBe("#claude_conductor ");
  });

  it("stays shut while there is no project to list", () => {
    const { popup, type } = mount(() => []);
    type("#");
    expect(popup.isOpen()).toBe(false);
  });

  it("leaves @ to files: it never lists projects, and a # glued to a word is no mention", () => {
    const { popup, type } = mount(() => PROJECTS);
    type("look at @");
    expect(popup.isOpen()).toBe(false);
    type("issue#sir");
    expect(popup.isOpen()).toBe(false);
  });
});

describe("sending a message that names a project", () => {
  it("finds a project by its #name, never a longer name that merely starts the same", () => {
    expect(mentionedProjects("do it in #sir please", PROJECTS).map((p) => p.name)).toEqual(["sir"]);
    expect(mentionedProjects("#sir_rodge then #claude_conductor.", PROJECTS).map((p) => p.name)).toEqual(["sir_rodge", "claude_conductor"]);
    expect(mentionedProjects("mail me#sir.com", PROJECTS)).toEqual([]);
  });

  it("no longer reads @name as a project mention", () => {
    expect(mentionedProjects("do it in @sir please", PROJECTS)).toEqual([]);
  });

  it("is tagged with the project, so Jarvis starts its work in that repo", () => {
    const sent = page.withMentionTags([text("fix the login in #claude_conductor")], projectChoices());
    expect(sent).toHaveLength(2);
    expect(sent[0].text).toBe("For project claude_conductor (C:/work/claude_conductor):\n\n");
    expect(sent[1]).toEqual(text("fix the login in #claude_conductor"));
  });

  it("tags each project it names, and leaves a message that names none untouched", () => {
    const two = page.withMentionTags([text("#claude_conductor and #sir_rodge")], projectChoices());
    expect(two[0].text).toBe("For project claude_conductor (C:/work/claude_conductor):\nFor project sir_rodge (C:/work/sir_rodge):\n\n");
    const none = [text("hello")];
    expect(page.withMentionTags(none, projectChoices())).toBe(none);
  });

  it("skips the project a page already tags, and never offers the No project folder", () => {
    const blocks = [text("#claude_conductor")];
    expect(page.withMentionTags(blocks, projectChoices(), "C:/work/claude_conductor")).toBe(blocks);
    expect(projectChoices().map((p) => p.name)).toEqual(["sir_rodge", "claude_conductor"]);
  });
});
