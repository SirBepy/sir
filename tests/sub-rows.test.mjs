// asserts: src/views/sessions/chat-dashboard/sub-rows.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import "./helpers/stop-global-stream.mjs";

const { deriveSubRows, spawnedSessionId, glyphFor, SubRows, SUB_ROW_OPEN } = await import("../src/views/sessions/chat-dashboard/sub-rows.ts");

const SPAWN = "mcp__cc_conductor__spawn_chat";
const sub = (id, name, kind = "working") => ({ id, name, kind, closing: false, model: "", effort: "", progress: "", startedAt: null, finishedAt: null, hover: null, steps: null });
const use = (id, input = {}, tool = SPAWN) => ({ kind: "tool_use", tool, id, input, ts: 0, parentToolUseId: null });
const result = (id, text, is_error = false) => ({ kind: "tool_result", tool_use_id: id, output: { type: "text", text }, is_error, ts: 0 });
const ok = (sid) => JSON.stringify({ ok: true, session_id: sid });

describe("what the spawn_chat result names", () => {
  it("reads the sub id from the route's JSON and nothing else", () => {
    expect(spawnedSessionId({ type: "text", text: ok("sub-1") })).toBe("sub-1");
    expect(spawnedSessionId({ type: "text", text: JSON.stringify({ ok: false, error: "no" }) })).toBeNull();
    expect(spawnedSessionId({ type: "text", text: "started sub-1" })).toBeNull();
    expect(spawnedSessionId({ type: "text", text: JSON.stringify({ ok: true }) })).toBeNull();
    expect(spawnedSessionId({ type: "image" })).toBeNull();
    expect(spawnedSessionId(undefined)).toBeNull();
  });
});

describe("deriveSubRows", () => {
  const subs = [sub("sub-1", "alpha"), sub("sub-2", "beta", "finished")];

  it("ties a row to a sub only through the result's own session id", () => {
    const messages = [use("t1", { name: "alpha" }), result("t1", ok("sub-1")), use("t2", { name: "beta" }), result("t2", ok("sub-2"))];
    expect(deriveSubRows(messages, subs).map((r) => [r.toolUseId, r.index, r.sub.id])).toEqual([["t1", 0, "sub-1"], ["t2", 2, "sub-2"]]);
  });

  it("never matches by name: a result naming a sub this chat does not own draws no row", () => {
    const messages = [use("t1", { name: "alpha" }), result("t1", ok("someone-else"))];
    expect(deriveSubRows(messages, subs)).toEqual([]);
  });

  it("draws no row for a call with no result yet, an error, an unreadable result or a respawn", () => {
    expect(deriveSubRows([use("t1", { name: "alpha" })], subs)).toEqual([]);
    expect(deriveSubRows([use("t1"), result("t1", ok("sub-1"), true)], subs)).toEqual([]);
    expect(deriveSubRows([use("t1"), result("t1", "sub-1 started")], subs)).toEqual([]);
    expect(deriveSubRows([use("t1", { respawn: true }), result("t1", ok("sub-1"))], subs)).toEqual([]);
    expect(deriveSubRows([use("t1", {}, "mcp__cc_conductor__subchat"), result("t1", ok("sub-1"))], subs)).toEqual([]);
  });

  it("draws one row per sub even when two calls name it", () => {
    const messages = [use("t1"), result("t1", ok("sub-1")), use("t2"), result("t2", ok("sub-1"))];
    expect(deriveSubRows(messages, subs).map((r) => r.toolUseId)).toEqual(["t1"]);
  });
});

describe("the state glyph", () => {
  it("finished is the filled check, working the arc, asking the question mark, the rest a quiet circle", () => {
    expect(glyphFor("finished")).toBe("ph-fill ph-check-circle");
    expect(glyphFor("working")).toBe("ph ph-circle-notch");
    expect(glyphFor("asking")).toBe("ph-fill ph-question");
    for (const k of ["queued", "waiting", "paused", "limited", "stopped"]) expect(glyphFor(k)).toBe("ph ph-circle-dashed");
  });
});

/** A transcript the way the renderer leaves it: a user bubble, the turn's footer holding the tool row. */
function transcript(messages) {
  document.body.innerHTML = "";
  const container = document.createElement("div");
  const bubble = document.createElement("div");
  bubble.className = "msg user";
  const footer = document.createElement("div");
  footer.className = "turn-footer";
  container.append(bubble, footer);
  document.body.append(container);
  const messageEls = messages.map((m) => {
    const el = document.createElement("div");
    el.className = "tool-row";
    footer.append(el);
    return el;
  });
  return { container, bubble, footer, renderer: { messages, messageEls, container } };
}
const mk = (renderer, hover = () => null) => new SubRows({ renderer, mainId: () => "main", hover });

