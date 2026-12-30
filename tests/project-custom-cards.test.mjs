// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/chat-dashboard/project-scope-source.ts
// asserts: src/views/sessions/chat-dashboard/custom-cards-card.ts
// asserts: src/views/sessions/chat-dashboard/dashboard-zones.ts
// asserts: src/views/sessions/project-dashboard/dash-cards.ts
// asserts: src/views/settings/subviews/chat-defaults/chat-defaults.ts

// Joe, 2026-12-30 (mock "Project page additions"): the merged project page draws the cards chats made for the project, each its own
// card under the Ship card, from the project's daemon snapshot; a card past its refresh interval re-runs itself.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const invoke = vi.fn();
vi.mock("../src/shared/ipc", () => ({ invoke: (...a) => invoke(...a) }));
vi.mock("../src/shared/api", () => ({ api: { openExternal: vi.fn(() => Promise.resolve()) } }));
vi.mock("../src/shared/toast", () => ({ showToast: vi.fn() }));
// The run-a-chat button's launcher drags in the whole sessions view; the card only hands it the message.
const startCardChat = vi.fn();
vi.mock("../src/views/sessions/project-dashboard/dash-actions", () => ({ startCardChat: (...a) => startCardChat(...a) }));

const { deriveDashboard, SECTION_DEFAULTS } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { ProjectStatsSource } = await import("../src/views/sessions/chat-dashboard/project-scope-source.ts");
const { CustomCardsCard, CARD_STALE_CHECK_MS } = await import("../src/views/sessions/chat-dashboard/custom-cards-card.ts");
const { renderZone } = await import("../src/views/sessions/chat-dashboard/dashboard-zones.ts");

const NO_LISTS = { servers: [], plan: [], scheduled: [], due: null };
const NOW = new Date(2026, 11, 30, 15, 0, 0).getTime();
const scope = { key: "project:x", cwd: "C:/work/a", projectId: "p-a", machineId: null, name: "a", chatIds: new Set(["sub-a"]) };
const result = (over = {}) => ({ fetched_at_ms: Date.now(), error: null, stats: [], rows: [], headline: null, headline_tone: null, progress: null, segments: null, ...over });
const card = (id, title, over = {}, res = result()) => ({
  config: { id, title, enabled: true, refresh_secs: null, action: null, scope: { kind: "project", id: "p-a" }, source: { kind: "http", method: "GET", url: "x", headers: {}, body: null }, display: { kind: "stats", items: [] }, ...over },
  result: res,
});
const input = (over = {}) => ({
  messages: [], plans: [], now: NOW, sessionId: "jarvis-1", mainChat: true,
  jarvis: { asks: [], projects: [], faces: {}, look: "p1" }, projectScope: scope, ...over,
});
const stats = (cards) => ({ ...NO_LISTS, todoStats: null, ship: [], cards });
const rightIds = (d) => d.right.map((z) => z.id);

describe("the Chat-made cards zone", () => {
  it("sits in the right column under the Ship card and over the Attachments card, with the enabled cards in order", () => {
    const repo = { cwd: "C:/work/a", name: "a", branch: "master", ahead: 0, behind: 0, has_upstream: true, dirty_count: 0, recent_commits: [] };
    const d = deriveDashboard(input({ projectStats: { ...NO_LISTS, todoStats: null, ship: [repo], cards: [card("c1", "One"), card("c2", "Two", { enabled: false }), card("c3", "Three")] } }));
    const ids = rightIds(d);
    expect(ids.indexOf("cards")).toBeGreaterThan(ids.indexOf("ship"));
    expect(d.right.find((z) => z.id === "cards").state.cards.map((v) => v.config.id)).toEqual(["c1", "c3"]);
  });

  it("is not drawn before the first read lands, for a project with no enabled card, off a project's page, or when Joe switched it off", () => {
    expect(rightIds(deriveDashboard(input()))).not.toContain("cards");
    expect(rightIds(deriveDashboard(input({ projectStats: stats([]) })))).not.toContain("cards");
    expect(rightIds(deriveDashboard(input({ projectStats: stats([card("c1", "One", { enabled: false })]) })))).not.toContain("cards");
    expect(rightIds(deriveDashboard(input({ projectScope: undefined, projectStats: stats([card("c1", "One")]) })))).not.toContain("cards");
    expect(rightIds(deriveDashboard(input({ projectStats: stats([card("c1", "One")]), sections: { cards: false } })))).not.toContain("cards");
  });

  it("is on by default in Settings' section switches and draws a host for the card class", () => {
    expect(SECTION_DEFAULTS.cards).toBe(true);
    expect(renderZone("cards", { cards: [] }, { ui: {}, busy: false })).toContain('class="cc-host"');
  });
});

describe("ProjectStatsSource cards", () => {
  beforeEach(() => invoke.mockReset());

  it("carries the snapshot's cards beside the todo stats and ship rows, and an empty list when it has none", async () => {
    invoke.mockResolvedValue({ cards: [card("c1", "One")] });
    const changed = vi.fn();
    const src = new ProjectStatsSource(changed);
    src.side("C:/work/a");
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(src.side("C:/work/a").cards[0].config.title).toBe("One");
    invoke.mockResolvedValue({});
    src.side("C:/work/b");
    await vi.waitFor(() => expect(src.side("C:/work/b")).toBeDefined());
    expect(src.side("C:/work/b")).toEqual({ ...NO_LISTS, todoStats: null, ship: [], cards: [] });
  });
});

