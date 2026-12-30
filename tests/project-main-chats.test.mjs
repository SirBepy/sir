// @vitest-environment jsdom
// jsdom: sessions-helpers reads settings off `window`; the gate imports the IPC layer.

import { describe, it, expect, beforeEach, vi } from "vitest";

const listProjects = vi.fn();
vi.mock("../src/shared/api.ts", () => ({ api: { listProjects: (...a) => listProjects(...a) } }));

const { adoptSubchatsOn } = await import("../src/views/sessions/permission-modal/gating.ts");
const { loadProjectMainChats, mainChatFor, jarvisRouteFor, jarvisToStartFor, jarvisTag, listedAsProjectMain, setProjectMainChatsForTest, onProjectMainChatsChange } =
  await import("../src/views/sessions/project-main-chats.ts");
const { draftRouteTarget, forceDraftPlain, mountDraftSubchats, unmountDraftSubchats } = await import("../src/views/sessions/draft-subchats.ts");
const { state } = await import("../src/views/sessions/state.ts");

const inst = (over = {}) => ({
  session_id: "s", pid: 1, cwd: "C:/Projects/cv", project_id: "p-cv", kind: "interactive", is_remote: false,
  started_at: "2026-11-12T10:00:00Z", transcript_path: null, name: "chat", ended_at: null, end_reason: null,
  busy: false, awaiting: null, closing: false, subchat_of: null, subchat_finished: false, progress: { plan: null, state_since: null },
  ...over,
});
const PROJECT = { id: "p-cv", path: "C:/Projects/cv", name: "cv-site", mainChatId: "main" };

describe("mainChatFor", () => {
  beforeEach(() => {
    setProjectMainChatsForTest([PROJECT]);
    adoptSubchatsOn("main");
  });

  it("names the pointed chat while it is open and in main-chat mode", () => {
    const main = inst({ session_id: "main", name: "CV redesign" });
    const found = mainChatFor("C:/Projects/cv", [main, inst({ session_id: "other" })]);
    expect(found?.chat.session_id).toBe("main");
    expect(found?.projectName).toBe("cv-site");
  });

  it("matches the folder however it is written", () => {
    const sessions = [inst({ session_id: "main" })];
    expect(mainChatFor("c:\\Projects\\CV\\", sessions)?.chat.session_id).toBe("main");
  });

  it("is none for a closed chat, a closing chat, a chat without the mode, an unknown folder and a sub", () => {
    expect(mainChatFor("C:/Projects/cv", [inst({ session_id: "main", ended_at: "2026-11-12T11:00:00Z" })])).toBeNull();
    expect(mainChatFor("C:/Projects/cv", [inst({ session_id: "main", closing: true })])).toBeNull();
    expect(mainChatFor("C:/Projects/cv", [inst({ session_id: "main", subchat_of: "x" })])).toBeNull();
    expect(mainChatFor("C:/Projects/elsewhere", [inst({ session_id: "main" })])).toBeNull();
    setProjectMainChatsForTest([{ ...PROJECT, mainChatId: "never-main" }]);
    expect(mainChatFor("C:/Projects/cv", [inst({ session_id: "never-main" })])).toBeNull();
  });

  it("is none when the project holds no pointer", () => {
    setProjectMainChatsForTest([{ ...PROJECT, mainChatId: null }]);
    expect(mainChatFor("C:/Projects/cv", [inst({ session_id: "main" })])).toBeNull();
  });
});