describe("SubRows", () => {
  const messages = [use("t1"), result("t1", ok("sub-1")), use("t2"), result("t2", ok("sub-2"))];

  it("draws the rows before the turn's footer, in call order, and tags them for the chat menu", () => {
    const { container, footer, renderer } = transcript(messages);
    const rows = mk(renderer);
    rows.sync([sub("sub-1", "alpha"), sub("sub-2", "beta", "finished")]);
    expect([...container.children].map((c) => c.className.split(" ")[0])).toEqual(["msg", "submark", "submark", "turn-footer"]);
    expect(container.lastElementChild).toBe(footer);
    const [a, b] = container.querySelectorAll(".submark");
    expect(a.textContent).toContain("Started sub alpha");
    expect(a.getAttribute("data-chat-menu-id")).toBe("sub-1");
    expect(b.getAttribute("data-chat-menu-id")).toBe("sub-2");
    expect(a.getAttribute("aria-label")).toBe("Started sub alpha, working");
    rows.dispose();
  });

  it("patches a state change in place: same node, new glyph, nothing rebuilt", () => {
    const { container, renderer } = transcript(messages);
    const rows = mk(renderer);
    rows.sync([sub("sub-1", "alpha"), sub("sub-2", "beta")]);
    const first = container.querySelector(".submark");
    const glyph = first.querySelector(".submark-st > i");
    expect(glyph.className).toBe("ph ph-circle-notch");
    rows.sync([sub("sub-1", "alpha", "asking"), sub("sub-2", "beta")]);
    expect(container.querySelector(".submark")).toBe(first);
    expect(first.querySelector(".submark-st > i")).toBe(glyph);
    expect(glyph.className).toBe("ph-fill ph-question");
    expect(first.dataset.st).toBe("asking");
    rows.sync([sub("sub-1", "alpha", "finished"), sub("sub-2", "beta")]);
    expect(glyph.className).toBe("ph-fill ph-check-circle");
    rows.dispose();
  });

  it("keeps the row before the footer when the renderer moves the footer to the end again", () => {
    const { container, footer, renderer } = transcript(messages);
    const rows = mk(renderer);
    rows.sync([sub("sub-1", "alpha"), sub("sub-2", "beta")]);
    const late = document.createElement("div");
    late.className = "msg assistant";
    container.append(late);
    container.append(footer);
    rows.sync([sub("sub-1", "alpha"), sub("sub-2", "beta")]);
    expect([...container.children].map((c) => c.className.split(" ")[0])).toEqual(["msg", "msg", "submark", "submark", "turn-footer"]);
    rows.dispose();
  });

  it("removes a row whose sub left the list and draws none for a call not folded into a footer", () => {
    const { container, renderer } = transcript(messages);
    const rows = mk(renderer);
    rows.sync([sub("sub-1", "alpha"), sub("sub-2", "beta")]);
    expect(container.querySelectorAll(".submark")).toHaveLength(2);
    rows.sync([sub("sub-2", "beta")]);
    expect(container.querySelectorAll(".submark")).toHaveLength(1);
    expect(rows.count).toBe(1);
    const loose = document.createElement("div");
    const lone = { messages, messageEls: messages.map(() => document.createElement("div")), container: loose };
    const none = mk(lone);
    none.sync([sub("sub-1", "alpha"), sub("sub-2", "beta")]);
    expect(none.count).toBe(0);
    rows.dispose();
    none.dispose();
  });

  it("a click or Enter selects the row, moves the mark and fires the open event with both ids", () => {
    const { container, renderer } = transcript(messages);
    const rows = mk(renderer);
    rows.sync([sub("sub-1", "alpha"), sub("sub-2", "beta")]);
    const heard = vi.fn();
    document.addEventListener(SUB_ROW_OPEN, (e) => heard(e.detail), { once: false });
    const [a, b] = container.querySelectorAll(".submark");
    a.querySelector(".submark-name").click();
    expect(a.classList.contains("sel")).toBe(true);
    expect(a.getAttribute("aria-pressed")).toBe("true");
    b.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    expect(b.classList.contains("sel")).toBe(true);
    expect(a.classList.contains("sel")).toBe(false);
    expect(heard.mock.calls.map((c) => c[0])).toEqual([{ mainId: "main", subId: "sub-1" }, { mainId: "main", subId: "sub-2" }]);
    // A redraw keeps the mark.
    rows.sync([sub("sub-1", "alpha"), sub("sub-2", "beta", "finished")]);
    expect(container.querySelectorAll(".submark.sel")).toHaveLength(1);
    rows.dispose();
  });

  it("dispose takes the rows and the listeners away", () => {
    const { container, renderer } = transcript(messages);
    const rows = mk(renderer);
    rows.sync([sub("sub-1", "alpha"), sub("sub-2", "beta")]);
    rows.dispose();
    expect(container.querySelectorAll(".submark")).toHaveLength(0);
    rows.sync([sub("sub-1", "alpha")]);
    expect(container.querySelectorAll(".submark")).toHaveLength(0);
  });
});