describe("CustomCardsCard", () => {
  let host;
  let cc;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    invoke.mockReset();
    startCardChat.mockReset();
    host = document.createElement("div");
    document.body.appendChild(host);
    cc = new CustomCardsCard();
  });
  afterEach(() => {
    cc.detach();
    host.remove();
    vi.useRealTimers();
  });
  const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
  const titles = () => [...host.querySelectorAll(".cdash-h-t")].map((n) => n.textContent);

  it("draws one card per enabled card, each with its stats and when it was fetched", () => {
    const fresh = card("c1", "One", {}, result({ stats: [{ label: "Open", value: "7" }], fetched_at_ms: Date.now() - 6 * 60_000 }));
    cc.update(host, { cards: [fresh, card("c2", "Two")] }, "C:/work/a", "a");
    expect(titles()).toEqual(["One", "Two"]);
    expect(host.querySelector('[data-card-id="c1"] .pd-kv').textContent).toContain("7");
    expect(host.querySelector('[data-card-id="c1"] .pd-fetched').textContent).toBe("fetched 6m ago");
  });

  it("re-runs a card older than its refresh interval and shows the new result in place", async () => {
    invoke.mockResolvedValue(result({ stats: [{ label: "Open", value: "new" }] }));
    const stale = card("c1", "One", {}, result({ stats: [{ label: "Open", value: "old" }], fetched_at_ms: Date.now() - 3_600_000 }));
    cc.update(host, { cards: [stale, card("c2", "Two")] }, "C:/work/a", "a");
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("dashboard_card_refresh", { id: "c1" });
    expect(host.querySelector('[data-card-id="c1"] .pd-kv').textContent).toContain("new");
    // A re-derive with the same old snapshot keeps the newer result and does not run the card again.
    cc.update(host, { cards: [stale, card("c2", "Two")] }, "C:/work/a", "a");
    await flush();
    expect(host.querySelector('[data-card-id="c1"] .pd-kv').textContent).toContain("new");
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("waits a failed card's own interval before trying it again, then checks on the sweep timer", async () => {
    invoke.mockRejectedValue(new Error("boom"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stale = card("c1", "One", { refresh_secs: 300 }, result({ fetched_at_ms: Date.now() - 3_600_000 }));
    cc.update(host, { cards: [stale] }, "C:/work/a", "a");
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(CARD_STALE_CHECK_MS);
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(300_000);
    await flush();
    expect(invoke).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("leaves a fresh card alone and refreshes one on its button, keeping the frame of an html card across a refresh", async () => {
    const html = card("c1", "Page", { display: { kind: "html", template: "<b>hi</b>" } }, result({ data: { a: 1 } }));
    cc.update(host, { cards: [html] }, "C:/work/a", "a");
    await flush();
    expect(invoke).not.toHaveBeenCalled();
    const frame = host.querySelector("iframe.pd-html-frame");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    invoke.mockResolvedValue(result({ data: { a: 1 } }));
    host.querySelector(".pd-ib").click();
    await flush();
    expect(invoke).toHaveBeenCalledWith("dashboard_card_refresh", { id: "c1" });
    expect(host.querySelector("iframe.pd-html-frame")).toBe(frame);
  });

  it("hands a card's run button to the chat launcher with the card's data, for this project", () => {
    const withAction = card("c1", "One", { action: { label: "Run it", command: "/run-it" } }, result({ headline: "3 left" }));
    cc.update(host, { cards: [withAction] }, "C:/work/a", "a");
    host.querySelector("[data-pd-action]").click();
    const [, repo, message] = startCardChat.mock.calls[0];
    expect(repo).toEqual({ cwd: "C:/work/a", name: "a" });
    expect(message).toContain("/run-it");
    expect(message).toContain("3 left");
  });

  it("draws nothing once detached and forgets another project's results", async () => {
    invoke.mockResolvedValue(result({ stats: [{ label: "Open", value: "new" }] }));
    const stale = card("c1", "One", {}, result({ stats: [{ label: "Open", value: "old" }], fetched_at_ms: Date.now() - 3_600_000 }));
    cc.update(host, { cards: [stale] }, "C:/work/a", "a");
    await flush();
    cc.update(host, { cards: [stale] }, "C:/work/b", "b");
    expect(host.querySelector('[data-card-id="c1"] .pd-kv').textContent).toContain("old");
    cc.detach();
    expect(host.children.length).toBe(0);
  });

  it("stops a sweep when the page moves to another project, and does not re-run a card whose manual refresh failed", async () => {
    let release;
    invoke.mockImplementation(() => new Promise((r) => { release = r; }));
    const a = card("a1", "A1", {}, result({ fetched_at_ms: Date.now() - 3_600_000 }));
    const b = card("a2", "A2", {}, result({ fetched_at_ms: Date.now() - 3_600_000 }));
    cc.update(host, { cards: [a, b] }, "C:/work/a", "a");
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    cc.update(host, { cards: [] }, "C:/work/b", "b");
    release(result());
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);

    invoke.mockReset();
    invoke.mockRejectedValue(new Error("boom"));
    const c = card("c1", "C1", {}, result({ fetched_at_ms: Date.now() - 3_600_000 }));
    cc.detach();
    cc.update(host, { cards: [c] }, "C:/work/c", "c");
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
    cc.update(host, { cards: [c] }, "C:/work/c", "c");
    await flush();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
