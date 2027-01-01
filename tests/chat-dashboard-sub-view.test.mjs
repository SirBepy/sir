// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/sub-view-model.ts, src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/dashboard-zones.ts

// pc-2054, variant C (Joe, 2026-12-31): an opened sub draws its own dashboard, Brief, Changes with +/- and Checks.

import { describe, it, expect, beforeEach } from "vitest";
import { userEvent, toolUseEvent } from "./helpers/chat-events.mjs";

const { ChatRenderer } = await import("../src/shared/chat/chat-renderer.ts");
const { resetTransportForTests } = await import("../src/shared/transport.ts");
const { deriveDashboard } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { checkLabel, deriveChecksOf } = await import("../src/shared/chat/dashboard/sub-view-model.ts");
const { renderZone, initialUi } = await import("../src/views/sessions/chat-dashboard/dashboard-zones.ts");

beforeEach(() => {
  document.body.innerHTML = "";
  globalThis.window.__TAURI__ = undefined;
  resetTransportForTests();
});

let seq = 0;

function chat() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const r = new ChatRenderer(container);
  const api = {
    r,
    joe(text) { r.handleEvent(userEvent(text)); return api; },
    tool(name, input, isError = false) { const id = `t${++seq}`; r.handleEvent(toolUseEvent(name, input, id)); r.handleEvent(outcome(id, isError)); return api; },
    /** A call with no result row yet. */
    started(name, input) { r.handleEvent(toolUseEvent(name, input, `t${++seq}`)); return api; },
    dash(extra = {}) { return deriveDashboard({ messages: r.messages, plans: r.dashPlans, ...extra }); },
  };
  return api;
}

const outcome = (id, isError) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: isError ? "exit 1" : "ok" }, is_error: isError, timestamp: 0 });

const zone = (d, id) => {
  const found = [...d.left, ...d.right].find((z) => z.id === id);
  return found ? found["state"] : null;
};
const BRIEF ={ task: "Build pc-2054", goal: "An opened sub shows its own dashboard.", doneWhen: "Tests pass." };

describe("a sub's own dashboard", () => {
  it("draws the Brief, Changes and Checks only when the chat is a sub", () => {
    const c = chat().joe("go").tool("Edit", { file_path: "C:\\p\\a.ts", old_string: "a", new_string: "b" }).tool("Bash", { command: "pnpm vitest run" });
    const main = c.dash();
    expect(zone(main, "brief")).toBeNull();
    expect(zone(main, "checks")).toBeNull();
    expect(zone(main, "changes")).toBeNull();
    const sub = c.dash({ sub: { brief: BRIEF } });
    expect(zone(sub, "brief").brief).toEqual(BRIEF);
    expect(zone(sub, "checks").runs).toEqual([{ label: "pnpm vitest run", status: "passed" }]);
    expect(zone(sub, "changes").files).toEqual([{ path: "C:\\p\\a.ts", edits: 1, added: 1, removed: 1 }]);
  });

  it("reads the sub's Changes from its first message, not from the last one Joe wrote", () => {
    const c = chat()
      .tool("Edit", { file_path: "C:\\p\\old.ts", old_string: "a", new_string: "b" })
      .joe("one more thing");
    expect(zone(c.dash(), "changes")).toBeNull();
    expect(zone(c.dash({ sub: { brief: null } }), "changes").files.map((f) => f.path)).toEqual(["C:\\p\\old.ts"]);
  });

  it("draws no Brief until it is read or when it has no words, and Changes ignores the section switch", () => {
    const c = chat().joe("go").tool("Write", { file_path: "C:\\p\\n.ts", content: "a\nb" });
    expect(zone(c.dash({ sub: { brief: null } }), "brief")).toBeNull();
    expect(zone(c.dash({ sub: { brief: { task: "", goal: "", doneWhen: "" } } }), "brief")).toBeNull();
    expect(zone(c.dash({ sub: { brief: BRIEF }, sections: { changes: false } }), "changes").files[0]).toMatchObject({ added: 2, removed: 0 });
  });

  it("stacks the Brief on top and Changes above Checks in the right column", () => {
    const c = chat().joe("go").tool("Edit", { file_path: "C:\\p\\a.ts", old_string: "a", new_string: "b" }).tool("Bash", { command: "cargo test --lib" });
    const ids = c.dash({ sub: { brief: BRIEF } }).right.map((z) => z.id);
    expect(ids[0]).toBe("brief");
    expect(ids.indexOf("changes")).toBeLessThan(ids.indexOf("checks"));
    const main = c.dash({ sections: { changes: true } }).right.map((z) => z.id);
    expect(main.at(-1)).toBe("changes");
  });
});

