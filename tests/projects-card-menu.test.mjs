// @vitest-environment jsdom

// The Projects card's count cells and row menu: no column icons over the counts, each cell says in its own tooltip what
// it counts, and a right-click on a row offers the project's actions (src/views/sessions/chat-dashboard/projects-card-menu.ts).
// asserts: src/views/sessions/chat-dashboard/jarvis-zones.ts
import { describe, it, expect } from "vitest";
import { renderJarvisProjects } from "../src/views/sessions/chat-dashboard/jarvis-zones.ts";
import { projectMenuEntries } from "../src/views/sessions/chat-dashboard/projects-card-menu.ts";
import { segCellWords } from "../src/shared/chat/dashboard/jarvis-model.ts";

const project = (over = {}) => ({ key: "k", projectId: "p", name: "sir", cwd: "C:/work/sir", machineId: null, openId: "o", chats: [], ...over });
const row = (seg) => ({ project: project(), shown: [], more: null, seg, git: null, todos: null });
const labels = (entries) => entries.map((e) => (e ? e.label : "-"));

describe("count cells", () => {
  it("says what each cell counts, the running one naming how many ask", () => {
    expect(segCellWords({ run: 5, queue: 0, done: 0, asks: 1 }, "run")).toBe("5 running, 1 has a question");
    expect(segCellWords({ run: 5, queue: 0, done: 0, asks: 2 }, "run")).toBe("5 running, 2 have a question");
    expect(segCellWords({ run: 0, queue: 2, done: 0, asks: 0 }, "run")).toBe("0 running");
    expect(segCellWords({ run: 0, queue: 0, done: 0, asks: 0 }, "queue")).toBe("0 queued");
    expect(segCellWords({ run: 0, queue: 2, done: 3, asks: 0 }, "done")).toBe("3 done in the past 48 hours");
  });

  it("draws no column icons over the counts, and a tooltip on every cell", () => {
    const html = renderJarvisProjects({ phone: false, rows: [row({ run: 5, queue: 0, done: 0, asks: 1 })] }, null);
    expect(html).not.toContain("jpc-cols");
    expect(html).not.toContain("ph-play");
    expect(html).not.toContain("ph-hourglass");
    expect(html).toContain('title="5 running, 1 has a question"');
    expect(html).toContain('title="0 queued"');
    expect(html).toContain('title="0 done in the past 48 hours"');
  });
});

describe("the row menu", () => {
  const deps = { open: () => {} };

  it("offers open, new chat, settings, an Open in flyout and copy path for a local project", () => {
    const entries = projectMenuEntries(project(), deps, false);
    expect(labels(entries)).toEqual(["Open project", "New chat", "Project settings...", "-", "Open in", "Copy path"]);
    const flyout = entries.find((e) => e?.label === "Open in");
    expect(flyout.sub.map((s) => s.label)).toEqual(["VS Code", "Terminal", "Explorer"]);
  });

  it("offers only the chat actions for a project on another machine, and on the phone", () => {
    expect(labels(projectMenuEntries(project({ machineId: "m1" }), deps, false))).toEqual(["Open project", "New chat"]);
    expect(labels(projectMenuEntries(project(), deps, true))).toEqual(["Open project", "New chat"]);
  });

  it("opens every repo of a group in VS Code from its home row", () => {
    const group = { id: "g1", name: "Zirtue", repos: [] };
    const entries = projectMenuEntries(project({ group }), deps, false);
    expect(entries.find((e) => e?.label === "Open in").sub[0].label).toBe("VS Code, all repos");
  });

  it("runs the row's open on the first item", () => {
    let opened = 0;
    projectMenuEntries(project(), { open: () => { opened++; } }, false)[0].run();
    expect(opened).toBe(1);
  });
});
