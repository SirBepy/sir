// @vitest-environment jsdom
// asserts: src/views/sessions/chat-dashboard/chat-view-pref.ts, src/views/sessions/chat-dashboard/features-card.ts, src/views/sessions/chat-dashboard/open-sub-windows.ts, src/views/sessions/chat-dashboard/features-card.css, src/views/sessions/chat-dashboard/features-card-lines.css, src/views/sessions/chat-dashboard/features-card-chat.css

// "Open a sub as" (Settings > Chat defaults): the setting's default and its old stored shape, a line that
// opens ONE box under itself (F) and shuts on a second click or Esc, the same box height whatever the
// sub is doing, and a line that opens a window (E) instead. The sizes are written out here from
// docs/design/open-sub-under-row-decisions.md; real pixels are probed by the view spec.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("../src/views/sessions/chat-dashboard/sub-composer.ts", () => ({
  mountSubComposer: (root, id) => {
    root.dataset.composerFor = id;
    return { destroy: () => {}, refreshOfflineState: () => {}, isDraftEmpty: () => true };
  },
}));

const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { FeaturesCard } = await import("../src/views/sessions/chat-dashboard/features-card.ts");
const { buildFeatures, buildDoneFeatures } = await import("../src/shared/chat/dashboard/features-model.ts");
const { readOpenSubAs, OPEN_SUB_KEY } = await import("../src/views/sessions/chat-dashboard/chat-view-pref.ts");

const read = (p) => readFileSync(p, "utf8");

describe("the setting", () => {
  it("is Window when nothing is stored, the shape of every settings.json from before the row", () => {
    expect(OPEN_SUB_KEY).toBe("openSubAs");
    expect(readOpenSubAs({})).toBe("window");
    expect(readOpenSubAs({ chatView: "dashboard", dashboardSections: { plan: true } })).toBe("window");
  });

  it("is Under its line only when stored as exactly that", () => {
    expect(readOpenSubAs({ openSubAs: "line" })).toBe("line");
    expect(readOpenSubAs({ openSubAs: "window" })).toBe("window");
  });

  it("falls back to Window for a value it does not know", () => {
    for (const v of [null, 0, true, "", "Line", "box", ["line"], { v: "line" }]) expect(readOpenSubAs({ openSubAs: v })).toBe("window");
  });
});

const at = (min) => new Date(Date.UTC(2026, 10, 23, 10, min)).toISOString();
const item = (id, name, kind, startMin) => ({
  id, name, kind, closing: false, model: "claude-sonnet-5-5", effort: "high", progress: kind,
  startedAt: at(startMin), finishedAt: kind === "finished" ? Date.parse(at(startMin)) : null, ring: null, hover: null,
});
const sources = (items, todoId) => items.map((it) => ({ item: it, todoId, title: "Job" }));
const plan = () => buildFeatures([
  ...sources([item("a", "pc-1 build", "working", 1)], "pc-1"),
  ...sources([item("x", "pc-2 build", "working", 3)], "pc-2"),
  ...sources([item("q", "pc-3 build", "queued", 4)], "pc-3"),
]);

if (!globalThis.CSS) globalThis.CSS = { escape: (v) => String(v).replace(/[^a-zA-Z0-9_-]/g, "\\$&") };

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = {
    core: {
      invoke: async (cmd) => {
        if (cmd === "list_session_images") return { images: [] };
        if (cmd === "list_chat_questions") return { questions: [] };
        if (cmd === "load_dashboard_digest") return { events: [] };
        if (cmd === "load_history_page") return { events: [], oldest_seq: 0, newest_seq: 0, has_more: false };
        return null;
      },
    },
    event: { listen: async () => () => {} },
  };
  resetTransportForTests();
});

const deps = (over = {}) => ({
  cwd: () => null, instance: () => undefined, previews: () => [], openChat: () => {}, answer: () => {}, correct: () => {}, openHistory: () => {}, ...over,
});
const mount = () => {
  const section = document.createElement("section");
  section.innerHTML = `<div class="cdash-h pf-top"></div><div class="pf-host"></div>`;
  document.body.appendChild(section);
  return section;
};
const q = (sel) => document.querySelector(sel);
const rowOf = (key) => q(`.pf-feat[data-feat="${key}"] > .pf-row`);
const click = (c, el) => c.act(el.dataset.act, el);
const esc = () => q(".fw:not(.is-out)").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
const liveBoxes = () => [...document.querySelectorAll(".pf-card:not(.is-ghost)")];