describe("Checks", () => {
  it("lists test, type-check, lint and build commands with how each ended, newest first, and ignores every other command", () => {
    const c = chat().joe("go")
      .tool("Bash", { command: "git status" })
      .tool("Bash", { command: "pnpm run typecheck" })
      .tool("Bash", { command: "pnpm vitest run tests/a.test.mjs" }, true)
      .tool("Bash", { command: "ls src" })
      .started("Bash", { command: "cargo check --lib" });
    const s = deriveChecksOf(c.r.messages);
    expect(s.runs).toEqual([
      { label: "cargo check --lib", status: "running" },
      { label: "pnpm vitest run tests/a.test.mjs", status: "failed" },
      { label: "pnpm run typecheck", status: "passed" },
    ]);
    expect([s.passed, s.failed, s.running]).toEqual([1, 1, 1]);
  });

  it("keeps one line per command: a rerun replaces the failed run and moves to the top", () => {
    const c = chat().joe("go")
      .tool("Bash", { command: "pnpm vitest run" }, true)
      .tool("Bash", { command: "pnpm run typecheck" })
      .tool("Bash", { command: "pnpm vitest run" });
    expect(deriveChecksOf(c.r.messages).runs).toEqual([
      { label: "pnpm vitest run", status: "passed" },
      { label: "pnpm run typecheck", status: "passed" },
    ]);
  });

  it("counts a command only when its runner starts it, so a word inside git, rg or echo is no check", () => {
    const c = chat().joe("go")
      .tool("Bash", { command: 'git commit -m "fix tsc errors"' })
      .tool("Bash", { command: "rg vitest src" })
      .tool("Bash", { command: "echo eslint" })
      .tool("Bash", { command: "VIEW_HARNESS_PORT=4471 pnpm run test:view a" })
      .tool("PowerShell", { command: "$env:CI = 1; npx vitest run" })
      .tool("Bash", { command: "python -m pytest tests" });
    expect(deriveChecksOf(c.r.messages).runs.map((r) => r.label).reverse()).toEqual([
      "VIEW_HARNESS_PORT=4471 pnpm run test:view a",
      "$env:CI = 1; npx vitest run",
      "python -m pytest tests",
    ]);
  });

  it("finds a check after a non-check part of a chained command and ignores a runner word glued to another name", () => {
    const c = chat().joe("go")
      .tool("Bash", { command: "cd C:/p && cargo fmt && cargo test --lib" })
      .tool("Bash", { command: "pnpm tsc-watch" });
    expect(deriveChecksOf(c.r.messages).runs.map((r) => r.label)).toEqual(["cargo fmt && cargo test --lib"]);
    expect(checkLabel('pnpm vitest run -t "a > b" > out.log')).toBe('pnpm vitest run -t "a > b"');
  });

  it("never reads a runner word inside a quoted argument as a chained check", () => {
    const c = chat().joe("go")
      .tool("Bash", { command: 'git commit -m "fix; cargo test"' })
      .tool("Bash", { command: "git commit -m 'a && pnpm test'" });
    expect(deriveChecksOf(c.r.messages)).toBeNull();
  });

  it("skips a call a nested agent made and shows only the newest six lines", () => {
    let c = chat().joe("go");
    for (let i = 0; i < 8; i++) c = c.tool("Bash", { command: `pnpm vitest run f${i}` });
    const s = deriveChecksOf(c.r.messages);
    expect(s.runs.map((r) => r.label)).toEqual(["7", "6", "5", "4", "3", "2"].map((n) => `pnpm vitest run f${n}`));
    expect(s.passed).toBe(8);
    const nested = chat().joe("go");
    nested.r.handleEvent({ ...toolUseEvent("Bash", { command: "pnpm vitest run" }, "n1"), parent_tool_use_id: "p1" });
    expect(deriveChecksOf(nested.r.messages)).toBeNull();
  });

  it("draws nothing for a chat that ran no check", () => {
    expect(deriveChecksOf(chat().joe("go").tool("Bash", { command: "echo hi" }).r.messages)).toBeNull();
  });
});

