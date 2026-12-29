// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/feed-face.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card-nodes.ts
// The Jarvis chat's Feed cards lead with their project's face (docs/design/jarvis-home/ pictures 1, 3 and 6): in a
// column beside the card on a desktop, in the card's second line on a phone, and nowhere in any other chat. A patch
// keeps a face's node while it stands for the same project, so its loaded icon never reloads.

import { describe, it, expect } from "vitest";

const { rowHtml } = await import("../src/views/sessions/chat-dashboard/feed-html.ts");
const { FeedNodes, buildNode } = await import("../src/views/sessions/chat-dashboard/feed-card-nodes.ts");

const NOW = new Date(2026, 11, 26, 15, 0, 0).getTime();
const ask = (over = {}) => ({ chatId: "rg1", kind: "permission", cwd: "C:/p/rodge", projectName: "rodge", machineId: null, openId: "rg-main", ...over });
const row = (key, over = {}) => ({
  key, at: NOW - 60_000, live: false, pinned: false, reason: null, kind: "question", tone: "primary", verdict: "Run the migration?", text: "It drops two columns",
  muted: false, writer: { id: "rg1" }, earlier: 0, ...over,
});
const ctx = (faces) => ({
  now: NOW, open: new Set(), updOpen: new Set(), visOpen: new Set(), ctxOpen: new Set(), ctx: new Map(), details: new Set(), inline: false,
  sessionId: "jarvis", task: () => null, previews: [], faces,
});
const el = (html) => buildNode(html);

describe("a Feed card's project face", () => {
  it("leads a desktop card in a column beside it, named by its project, opening that project's main chat", () => {
    const item = el(rowHtml(row("ask:q1", { ask: ask() }), ctx("side")));
    expect(item.classList.contains("has-face")).toBe(true);
    const face = item.querySelector(":scope > .fd-face");
    expect(face?.tagName).toBe("BUTTON");
    expect(face.getAttribute("aria-label")).toBe("rodge");
    expect(face.dataset.act).toBe("fd-face");
    expect(face.dataset.open).toBe("rg-main");
    expect(face.dataset.tipName).toBe("rodge");
    // One centred icon, never a second mark in a corner.
    expect(face.querySelectorAll(".proj-face")).toHaveLength(1);
    expect(face.querySelector(".proj-face").dataset.projFace).toBe("C:/p/rodge");
    expect(item.querySelector(".fd-row .fd-face")).toBeNull();
  });

  it("keeps the column empty on a Jarvis card no other project holds, so every card starts at one edge", () => {
    const item = el(rowHtml(row("own"), ctx("side")));
    expect(item.classList.contains("has-face")).toBe(true);
    const slot = item.querySelector(":scope > .fd-face");
    expect(slot?.classList.contains("is-slot")).toBe(true);
    expect(slot.tagName).toBe("SPAN");
    expect(slot.getAttribute("aria-hidden")).toBe("true");
  });

  it("stands in a phone card's title line in place of the kind mark, so the title keeps the card's width", () => {
    const item = el(rowHtml(row("ask:q1", { ask: ask() }), ctx("inline")));
    expect(item.classList.contains("has-face")).toBe(false);
    expect(item.querySelector(":scope > .fd-face")).toBeNull();
    const r = item.querySelector(":scope > .fd-row");
    expect(r.classList.contains("has-face")).toBe(false);
    const top = r.querySelector(":scope > .fd-top");
    const face = top.firstElementChild;
    expect(face.classList.contains("fd-face")).toBe(true);
    expect(face.classList.contains("is-inline")).toBe(true);
    expect(face.getAttribute("aria-label")).toBe("rodge");
    expect(top.querySelector(".fd-kind")).toBeNull();
    expect(r.querySelectorAll(".fd-face")).toHaveLength(1);
    // A phone card of Jarvis's own has no face and no empty place for one: it keeps its kind mark.
    const own = el(rowHtml(row("own"), ctx("inline")));
    expect(own.querySelector(".fd-face")).toBeNull();
    expect(own.querySelector(".fd-top > .fd-kind")).not.toBeNull();
  });

  it("draws the face of a helper chat's card, which carries a project and no ask", () => {
    const project = { cwd: "C:/p/knj", projectName: "knjigovodstvo", machineId: null, openId: "kn-main" };
    for (const [mode, parent] of [["inline", ".fd-top"], ["side", ":scope"]]) {
      const item = el(rowHtml(row("pf", { project }), ctx(mode)));
      const face = item.querySelector(`${parent} > .fd-face`);
      expect(face?.getAttribute("aria-label")).toBe("knjigovodstvo");
      expect(face.dataset.open).toBe("kn-main");
    }
  });

  it("is drawn in no other chat, even for a card that names a project", () => {
    for (const faces of [null, undefined]) {
      const item = el(rowHtml(row("ask:q1", { ask: ask() }), ctx(faces)));
      expect(item.querySelector(".fd-face")).toBeNull();
      expect(item.classList.contains("has-face")).toBe(false);
    }
  });
});

describe("a patched card", () => {
  const nodes = () => new FeedNodes({ list: () => null, released: () => {} });

  for (const mode of ["side", "inline"]) {
    it(`keeps its ${mode} face's node while the project is the same, and swaps it when the project changes`, () => {
      const item = el(rowHtml(row("ask:q1", { ask: ask() }), ctx(mode)));
      document.body.appendChild(item);
      const before = item.querySelector(".fd-face");
      before.querySelector(".proj-face").dataset.hydrated = "1";
      nodes().patch(item, rowHtml(row("ask:q1", { ask: ask(), verdict: "Run it now?" }), ctx(mode)));
      expect(item.querySelector(".fd-verdict").textContent).toBe("Run it now?");
      expect(item.querySelector(".fd-face")).toBe(before);
      expect(item.querySelectorAll(".fd-face")).toHaveLength(1);

      nodes().patch(item, rowHtml(row("ask:q1", { ask: ask({ projectName: "site", cwd: "C:/p/site", openId: "st-main" }) }), ctx(mode)));
      const after = item.querySelector(".fd-face");
      expect(after).not.toBe(before);
      expect(after.getAttribute("aria-label")).toBe("site");
      expect(item.querySelectorAll(".fd-face")).toHaveLength(1);
      item.remove();
    });
  }

  it("turns a desktop card's face into the empty slot when its project goes, and back", () => {
    const item = el(rowHtml(row("k", { ask: ask() }), ctx("side")));
    nodes().patch(item, rowHtml(row("k"), ctx("side")));
    expect(item.querySelectorAll(":scope > .fd-face")).toHaveLength(1);
    expect(item.querySelector(":scope > .fd-face").classList.contains("is-slot")).toBe(true);
    nodes().patch(item, rowHtml(row("k", { ask: ask() }), ctx("side")));
    expect(item.querySelector(":scope > .fd-face").getAttribute("aria-label")).toBe("rodge");
    expect(item.querySelectorAll(":scope > .fd-face")).toHaveLength(1);
  });
});
