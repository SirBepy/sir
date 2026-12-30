// @vitest-environment jsdom
// The Jarvis chat's Preview panel lists the pages of every project's chats (Joe, 2026-12-30), each row naming its
// project and chat, while a project chat's panel keeps listing only its own family. The read names no chat for Jarvis,
// so the daemon answers with the whole store.
// asserts: src/views/sessions/preview-panel-selection.ts
// asserts: src/views/sessions/preview-panel-history.ts
// asserts: src/views/sessions/preview-panel-header.ts
// asserts: src/views/sessions/shared-mockup-scope.ts
// asserts: src/views/sessions/shared-mockup-bar.ts
// asserts: src/views/sessions/chat-dashboard/feed-html.ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const calls = [];
const NOW = "2026-12-30T00:00:00.000Z";
const meta = (id, session_id, extra = {}) => ({ id, slug: id, title: id, source: "chat_card", session_id, version: 1, created_at: NOW, shared: false, versions: [], ...extra });
let store = [];
vi.mock("../src/shared/ipc", () => ({
  invoke: (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "list_previews") return Promise.resolve(store);
    if (cmd === "get_preview") return Promise.resolve({ ...store.find((m) => m.id === args.id), html: "<p>x</p>" });
    return Promise.resolve(undefined);
  },
}));

const { PreviewSelection } = await import("../src/views/sessions/preview-panel-selection.ts");
const { previewsOfSession, togglePvPicker, closePvHistory, groupByProject } = await import("../src/views/sessions/preview-panel-history.ts");
const { projectTagOf, scopeArg, isHubScope } = await import("../src/views/sessions/shared-mockup-scope.ts");
const { renderKindTag } = await import("../src/views/sessions/shared-mockup-bar.ts");
const { renderShell, renderHeader } = await import("../src/views/sessions/preview-panel-header.ts");
const { previewOfRow } = await import("../src/views/sessions/chat-dashboard/feed-html.ts");
const { state } = await import("../src/views/sessions/state.ts");

const inst = (session_id, extra = {}) => ({ session_id, name: session_id, kind: "interactive", cwd: `C:/p/${session_id}`, project_id: session_id, ...extra });

beforeEach(() => {
  calls.length = 0;
  state.sessions = [
    inst("jarvis", { jarvis: true, cwd: "C:/jarvis", name: "Jarvis" }),
    inst("zng-main", { cwd: "C:/p/zng-app", project_id: "zng", name: "Earnin compare" }),
    inst("hub-main", { cwd: "C:/p/hubbub", project_id: "hub", name: "Besties run" }),
    inst("hub-sub", { cwd: "C:/p/hubbub", project_id: "hub", name: "Live run", subchat_of: "hub-main" }),
  ];
  store = [meta("zng-page", "zng-main"), meta("hub-page", "hub-sub"), meta("own-page", "jarvis"), meta("terminal-page", null)];
});

function selection(scope, open = true) {
  const deps = { isOpen: () => open, requestOpen: vi.fn(), markOpenFor: vi.fn() };
  const view = { renderHeader: vi.fn(), renderPage: vi.fn(), renderEmpty: vi.fn() };
  const sel = new PreviewSelection(deps, view);
  sel.switchTo(scope);
  return { sel, deps, view };
}

describe("the Jarvis panel lists every project's pages", () => {
  it("names no chat on the read and lists each project's chats and subs, not a page of no chat", async () => {
    const { sel } = selection("jarvis");
    await sel.refreshList();
    expect(calls.find((c) => c.cmd === "list_previews").args).toEqual({ sessionId: null });
    expect(sel.snapshots.map((s) => s.id)).toEqual(["zng-page", "hub-page", "own-page"]);
    expect(calls.find((c) => c.cmd === "get_preview").args).toEqual({ id: "zng-page", sessionId: null });
  });

  it("opens another project's page by id", async () => {
    const { sel } = selection("jarvis");
    await sel.refreshList({ selectId: "hub-page" });
    expect(sel.selected?.id).toBe("hub-page");
  });

  it("a project chat's panel still lists only its own family and names its main chat", async () => {
    const { sel } = selection("hub-sub");
    await sel.refreshList();
    expect(calls.find((c) => c.cmd === "list_previews").args).toEqual({ sessionId: "hub-main" });
    expect(previewsOfSession(store, "hub-sub").map((m) => m.id)).toEqual(["hub-page"]);
    expect(previewsOfSession(store, "zng-main").map((m) => m.id)).toEqual(["zng-page"]);
    expect(scopeArg("zng-main")).toBe("zng-main");
    expect(isHubScope("zng-main")).toBe(false);
  });

  it("another project's live push joins the list but never opens the closed panel; Jarvis's own does", () => {
    const { sel, deps } = selection("jarvis", false);
    sel.onLivePush(meta("far", "zng-main", { source: "chat" }));
    expect(sel.snapshots.map((s) => s.id)).toEqual(["far"]);
    expect(deps.requestOpen).not.toHaveBeenCalled();
    expect(deps.markOpenFor).not.toHaveBeenCalled();
    sel.onLivePush(meta("mine", "jarvis", { source: "chat" }));
    expect(deps.requestOpen).toHaveBeenCalledWith("mine");
  });

  it("an open panel does not jump to another project's push while a page is in view", async () => {
    const { sel } = selection("jarvis");
    await sel.refreshList();
    const inView = sel.selected.id;
    sel.onLivePush(meta("later", "hub-main", { source: "chat" }));
    expect(sel.selected.id).toBe(inView);
    expect(sel.unseenIds.has("later")).toBe(true);
  });
});