describe("Checks label", () => {
  it("names a command without its cd lead, output redirect or later lines", () => {
    expect(checkLabel("cd C:/p/tree && pnpm vitest run tests/x.test.mjs > /tmp/v.log 2>&1")).toBe("pnpm vitest run tests/x.test.mjs");
    expect(checkLabel("Set-Location C:/p/tree; pnpm run typecheck")).toBe("pnpm run typecheck");
    expect(checkLabel("cargo test --lib -- a b\necho done")).toBe("cargo test --lib -- a b");
  });

  it("strips a quoted cd path with spaces and keeps a > inside a quoted argument", () => {
    expect(checkLabel('cd "C:\\My Proj" && pnpm vitest run')).toBe("pnpm vitest run");
    expect(checkLabel('pnpm vitest run -t "a > b"')).toBe('pnpm vitest run -t "a > b"');
    expect(checkLabel('pnpm vitest run -t "a" > out.log')).toBe('pnpm vitest run -t "a"');
  });

  it("keeps a long command whole, so runs of one runner with different filters stay separate lines", () => {
    const base = "cargo test --manifest-path src-tauri/Cargo.toml --lib -- ";
    const c = chat().joe("go")
      .tool("Bash", { command: `${base}module_a` }, true)
      .tool("PowerShell", { command: `${base}module_b` });
    expect(checkLabel(`${base}module_a`)).toBe(`${base}module_a`);
    const s = deriveChecksOf(c.r.messages);
    expect(s.runs.map((r) => [r.label.slice(base.length), r.status])).toEqual([["module_b", "passed"], ["module_a", "failed"]]);
  });
});

describe("the sub cards as drawn", () => {
  const ctx = { ui: initialUi(), busy: false };
  const drawn = (id, data) => {
    const host = document.createElement("div");
    host.innerHTML = renderZone(id, data, ctx);
    return host;
  };

  it("Brief: labelled lines, escaped, and a missing part leaves its line out", () => {
    const host = drawn("brief", { brief: { task: "Fix <b>x</b>", goal: "", doneWhen: "Green." } });
    expect([...host.querySelectorAll(".cdash-brief-k")].map((e) => e.textContent)).toEqual(["Task", "Done when"]);
    expect(host.querySelector(".cdash-brief-v").textContent).toBe("Fix <b>x</b>");
    expect(host.querySelector(".cdash-brief b")).toBeNull();
  });

  it("Changes: a +/- pair per file and a total in the header, none for a file with no counted lines", () => {
    const host = drawn("changes", { files: [{ path: "C:\\p\\a.ts", edits: 2, added: 5, removed: 2 }, { path: "C:\\p\\b.ts", edits: 1, added: 0, removed: 0 }] });
    const rows = host.querySelectorAll(".cdash-change");
    expect(rows[0].querySelector(".is-add").textContent).toBe("+5");
    expect(rows[0].querySelector(".is-del").textContent).toBe("\u22122");
    expect(rows[1].querySelector(".cdash-diff")).toBeNull();
    expect(host.querySelector(".cdash-diff-total").textContent).toBe("+5\u22122");
  });

  it("Checks: a state per line and a tally in the header", () => {
    const host = drawn("checks", { runs: [{ label: "a", status: "failed" }, { label: "b", status: "passed" }], passed: 1, failed: 1, running: 0 });
    expect([...host.querySelectorAll(".cdash-check")].map((e) => e.dataset.st)).toEqual(["failed", "passed"]);
    expect(host.querySelector(".cdash-count").textContent).toBe("1 passed · 1 failed");
  });

  it("Checks: the label and its title are escaped", () => {
    const host = drawn("checks", { runs: [{ label: 'pnpm vitest run -t "<b>x</b>"', status: "passed" }], passed: 1, failed: 0, running: 0 });
    expect(host.querySelector(".cdash-check b")).toBeNull();
    expect(host.querySelector(".cdash-check").innerHTML).toContain("&lt;b&gt;");
    expect(host.querySelector(".cdash-check").title).toBe('pnpm vitest run -t "<b>x</b>"');
  });
});