describe("Under its line (F)", () => {
  it("opens ONE box inside the clicked line, and a click on another line moves it there", () => {
    const section = mount();
    const c = new FeaturesCard(deps({ openAs: () => "line" }));
    c.update(section, plan());
    expect(liveBoxes()).toHaveLength(0);
    click(c, rowOf("todo:pc-1"));
    expect(liveBoxes()).toHaveLength(1);
    expect(q('.pf-feat[data-feat="todo:pc-1"] > .pf-card.is-open')).not.toBeNull();
    click(c, rowOf("todo:pc-2"));
    expect(liveBoxes()).toHaveLength(1);
    expect(q('.pf-feat[data-feat="todo:pc-2"] > .pf-card.is-open')).not.toBeNull();
    expect(q('.pf-feat[data-feat="todo:pc-1"] > .pf-card:not(.is-ghost)')).toBeNull();
  });

  it("shuts on a second click on its line", () => {
    const section = mount();
    const c = new FeaturesCard(deps({ openAs: () => "line" }));
    c.update(section, plan());
    click(c, rowOf("todo:pc-1"));
    click(c, rowOf("todo:pc-1"));
    expect(q(".pf-feat.is-open")).toBeNull();
    expect(q(".pf-card.is-open")).toBeNull();
    expect(q(".pf-host").classList.contains("is-boxed")).toBe(false);
  });

  it("shuts on Esc, and Esc with nothing open does nothing", () => {
    const section = mount();
    const c = new FeaturesCard(deps({ openAs: () => "line" }));
    c.update(section, plan());
    q(".pf-host").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(q(".pf-feat.is-open")).toBeNull();
    click(c, rowOf("todo:pc-1"));
    expect(q(".pf-feat.is-open")).not.toBeNull();
    q(".pf-host").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(q(".pf-feat.is-open")).toBeNull();
    expect(q(".pf-card.is-open")).toBeNull();
  });

  it("is the way a card with no openAs dependency opens (the shape before the setting existed)", () => {
    const section = mount();
    const c = new FeaturesCard(deps());
    c.update(section, plan());
    click(c, rowOf("todo:pc-1"));
    expect(q(".pf-feat.is-open > .pf-card.is-open")).not.toBeNull();
  });
});

describe("one box height in every state", () => {
  const css = ["lines", "chat"].map((part) => read(`src/views/sessions/chat-dashboard/features-card-${part}.css`)).join("\n");

  it("the box is 322 px and the list 324 px, so a card is 338 closed and 660 open", () => {
    expect(css).toMatch(/--pf-h9:\s*324px/);
    expect(css).toMatch(/--pf-box:\s*322px/);
    expect(324 + 14).toBe(338);
    expect(338 + 322).toBe(660);
  });

  it("gives the box that height by one rule, with no state or kind selector in it", () => {
    const rule = css.match(/\.pf-feat > \.pf-card \.pf-card-in\s*\{[^}]*\}/);
    expect(rule, "the box's height rule").not.toBeNull();
    expect(rule[0]).toMatch(/height:\s*var\(--pf-box\)/);
    expect(rule[0]).not.toMatch(/data-st|is-queued|is-done|is-working/);
  });

  it("draws the same box for a running, a queued and a finished sub", () => {
    const shapeOf = (kind) => {
      document.body.innerHTML = "";
      const section = mount();
      const c = new FeaturesCard(deps({ openAs: () => "line" }));
      const one = sources([item("a", "pc-9 build", kind, 1)], "pc-9");
      // A finished sub sits in the Done lines, a running or queued one in the list.
      c.update(section, kind === "finished" ? { rows: [], done: buildDoneFeatures(one) } : buildFeatures(one));
      click(c, q(".pf-feat > .pf-row"));
      const box = q(".pf-card.is-open");
      expect(box, kind).not.toBeNull();
      return [...box.querySelectorAll(".pf-card-clip, .pf-card-in, .pf-hd, .pf-box, .pf-in, .pf-foot")].map((e) => e.className.split(" ")[0]).join(",");
    };
    const running = shapeOf("working");
    expect(shapeOf("queued")).toBe(running);
    expect(shapeOf("finished")).toBe(running);
  });
});

describe("Window (E)", () => {
  const stage = () => {
    const el = document.createElement("div");
    el.className = "cdash-fwstage";
    document.body.appendChild(el);
    return el;
  };

  it("opens a window for the clicked line, shuts it on the same line and on Esc, and draws no box in the list", () => {
    const section = mount();
    const c = new FeaturesCard(deps({ openAs: () => "window", stage: stage }));
    c.update(section, plan());
    click(c, rowOf("todo:pc-1"));
    expect(document.querySelectorAll(".fw:not(.is-out)")).toHaveLength(1);
    expect(liveBoxes()).toHaveLength(0);
    expect(rowOf("todo:pc-1").getAttribute("aria-expanded")).toBe("true");
    click(c, rowOf("todo:pc-1"));
    expect(rowOf("todo:pc-1").getAttribute("aria-expanded")).toBe("false");
    click(c, rowOf("todo:pc-2"));
    expect(rowOf("todo:pc-2").getAttribute("aria-expanded")).toBe("true");
    esc();
    expect(rowOf("todo:pc-2").getAttribute("aria-expanded")).toBe("false");
  });

  it("follows the setting when it changes: a window shuts and the line opens a box instead", () => {
    const section = mount();
    let as = "window";
    const c = new FeaturesCard(deps({ openAs: () => as, stage }));
    c.update(section, plan());
    click(c, rowOf("todo:pc-1"));
    expect(document.querySelectorAll(".fw")).toHaveLength(1);
    as = "line";
    c.update(section, plan());
    expect(rowOf("todo:pc-1").getAttribute("aria-expanded")).toBe("false");
    click(c, rowOf("todo:pc-1"));
    expect(liveBoxes()).toHaveLength(1);
  });
});
