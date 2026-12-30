// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/feed-release.ts
// asserts: src/views/sessions/chat-dashboard/feed-release-lines.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/views/sessions/chat-dashboard/feed-html.ts

// release_shipped (pc-2006 round 5): the gate sub's finish that published a version is a quiet Feed card, placed by Joe's Feed
// settings (default Feed), and opening it shows that version's What's new lines. No finish field carries the version, so it is
// read from the words.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { subCardEvent } = await import("../src/shared/chat/subchat-cards.ts");
const { releaseVersionOf } = await import("../src/shared/chat/dashboard/feed-release.ts");
const { releaseLinesMd } = await import("../src/views/sessions/chat-dashboard/feed-release-lines.ts");
const { rowHtml } = await import("../src/views/sessions/chat-dashboard/feed-html.ts");
const { ENTRIES } = await import("../src/changelog/entries.ts");

const VERSION = ENTRIES[0].version;
const FINISH = {
  id: "finish-gate-1", ts: Date.now() - 60_000, parent_id: "main-1", kind: "finish", sub_id: "gate-1", sub_name: "release-gate", round: 1,
  model: "sonnet", effort: "medium", verdict: `Published ${VERSION}`, tone: "good", text: `Windows and macOS builds are out for ${VERSION}.`,
  points: [], done: [], not_done: [], waiting_on: [], your_move: [], facts: { pushed: true, merged: true, uncommitted: 0 },
};

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

function mount(card) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  r.handleEvent(userEvent("Ship the new version"));
  r.handleEvent(subCardEvent(card));
  return r;
}

function feedOf(card, kinds) {
  const r = mount(card);
  const d = deriveDashboard({ messages: r.messages, plans: r.dashPlans, subCards: r.subCardPool, feedKinds: kinds });
  const zone = [...d.left, ...d.right].find((z) => z.id === "feed");
  return zone ? zone.state : null;
}

const cardsOf = (state) => (state && state.cards ? state.cards : { live: [], hidden: [] });
const shipped = (rows) => rows.filter((x) => x.releaseVersion);
function hCtx(open) {
  return {
    now: Date.now(), open: new Set(open), updOpen: new Set(), visOpen: new Set(), ctxOpen: new Set(), ctx: new Map(), details: new Set(),
    inline: false, sessionId: "main-1", task: () => "", previews: [],
  };
}

describe("the shipped release card", () => {
  it("reads the version from a pushed release finish and from nothing else", () => {
    expect(releaseVersionOf(FINISH)).toBe(VERSION);
    expect(releaseVersionOf({ ...FINISH, facts: { ...FINISH.facts, pushed: false } })).toBeNull();
    expect(releaseVersionOf({ ...FINISH, facts: null })).toBeNull();
    // A plain gate that only names a version in passing has no release word.
    expect(releaseVersionOf({ ...FINISH, sub_name: "merge-gate", verdict: "Merged", text: `Rebased onto ${VERSION}.` })).toBeNull();
    expect(releaseVersionOf({ ...FINISH, verdict: "Published", text: "No number here." })).toBeNull();
  });

  it("names the newest version when the finish mentions two, whichever comes first", () => {
    const said = (text) => releaseVersionOf({ ...FINISH, verdict: "Published", text });
    expect(said("Rebased onto 0.2.175, then published 0.2.176.")).toBe("0.2.176");
    expect(said("Published 0.2.176 (the build before it was 0.2.175).")).toBe("0.2.176");
    expect(said("Replaces 0.2.9 with 0.2.10.")).toBe("0.2.10");
  });

  it("reads the release number, not a tool version named beside it", () => {
    const said = (text) => releaseVersionOf({ ...FINISH, verdict: "Published", text });
    expect(said("Published 0.2.176 with Rust 1.85.0.")).toBe("0.2.176");
    expect(said("Built on Rust 1.85.0, then released 0.2.176.")).toBe("0.2.176");
    // "version" is not a release word: a tool's "version 1.85.0" never outranks the published number.
    expect(said("Rust version 1.85.0 compiled it, published 0.2.176.")).toBe("0.2.176");
    expect(said("Replaces 0.2.9 with 0.2.10.")).toBe("0.2.10");
  });

  it("a release finish that also names a move for Joe is still the quiet release card, with the move as text (a finish is never a Needs you row)", () => {
    const withMove = cardsOf(feedOf({ ...FINISH, not_done: ["Mac not run"], your_move: ["Try the Mac update"] }));
    expect(shipped(withMove.live)).toHaveLength(1);
    expect(withMove.live).toHaveLength(1);
    expect(withMove.live[0].text).toContain("Try the Mac update");
    expect(withMove.live[0].needsJoe).toBeFalsy();
  });

  it("is a live Feed card of kind release_shipped by default, quiet and not asking Joe", () => {
    const rows = shipped(cardsOf(feedOf(FINISH)).live);
    expect(rows).toHaveLength(1);
    const row = rows[0];
    expect([row.releaseVersion, row.feedKind, row.tone, row.verdict]).toEqual([VERSION, "release_shipped", "success", `Published ${VERSION}`]);
    expect(row.needsJoe).toBeFalsy();
    expect(row.reason).toBeNull();
  });

  it("follows Joe's Feed setting: History when he sets it, nowhere when Hidden", () => {
    const toHistory = cardsOf(feedOf(FINISH, { release_shipped: "history" }));
    expect(shipped(toHistory.live)).toHaveLength(0);
    expect(shipped(toHistory.hidden)).toHaveLength(1);
    const away = cardsOf(feedOf(FINISH, { release_shipped: "hidden" }));
    expect(shipped([...away.live, ...away.hidden])).toHaveLength(0);
  });

  it("a release finish that names trouble is a problem card, never the quiet one", () => {
    const trouble = cardsOf(feedOf({ ...FINISH, not_done: ["The macOS build failed"], facts: { merged: false } }));
    expect(shipped(trouble.live)).toHaveLength(0);
    expect(trouble.live).toHaveLength(1);
  });

  it("a release finish that only lists a caveat is still the quiet shipped card, not a loose or a notes card", () => {
    const withCaveat = cardsOf(feedOf({ ...FINISH, not_done: ["The Mac build is not checked"] }));
    expect(shipped(withCaveat.live)).toHaveLength(1);
    expect(withCaveat.live).toHaveLength(1);
  });

  it("opens onto that version's What's new lines, and shows the sub's own words while closed", () => {
    const row = shipped(cardsOf(feedOf(FINISH)).live)[0];
    const title = ENTRIES[0].items[0].title;
    expect(releaseLinesMd(VERSION)).toContain(`**${title}**`);
    const closed = rowHtml(row, hCtx([]));
    expect(closed).toContain("Windows and macOS builds are out");
    expect(closed).not.toContain(title);
    const opened = rowHtml(row, hCtx([row.key]));
    expect(opened).toContain(title);
    expect(opened).not.toContain("Windows and macOS builds are out");
  });

  it("keeps the sub's words when its version has no What's new entry", () => {
    expect(releaseLinesMd("9.9.9")).toBeNull();
    const row = shipped(cardsOf(feedOf({ ...FINISH, verdict: "Published 9.9.9", text: "Out for 9.9.9." })).live)[0];
    expect(row.releaseVersion).toBe("9.9.9");
    expect(rowHtml(row, hCtx([row.key]))).toContain("Out for 9.9.9.");
  });
});