describe("listedAsProjectMain", () => {
  const main = inst({ session_id: "main" });
  const second = inst({ session_id: "second", started_at: "2026-11-12T12:00:00Z" });
  const beta = inst({ session_id: "beta", project_id: "p-beta" });
  beforeEach(() => {
    adoptSubchatsOn("main");
    adoptSubchatsOn("beta");
  });

  it("lists the pointed chat and only it in its project", () => {
    setProjectMainChatsForTest([PROJECT, { id: "p-beta", path: "C:/Projects/beta", name: "beta", mainChatId: "beta" }]);
    const all = [main, second, beta];
    expect(listedAsProjectMain(main, all)).toBe(true);
    expect(listedAsProjectMain(second, all)).toBe(false);
    expect(listedAsProjectMain(beta, all)).toBe(true);
  });

  it("ignores a pointer at a chat that is no longer in main-chat mode", () => {
    setProjectMainChatsForTest([{ ...PROJECT, mainChatId: "was-main" }]);
    // `was-main` never had the mode adopted here, so the real main chats still list.
    expect(listedAsProjectMain(second, [inst({ session_id: "was-main" }), second])).toBe(true);
  });

  it("falls back to listing every main chat when the project has no live pointer", () => {
    setProjectMainChatsForTest([{ ...PROJECT, mainChatId: null }]);
    expect(listedAsProjectMain(second, [main, second])).toBe(true);
    setProjectMainChatsForTest([{ ...PROJECT, mainChatId: "gone" }]);
    expect(listedAsProjectMain(second, [main, second])).toBe(true);
    setProjectMainChatsForTest([]);
    expect(listedAsProjectMain(second, [main, second])).toBe(true);
  });
});

describe("draftRouteTarget", () => {
  const config = { model: "opus", effort: "high", subchatsOn: true };

  beforeEach(() => {
    setProjectMainChatsForTest([PROJECT]);
    adoptSubchatsOn("main");
    state.sessions = [inst({ session_id: "main", name: "CV redesign" })];
    state.pendingNewSession = { placeholderId: "p1", projectPath: "C:/Projects/cv", projectName: "cv", config: { ...config }, realId: null, firstMessageSent: false };
  });

  it("sends the first message to the project's main chat", () => {
    expect(draftRouteTarget(config)?.chat.session_id).toBe("main");
  });

  // pc-2100: with no Jarvis and no main chat to take the message the draft used to become a parentless plain
  // chat, which the daemon refuses Jarvis; now the route says the send starts Jarvis (Joe, 2026-12-29: every
  // chat in a project is a Jarvis sub).
  it("with no Jarvis and no main chat the route says it starts Jarvis, never a plain chat", () => {
    state.sessions = [];
    const route = draftRouteTarget(config);
    expect(route?.viaJarvis).toBe(true);
    expect(route?.chat).toBeNull();
    expect(route?.projectName).toBe("cv-site");
    setProjectMainChatsForTest([{ ...PROJECT, mainChatId: null }]);
    state.sessions = [inst({ session_id: "main" })];
    expect(draftRouteTarget(config)?.chat).toBeNull();
  });

  it("starts nothing for a Ctrl+O main chat, Jarvis's own folder, an unknown folder or a card chat", () => {
    state.sessions = [];
    expect(draftRouteTarget({ ...config, newMainChat: true })).toBeNull();
    expect(draftRouteTarget({ ...config, initialMessage: "/pickup" })).toBeNull();
    expect(jarvisToStartFor("C:/Projects/elsewhere", [])).toBeNull();
    setProjectMainChatsForTest([{ id: "p-jarvis", path: "C:/data/jarvis-home", name: "jarvis-home", mainChatId: null }]);
    expect(jarvisToStartFor("C:/data/jarvis-home", [])).toBeNull();
  });

  it("forceDraftPlain makes the open draft a plain chat (a card action typed into it)", () => {
    document.body.innerHTML = `<div id="session-pane"></div>`;
    expect(draftRouteTarget(config)?.chat.session_id).toBe("main");
    forceDraftPlain();
    expect(state.pendingNewSession.config.plainChat).toBe(true);
    expect(draftRouteTarget(state.pendingNewSession.config)).toBeNull();
  });

  it("forceDraftPlain also turns the mode off for a draft with no main chat, so card text never starts one", () => {
    document.body.innerHTML = `<div id="session-pane"></div>`;
    state.sessions = [];
    forceDraftPlain();
    expect(state.pendingNewSession.config.plainChat).toBe(true);
    expect(state.pendingNewSession.config.subchatsOn).toBe(false);
  });

  it("forceDraftPlain works with no pane mounted, since the send does not need one", () => {
    document.body.innerHTML = "";
    forceDraftPlain();
    expect(state.pendingNewSession.config.plainChat).toBe(true);
    expect(draftRouteTarget(state.pendingNewSession.config)).toBeNull();
  });

  it("never swallows a draft that opened with its own message (a card chat, /pickup)", () => {
    expect(draftRouteTarget({ ...config, initialMessage: "/pickup" })).toBeNull();
  });

  it("goes nowhere with Plain chat instead on, for a chat on another machine, or in an unknown folder", () => {
    expect(draftRouteTarget({ ...config, plainChat: true })).toBeNull();
    expect(draftRouteTarget({ ...config, machineId: "peer" })).toBeNull();
    state.pendingNewSession.projectPath = "C:/Projects/elsewhere";
    expect(draftRouteTarget(config)).toBeNull();
  });
});

