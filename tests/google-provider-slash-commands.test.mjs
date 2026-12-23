// @vitest-environment jsdom
// asserts: src/shared/chat/provider-commands.ts, src/shared/chat/event-store-delivery.ts, src/shared/chat/caret-popup/providers/slash.ts, src/shared/chat/caret-popup/popup.ts, src/views/sessions/statusbar-chips.ts
//
// A Google chat's slash popup (Joe's D8 picks, docs/design/gemini-provider-ui/decisions.md): agy's own
// commands arrive as an `available_commands` notification and feed the popup instead of the transcript; a
// shared skill opens everywhere with no mark; a provider's own built-in wears that provider's mark and, in
// the other provider's chat, is listed last, dimmed and cannot be picked. Nothing is ever hidden. The model
// chip swaps its robot for Google's mark on a Google chat.

import { describe, it, expect, vi, beforeEach } from "vitest";

const entry = (name, extra = {}) => ({ name, args: null, description: `${name} does a thing`, source: { kind: "user-skill" }, path: null, menu_hidden: false, scope_key: null, off_here: false, provider: null, ...extra });
const builtin = (name, provider) => entry(name, { source: { kind: "builtin" }, provider });
let daemonList = [];
vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn(async () => daemonList) }));
vi.mock("../src/shared/transport.ts", () => ({ getTransport: () => ({ listen: async () => () => {} }) }));

const { SlashProvider } = await import("../src/shared/chat/caret-popup/providers/slash.ts");
const { CaretSuggestPopup } = await import("../src/shared/chat/caret-popup/popup.ts");
const pc = await import("../src/shared/chat/provider-commands.ts");
const { DeliveryPolicy } = await import("../src/shared/chat/event-store-delivery.ts");
const { setCachedAccounts } = await import("../src/shared/accounts-cache.ts");
const { renderChip } = await import("../src/views/sessions/statusbar-chips.ts");

const body = (...cmds) => JSON.stringify(cmds.map(([name, description, args]) => ({ name, description, args })));
const names = (p, q = "/") => p.query(q).map((e) => e.name);

beforeEach(() => {
  daemonList = [];
  setCachedAccounts([]);
  for (const sid of ["g1", "g2"]) pc.clearProviderCommands(sid);
});

describe("parseProviderCommands", () => {
  it("keeps name, description and hint as Google's own entries and drops a nameless or malformed one", () => {
    const out = pc.parseProviderCommands(JSON.stringify([{ name: "boost", description: "Deep reasoning", args: "<task>" }, { description: "no name" }, null, { name: "  " }]));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ name: "boost", description: "Deep reasoning", args: "<task>", provider: "google", source: { kind: "builtin" }, menu_hidden: false, off_here: false });
  });

  it("answers a body that is no list with nothing", () => {
    expect(pc.parseProviderCommands("not json")).toEqual([]);
    expect(pc.parseProviderCommands('{"a":1}')).toEqual([]);
  });
});

describe("the available_commands notification", () => {
  it("is taken by the event store, stored per session and never becomes a transcript row", () => {
    const delivery = new DeliveryPolicy(new Map([["g1", { events: [], subscribers: new Set(), recent: [], streamAcc: null }]]), () => {});
    const taken = delivery.deliver("g1", { type: "notification", kind: "available_commands", body: body(["boost", "Deep reasoning"]) }, "runner");
    expect(taken).toBe(false);
    expect(pc.providerCommands("g1").map((e) => e.name)).toEqual(["boost"]);
    expect(pc.providerCommands("g2")).toEqual([]);
  });
});

describe("the list's lifetime and the transcript", () => {
  it("an ended session drops its list, and a Google popup re-reads only for its own session", async () => {
    const { sessionEvents } = await import("../src/shared/chat/event-store.ts");
    pc.setProviderCommands("g1", pc.parseProviderCommands(body(["boost", "Deep reasoning"])));
    sessionEvents.evictEnded("g1");
    expect(pc.providerCommands("g1")).toEqual([]);

    const p = new SlashProvider();
    p.setChat(() => ({ provider: "google", sessionId: "g1" }));
    const notify = vi.fn();
    p.onReady(notify);
    await p.start(null);
    pc.setProviderCommands("g2", pc.parseProviderCommands(body(["swarm", "Many"])));
    expect(notify).not.toHaveBeenCalled();
    pc.setProviderCommands("g1", pc.parseProviderCommands(body(["boost", "Deep reasoning"])));
    expect(notify).toHaveBeenCalledTimes(1);
    p.stop();
  });

  it("a replayed or reloaded available_commands notification never becomes a transcript row", async () => {
    const { eventToRenderedMessage } = await import("../src/shared/chat/chat-event-to-message.ts");
    const ev = { type: "notification", kind: "available_commands", body: body(["boost", "Deep reasoning"]) };
    expect(eventToRenderedMessage(ev)).toBeNull();
    expect(eventToRenderedMessage({ type: "notification", kind: "other", body: "hi" })).not.toBeNull();
  });
});