describe("a page says which project and chat pushed it", () => {
  it("projectTagOf names the project by its folder and the chat by its name, and none for a closed chat", () => {
    expect(projectTagOf("hub-sub")).toMatchObject({ project: "hubbub", chat: "Live run", chatId: "hub-sub", cwd: "C:/p/hubbub" });
    expect(projectTagOf("gone")).toBeNull();
    expect(projectTagOf(null)).toBeNull();
  });

  it("groupByProject puts a project's chats and subs in one group, newest project first, and a closed chat's page in the last", () => {
    const groups = groupByProject([...store.slice(0, 3), meta("old", "gone-chat"), meta("hub-main-page", "hub-main")]);
    expect(groups.map((g) => g.tag?.project ?? null)).toEqual(["zng-app", "hubbub", "jarvis", null]);
    expect(groups[1].pages.map((p) => p.id)).toEqual(["hub-page", "hub-main-page"]);
  });

  const text = () => [...document.querySelectorAll(".pv-history-popover button")].map((r) => r.textContent.replace(/\s+/g, " ").trim());
  const deps = (scope, snaps, selectedId, picked = []) => ({ getScope: () => scope, getSnapshots: () => snaps, getSelectedId: () => selectedId, getSelectedVersion: () => null, onSelectPreview: (id) => picked.push(id), onSelectVersion() {} });
  const anchor = () => {
    const a = document.createElement("button");
    document.body.appendChild(a);
    return a;
  };

  it("the project picker lists a row per project with its page count, and a pick opens that project's newest page", () => {
    const picked = [];
    togglePvPicker("projects", anchor(), deps("jarvis", [...store.slice(0, 3), meta("hub-new", "hub-main")], undefined, picked));
    const rows = text();
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("zng-app");
    expect(rows[0]).toContain("1 page");
    expect(rows.find((r) => r.includes("hubbub"))).toContain("2 pages");
    document.querySelectorAll(".pv-proj")[1].click();
    expect(picked).toEqual(["hub-page"]);
    expect(document.querySelector(".pv-history-popover")).toBeNull();
  });

  it("the page picker lists only the pages of the project in view, each with the chat that pushed it", () => {
    const picked = [];
    const snaps = [...store.slice(0, 3), meta("hub-new", "hub-main")];
    togglePvPicker("previews", anchor(), deps("jarvis", snaps, "hub-page", picked));
    const rows = text();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain("hub-page");
    expect(rows[0]).toContain("Live run");
    expect(rows[1]).toContain("Besties run");
    document.querySelectorAll(".pv-snap[data-id]")[1].click();
    expect(picked).toEqual(["hub-new"]);
  });

  it("a project chat's picker is still one flat list of its own pages", () => {
    togglePvPicker("previews", anchor(), deps("zng-main", [store[0]], undefined));
    expect(document.querySelectorAll(".pv-proj").length).toBe(0);
    expect(document.querySelectorAll(".pv-snap[data-id]").length).toBe(1);
    closePvHistory();
  });

  it("the header has a project picker showing the project's face in the Jarvis panel, and none in a project chat", () => {
    const root = document.createElement("div");
    renderShell(root);
    const snaps = store.slice(0, 3);
    const sel = (sessionId, selected) => ({ sessionId, snapshots: snaps, selected, selectedVersion: null, unseenIds: new Set() });
    renderHeader(root, sel("jarvis", snaps[1]));
    const proj = root.querySelector(".pv-pick-proj");
    expect(proj.hidden).toBe(false);
    expect(proj.querySelector("[data-proj-face]").dataset.projFace).toBe("C:/p/hubbub");
    expect(proj.hasAttribute("data-single")).toBe(false);
    // One page in that project: the name is a label, the project still opens a list.
    expect(root.querySelector(".pv-pick-name").hasAttribute("data-single")).toBe(true);
    // Another project's push is reached through the project picker's dot, the project's own through the name's.
    renderHeader(root, { ...sel("jarvis", snaps[1]), unseenIds: new Set(["zng-page"]) });
    expect(proj.hasAttribute("data-new")).toBe(true);
    expect(root.querySelector(".pv-pick-name").hasAttribute("data-new")).toBe(false);
    renderHeader(root, sel("zng-main", snaps[0]));
    expect(proj.hidden).toBe(true);
  });

  it("no tag names the project beside the header's pickers for another project's page", () => {
    const root = document.createElement("div");
    root.innerHTML = `<button class="pv-back"></button><span class="pv-kind" hidden>x</span>`;
    renderKindTag(root, { ...meta("zng-page", "zng-main"), html: "" }, false, "jarvis");
    expect(root.querySelector(".pv-kind").hidden).toBe(true);
    expect(root.querySelector(".pv-back").hidden).toBe(true);
  });
});

describe("a Feed row names the page it means", () => {
  const pages = [meta("a-new", "other-main", { slug: "compare" }), meta("a-old", "zng-main", { slug: "compare" })];
  it("prefers the row's own project chat or sub over a newer page of the same slug", () => {
    expect(previewOfRow(pages, { previewSlug: "compare", writer: { id: null, name: "zng", own: false }, ask: { chatId: "zng-main" } })?.id).toBe("a-old");
    expect(previewOfRow(pages, { previewSlug: "compare", writer: { id: "other-main", name: "x", own: false } })?.id).toBe("a-new");
  });
  it("falls back to the newest of the slug, and none for a slug nobody pushed", () => {
    expect(previewOfRow(pages, { previewSlug: "compare", writer: { id: null, name: "", own: false } })?.id).toBe("a-new");
    expect(previewOfRow(pages, { previewSlug: "nope", writer: { id: null, name: "", own: false } })).toBeUndefined();
  });
});