// Jarvis is the one main chat of every project: a draft in a project goes to it, tagged with the
// project, and the project's own main chat is only the fallback while no Jarvis runs.
describe("a draft goes to Jarvis, tagged with its project", () => {
  const config = { model: "opus", effort: "high", subchatsOn: true };
  const jarvis = inst({ session_id: "jv", jarvis: true, cwd: "C:/data/jarvis-home", project_id: "p-jarvis", name: "Jarvis" });

  beforeEach(() => {
    setProjectMainChatsForTest([PROJECT, { id: "p-jarvis", path: "C:/data/jarvis-home", name: "jarvis-home", mainChatId: "jv" }]);
    adoptSubchatsOn("main");
    adoptSubchatsOn("jv");
    state.sessions = [inst({ session_id: "main", name: "CV redesign" }), jarvis];
    state.pendingNewSession = { placeholderId: "p1", projectPath: "C:/Projects/cv", projectName: "cv", config: { ...config }, realId: null, firstMessageSent: false };
  });

  it("routes a project's draft to Jarvis, naming the project, ahead of the project's own main chat", () => {
    const route = draftRouteTarget(config);
    expect(route?.chat.session_id).toBe("jv");
    expect(route?.viaJarvis).toBe(true);
    expect(route?.projectName).toBe("cv-site");
    expect(jarvisTag("cv-site", "C:/Projects/cv")).toBe("For project cv-site (C:/Projects/cv):");
  });

  it("falls back to the project's own main chat while no Jarvis runs", () => {
    state.sessions = [inst({ session_id: "main" })];
    expect(draftRouteTarget(config)?.chat.session_id).toBe("main");
    expect(draftRouteTarget(config)?.viaJarvis).toBeUndefined();
  });

  it("leaves Jarvis's own folder, an unknown folder, plain chats and other machines alone", () => {
    expect(jarvisRouteFor("C:/data/jarvis-home", state.sessions)).toBeNull();
    expect(jarvisRouteFor("C:/Projects/elsewhere", state.sessions)).toBeNull();
    expect(draftRouteTarget({ ...config, plainChat: true, plainLocked: true })).toBeNull();
    expect(draftRouteTarget({ ...config, machineId: "peer" })).toBeNull();
  });

  // pc-2106: the switch is gone from a Jarvis-bound draft, so a draft saved before that with plain chat on
  // must go to Jarvis again, not stay a parentless plain chat with nothing to undo it.
  it("an old saved draft with plain chat on goes to Jarvis again, and the repaint clears the mark", () => {
    const old = { ...config, plainChat: true };
    state.pendingNewSession.config = old;
    expect(draftRouteTarget(old)?.chat.session_id).toBe("jv");
    document.body.innerHTML = `<div id="session-pane"><div class="composer-shell"></div></div>`;
    const pane = document.getElementById("session-pane");
    mountDraftSubchats(pane, old);
    expect(old.plainChat).toBe(false);
    const route = pane.querySelector(".draft-main-route");
    expect(route.querySelector(".dmr-line").textContent).toBe("Goes to Jarvis, for cv-site");
    expect(route.querySelector(".switch").hidden).toBe(true);
    unmountDraftSubchats(pane);
  });

  it("the same old draft with no Jarvis running and no main chat starts Jarvis too", () => {
    setProjectMainChatsForTest([{ ...PROJECT, mainChatId: null }]);
    state.sessions = [];
    const old = { ...config, plainChat: true };
    state.pendingNewSession.config = old;
    expect(draftRouteTarget(old)?.chat).toBeNull();
    expect(draftRouteTarget(old)?.viaJarvis).toBe(true);
    document.body.innerHTML = `<div id="session-pane"><div class="composer-shell"></div></div>`;
    const pane = document.getElementById("session-pane");
    mountDraftSubchats(pane, old);
    expect(old.plainChat).toBe(false);
    expect(pane.querySelector(".draft-main-route .dmr-line").textContent).toBe("Goes to Jarvis, for cv-site");
    unmountDraftSubchats(pane);
  });

  // A card action forces a plain chat because its text is third-party: the repaint must not hand it to Jarvis.
  it("keeps a forced plain draft plain through a repaint", () => {
    document.body.innerHTML = `<div id="session-pane"><div class="composer-shell"></div></div>`;
    const pane = document.getElementById("session-pane");
    mountDraftSubchats(pane, state.pendingNewSession.config);
    forceDraftPlain();
    expect(state.pendingNewSession.config.plainChat).toBe(true);
    mountDraftSubchats(pane, state.pendingNewSession.config);
    expect(state.pendingNewSession.config.plainChat).toBe(true);
    expect(draftRouteTarget(state.pendingNewSession.config)).toBeNull();
    unmountDraftSubchats(pane);
  });

  // Joe, 2026-12-29: every chat in a project is a Jarvis sub, so the draft offers no
  // "plain chat, not via Jarvis" way out; the line only says where the message goes.
  it("has no Plain chat switch while the draft goes to Jarvis", () => {
    document.body.innerHTML = `<div id="session-pane"><div class="composer-shell"></div></div>`;
    const pane = document.getElementById("session-pane");
    mountDraftSubchats(pane, state.pendingNewSession.config);
    const route = pane.querySelector(".draft-main-route");
    expect(route.hidden).toBe(false);
    expect(route.querySelector(".dmr-line").textContent).toBe("Goes to Jarvis, for cv-site");
    expect(route.querySelector(".switch").hidden).toBe(true);
    expect(route.querySelector(".dmr-switch-label").hidden).toBe(true);
    // The project's own main chat (Jarvis not running) keeps its switch.
    state.sessions = [inst({ session_id: "main", name: "CV redesign" })];
    mountDraftSubchats(pane, state.pendingNewSession.config);
    expect(pane.querySelector(".draft-main-route .switch").hidden).toBe(false);
    // No Jarvis and no main chat: the line still says Jarvis (the send starts it) and offers no way out.
    setProjectMainChatsForTest([{ ...PROJECT, mainChatId: null }]);
    state.sessions = [];
    mountDraftSubchats(pane, state.pendingNewSession.config);
    expect(pane.querySelector(".draft-main-route .dmr-line").textContent).toBe("Goes to Jarvis, for cv-site");
    expect(pane.querySelector(".draft-main-route .switch").hidden).toBe(true);
    unmountDraftSubchats(pane);
  });

  it("never routes to a Jarvis that is closing or ended", () => {
    expect(jarvisRouteFor("C:/Projects/cv", [{ ...jarvis, closing: true }])).toBeNull();
    expect(jarvisRouteFor("C:/Projects/cv", [{ ...jarvis, ended_at: "2026-12-28T00:00:00Z" }])).toBeNull();
  });
});

describe("loadProjectMainChats", () => {
  it("reads each project's pointer and tells listeners", async () => {
    listProjects.mockResolvedValue([{ id: "p-cv", path: "C:/Projects/cv", name: "cv-site", main_chat_id: "main" }]);
    const seen = vi.fn();
    const stop = onProjectMainChatsChange(seen);
    await loadProjectMainChats();
    stop();
    expect(seen).toHaveBeenCalledTimes(1);
    adoptSubchatsOn("main");
    expect(mainChatFor("C:/Projects/cv", [inst({ session_id: "main" })])?.chat.session_id).toBe("main");
  });

  it("keeps what it had when the read fails", async () => {
    setProjectMainChatsForTest([PROJECT]);
    adoptSubchatsOn("main");
    listProjects.mockRejectedValue(new Error("link down"));
    await loadProjectMainChats();
    expect(mainChatFor("C:/Projects/cv", [inst({ session_id: "main" })])?.chat.session_id).toBe("main");
  });
});
