// @vitest-environment jsdom
// A chat mirrored from a paired machine (Joe's PC chat on his Mac): the Mac clears
// `subchat_of` on the PC's subs (machines::confine_subchat_of) and may not list them at
// all, so the panel cannot place a sub's page in the main chat's family by itself. The
// host already scoped its list to the family, so the panel takes that scoping, while a
// page of a chat on THIS machine still stays out.
// asserts: src/views/sessions/preview-panel-selection.ts
// asserts: src/views/sessions/preview-panel-history.ts
// asserts: src/views/sessions/shared-mockup-scope.ts
import { describe, it, expect, vi, beforeEach } from "vitest";

const calls = [];
const NOW = "2026-12-16T00:00:00.000Z";
const meta = (id, session_id, extra = {}) => ({ id, slug: id, title: id, source: "chat_card", session_id, version: 1, created_at: NOW, shared: false, versions: [], ...extra });
let hostList = [];
let failList = false;
vi.mock("../src/shared/ipc", () => ({
  invoke: (cmd, args) => {
    calls.push({ cmd, args });
    if (cmd === "list_previews") return failList ? Promise.reject(new Error("link lost")) : Promise.resolve(hostList);
    if (cmd === "get_preview") return Promise.resolve({ ...hostList.find((m) => m.id === args.id), html: "<p>x</p>" });
    return Promise.resolve(undefined);
  },
}));

const { PreviewSelection } = await import("../src/views/sessions/preview-panel-selection.ts");
const { previewsOfSession } = await import("../src/views/sessions/preview-panel-history.ts");
const { state } = await import("../src/views/sessions/state.ts");

const PC = { id: "pc", label: "PC", online: true };
const MAC_SIDE = [
  // The mirrored main chat; its sub is not a row here at all (the host's hidden sub).
  { session_id: "pc-main", name: "PC main", machine: PC },
  { session_id: "local-chat", name: "Local" },
];

function selection() {
  const deps = { isOpen: () => true, requestOpen: vi.fn(), markOpenFor: vi.fn() };
  const view = { renderHeader: vi.fn(), renderPage: vi.fn(), renderEmpty: vi.fn() };
  const sel = new PreviewSelection(deps, view);
  sel.switchTo("pc-main");
  return { sel, deps, view };
}

beforeEach(() => {
  calls.length = 0;
  failList = false;
  state.sessions = structuredClone(MAC_SIDE);
  hostList = [meta("shared-1", "pc-main", { shared: true }), meta("sub-page", "pc-sub")];
});

describe("a chat mirrored from a paired machine", () => {
  it("lists a PC sub's page the Mac cannot place in the family, and still drops a local chat's page", () => {
    const list = [...hostList, meta("local-page", "local-chat")];
    expect(previewsOfSession(list, "pc-main").map((m) => m.id)).toEqual(["shared-1", "sub-page"]);
  });

  it("keeps a sub row that is listed as an ordinary chat of the same machine, drops one of another machine", () => {
    state.sessions.push({ session_id: "pc-sub", name: "Sub", machine: PC });
    state.sessions.push({ session_id: "mac2-chat", name: "Other", machine: { id: "mac2", label: "M", online: true } });
    const list = [...hostList, meta("other-machine", "mac2-chat")];
    expect(previewsOfSession(list, "pc-main").map((m) => m.id)).toEqual(["shared-1", "sub-page"]);
  });

  it("a chat that is not mirrored still lists only its own family", () => {
    state.sessions.push({ session_id: "pc-sub", name: "Sub", machine: PC });
    expect(previewsOfSession(hostList, "local-chat")).toEqual([]);
  });

  it("refreshList shows the sub's page in the panel", async () => {
    const { sel } = selection();
    await sel.refreshList();
    expect(sel.snapshots.map((s) => s.id)).toEqual(["shared-1", "sub-page"]);
  });

  it("a live push from a PC sub the host lists is followed, not treated as another chat's", async () => {
    const { sel, deps } = selection();
    await sel.refreshList();
    hostList = [meta("sub-page-2", "pc-sub"), ...hostList];
    sel.onLivePush(meta("sub-page-2", "pc-sub"));
    await vi.waitFor(() => expect(sel.snapshots.map((s) => s.id)).toContain("sub-page-2"));
    expect(deps.markOpenFor).not.toHaveBeenCalled();
  });

  it("a push whose confirm fails is not lost: it dots the chat it came from", async () => {
    const { sel, deps } = selection();
    await sel.refreshList();
    failList = true;
    const orig = console.error;
    console.error = () => {};
    sel.onLivePush(meta("sub-page-3", "pc-sub", { source: "chat" }));
    await vi.waitFor(() => expect(deps.markOpenFor).toHaveBeenCalledWith("pc-sub"));
    console.error = orig;
  });

  it("a confirm that lands late never replaces a newer version of the same page", async () => {
    const { sel } = selection();
    await sel.refreshList();
    hostList = [meta("late", "pc-sub", { version: 2 }), ...hostList];
    sel.onLivePush(meta("late", "pc-sub", { version: 1 }));
    // The v2 push was confirmed first and is in the panel when v1's slower confirm lands.
    sel.snapshots.unshift(meta("late", "pc-sub", { version: 2 }));
    await vi.waitFor(() => expect(calls.filter((c) => c.cmd === "list_previews").length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(sel.snapshots.filter((s) => s.id === "late").map((s) => s.version)).toEqual([2]);
  });

  it("a live push the host does not list for this family is another chat's", async () => {
    const { sel, deps } = selection();
    await sel.refreshList();
    sel.onLivePush(meta("stray", "pc-other", { source: "chat" }));
    await vi.waitFor(() => expect(deps.markOpenFor).toHaveBeenCalledWith("pc-other"));
    expect(sel.snapshots.map((s) => s.id)).not.toContain("stray");
  });
});