describe("SlashProvider in a Google chat", () => {
  it("lists agy's commands with a coloured Google mark, and a shared skill of the same name wins without one", async () => {
    daemonList = [entry("commit"), builtin("compact", null), builtin("security-review", "claude")];
    pc.setProviderCommands("g1", pc.parseProviderCommands(body(["boost", "Deep reasoning"], ["commit", "agy's own commit"])));
    const p = new SlashProvider();
    p.setChat(() => ({ provider: "google", sessionId: "g1" }));
    await p.start(null);
    const hits = p.query("/");
    // Usable first (shared + Google's own), Claude's own built-in last.
    expect(hits.map((e) => e.name)).toEqual(["commit", "compact", "boost", "security-review"]);
    expect(hits.find((e) => e.name === "commit").provider).toBeNull();

    const boost = p.renderRow(hits.find((e) => e.name === "boost"), false);
    expect(boost.classList.contains("foreign")).toBe(false);
    expect(boost.querySelector(".prov-mark .ph-google-logo")).not.toBeNull();
    expect(boost.querySelector(".prov-mark").style.color).toBe("rgb(66, 133, 244)");

    const sec = p.renderRow(hits.find((e) => e.name === "security-review"), false);
    expect(sec.classList.contains("foreign")).toBe(true);
    expect(sec.dataset.tip).toBe("Only for Claude models");
    expect(sec.getAttribute("aria-disabled")).toBe("true");
    expect(sec.querySelector(".prov-mark .svc-mark-claude")).not.toBeNull();
    expect(p.canPick(hits.find((e) => e.name === "security-review"))).toBe(false);
    expect(p.canPick(hits.find((e) => e.name === "boost"))).toBe(true);
    p.stop();
  });

  it("an announcement for another chat does not leak into this one", async () => {
    pc.setProviderCommands("g2", pc.parseProviderCommands(body(["swarm", "Many agents"])));
    const p = new SlashProvider();
    p.setChat(() => ({ provider: "google", sessionId: "g1" }));
    await p.start(null);
    expect(names(p)).toEqual([]);
    p.stop();
  });
});

describe("SlashProvider in a Claude chat", () => {
  it("lists Google's commands last, dimmed and unpickable, never hidden", async () => {
    daemonList = [entry("commit"), builtin("security-review", "claude")];
    pc.setProviderCommands("g1", pc.parseProviderCommands(body(["boost", "Deep reasoning"])));
    const p = new SlashProvider();
    await p.start(null);
    const hits = p.query("/");
    expect(hits.map((e) => e.name)).toEqual(["commit", "security-review", "boost"]);
    const boost = p.renderRow(hits[2], false);
    expect(boost.classList.contains("foreign")).toBe(true);
    expect(boost.dataset.tip).toBe("Only for Google models");
    expect(p.canPick(hits[2])).toBe(false);
    expect(p.canPick(hits[1])).toBe(true);
    // Claude's own command keeps its coloured Claude mark in its own chat.
    const sec = p.renderRow(hits[1], false);
    expect(sec.classList.contains("foreign")).toBe(false);
    expect(sec.querySelector(".prov-mark .svc-mark-claude")).not.toBeNull();
    // A shared skill carries no mark.
    expect(p.renderRow(hits[0], false).querySelector(".prov-mark")).toBeNull();
    p.stop();
  });
});

describe("the popup", () => {
  it("a click or Enter on a dimmed row inserts nothing and keeps the popup open", async () => {
    daemonList = [builtin("security-review", "claude")];
    pc.setProviderCommands("g1", []);
    const p = new SlashProvider();
    p.setChat(() => ({ provider: "google", sessionId: "g1" }));
    await p.start(null);
    const anchor = document.createElement("div");
    const ta = document.createElement("textarea");
    anchor.appendChild(ta);
    document.body.appendChild(anchor);
    const popup = new CaretSuggestPopup({ anchor, textarea: ta, providers: [p] });
    ta.value = "/";
    ta.setSelectionRange(1, 1);
    popup.handleInput();
    expect(popup.isOpen()).toBe(true);
    const row = anchor.querySelector(".caret-popup .row");
    row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    expect(ta.value).toBe("/");
    expect(popup.isOpen()).toBe(true);
    popup.handleKey(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    expect(ta.value).toBe("/");
    expect(popup.isOpen()).toBe(true);
    popup.destroy();
    p.stop();
  });

  it("re-reads once Google's list lands while the popup is open", async () => {
    const p = new SlashProvider();
    p.setChat(() => ({ provider: "google", sessionId: "g1" }));
    await p.start(null);
    const anchor = document.createElement("div");
    const ta = document.createElement("textarea");
    anchor.appendChild(ta);
    document.body.appendChild(anchor);
    const popup = new CaretSuggestPopup({ anchor, textarea: ta, providers: [p] });
    ta.value = "/";
    ta.setSelectionRange(1, 1);
    popup.handleInput();
    expect(popup.isOpen()).toBe(false);
    pc.setProviderCommands("g1", pc.parseProviderCommands(body(["boost", "Deep reasoning"])));
    expect(popup.isOpen()).toBe(true);
    expect(anchor.querySelector(".caret-popup .row .head").textContent).toContain("/boost");
    popup.destroy();
    p.stop();
  });
});

describe("the model chip", () => {
  const ctx = (accountId) => ({
    meta: { model: "gemini-neon" }, metaLoaded: true, sessionModel: "gemini-neon", effort: "deep", readOnlyEffort: false,
    accountId, hasAccountClick: false, animatedKeys: new Set(),
  });

  it("wears Google's mark on a Google chat and the robot on any other", () => {
    setCachedAccounts([{ id: "g", kind: "harness", label: "Google", colour: "#4285f4", icon: "user" }, { id: "c", kind: "subscription", label: "Claude", colour: "#d97757", icon: "user" }]);
    const google = renderChip("model_effort", ctx("g"));
    expect(google).toContain("ph-google-logo");
    expect(google).not.toContain("ph-robot");
    expect(renderChip("model", ctx("g"))).toContain("ph-google-logo");
    expect(renderChip("model_effort", ctx("c"))).toContain("ph-robot");
    expect(renderChip("model_effort", ctx(null))).not.toContain("ph-google-logo");
  });
});
