// asserts: scripts/check-native-selects.mjs
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const SCRIPT = resolve(process.cwd(), "scripts/check-native-selects.mjs");

function run(files) {
  const dir = mkdtempSync(join(tmpdir(), "native-selects-"));
  mkdirSync(join(dir, "src"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, "src", name), text);
  return spawnSync(process.execPath, [SCRIPT], { cwd: dir, encoding: "utf8" });
}

describe("check-native-selects", () => {
  it("fails on a select in markup", () => {
    const r = run({ "a.ts": "const h = `<select id=\"x\"></select>`;\n" });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("src/a.ts:1");
  });

  it("fails on createElement select", () => {
    expect(run({ "a.ts": "document.createElement('select');\n" }).status).toBe(1);
  });

  it("passes on cc-select and on comment-only mentions", () => {
    const r = run({ "a.ts": "// not a <select>\nconst h = '<cc-select></cc-select>';\n" });
    expect(r.status).toBe(0);
  });
});
