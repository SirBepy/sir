// @vitest-environment jsdom
// The Jarvis chat's Preview panel lists the pages of every project's chats (Joe, 2026-12-30), each row naming its
// project and chat, while a project chat's panel keeps listing only its own family. The read names no chat for Jarvis,
// so the daemon answers with the whole store.
// asserts: src/views/sessions/preview-panel-selection.ts
// asserts: src/views/sessions/preview-panel-history.ts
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

  it("the Jarvis picker asks for the project first, then lists that project's pages with their chats", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    const snaps = store.slice(0, 3);
    const picked = [];
    const text = () => [...document.querySelectorAll(".pv-history-popover button")].map((r) => r.textContent.replace(/\s+/g, " ").trim());
    togglePvPicker("previews", anchor, { getScope: () => "jarvis", getSnapshots: () => snaps, getSelectedId: () => undefined, getSelectedVersion: () => null, onSelectPreview: (id) => picked.push(id), onSelectVersion() {} });
    // Step one: a row per project, no page yet.
    const projects = text();
    expect(projects).toHaveLength(3);
    expect(projects[0]).toContain("zng-app");
    expect(projects[0]).toContain("1 page");
    expect(document.querySelectorAll(".pv-proj").length).toBe(3);
    expect(document.querySelector("[data-id]")).toBeNull();
    // Step two: the project's pages under a back row; the popover stays open.
    document.querySelectorAll(".pv-proj")[1].click();
    expect(document.querySelector(".pv-history-popover")).not.toBeNull();
    const pages = text();
    expect(pages[0]).toContain("hubbub");
    expect(pages[1]).toContain("hub-page");
    expect(pages[1]).toContain("Live run");
    // Back returns to the projects.
    document.querySelector(".pv-hub-back").click();
    expect(document.querySelectorAll(".pv-proj").length).toBe(3);
    document.querySelectorAll(".pv-proj")[0].click();
    document.querySelector(".pv-snap[data-id]").click();
    expect(picked).toEqual(["zng-page"]);
    expect(document.querySelector(".pv-history-popover")).toBeNull();
  });

  it("a project chat's picker is still one flat list of its own pages", () => {
    const anchor = document.createElement("button");
    document.body.appendChild(anchor);
    togglePvPicker("previews", anchor, { getScope: () => "zng-main", getSnapshots: () => [store[0]], getSelectedId: () => undefined, getSelectedVersion: () => null, onSelectPreview() {}, onSelectVersion() {} });
    expect(document.querySelectorAll(".pv-proj").length).toBe(0);
    expect(document.querySelectorAll(".pv-snap[data-id]").length).toBe(1);
    closePvHistory();
  });

  it("the header chip names the project and chat for another project's page, and nothing for Jarvis's own", () => {
    const root = document.createElement("div");
    root.innerHTML = `<button class="pv-back"></button><span class="pv-kind" hidden></span>`;
    renderKindTag(root, { ...meta("zng-page", "zng-main"), html: "" }, false, "jarvis");
    const kind = root.querySelector(".pv-kind");
    expect(kind.hidden).toBe(false);
    expect(kind.className).toContain("from-project");
    expect(kind.textContent).toContain("zng-app");
    expect(kind.textContent).toContain("Earnin compare");
    renderKindTag(root, { ...meta("own-page", "jarvis"), html: "" }, false, "jarvis");
    expect(kind.hidden).toBe(true);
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
