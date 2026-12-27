// asserts: scripts/test-related.mjs
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { walk, importersMap, relatedTests } from "../scripts/test-related.mjs";

let root;
const put = (rel, text) => {
  const p = join(root, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
};

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "test-related-"));
  put("src/leaf.ts", "export const x = 1;\n");
  put("src/mid.ts", 'import { x } from "./leaf";\nexport const y = x;\n');
  put("src/far.ts", 'export { y } from "./mid.js";\n');
  put("src/style.css", '@import "./parts/head.css";\n@import url("tail.css");\na {}\n');
  put("src/parts/head.css", "b {}\n");
  put("src/tail.css", "c {}\n");
  put("tests/direct.test.mjs", 'import { x } from "../src/leaf.ts";\n');
  put("tests/second.test.mjs", 'import { y } from "../src/mid";\n');
  put("tests/third.test.mjs", 'import { y } from "../src/far";\n');
  put("tests/mocked.test.mjs", 'vi.mock("../src/leaf.ts", () => ({}));\n');
  // Split so the repo's own scans do not read this line as this file's header.
  put("tests/ui.test.mjs", "// " + "asserts: src/leaf.ts\n");
  put("tests/css.test.mjs", 'import css from "../src/style.css?raw";\n');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

const related = (changed) => relatedTests(changed, importersMap([...walk(join(root, "src")), ...walk(join(root, "tests"))], root));

describe("test-related", () => {
  it("picks tests up to two import links away and stops there", () => {
    expect(related(["src/leaf.ts"])).toEqual([
      "tests/direct.test.mjs",
      "tests/mocked.test.mjs",
      "tests/second.test.mjs",
      "tests/ui.test.mjs",
    ]);
  });

  it("links a .js specifier to its .ts file and a re-export to its source", () => {
    expect(related(["src/mid.ts"])).toEqual(["tests/second.test.mjs", "tests/third.test.mjs"]);
  });

  it("links a non-code import written with a query", () => {
    expect(related(["src/style.css"])).toEqual(["tests/css.test.mjs"]);
  });

  it("follows a stylesheet's @import to the test that reads the sheet", () => {
    expect(related(["src/parts/head.css"])).toEqual(["tests/css.test.mjs"]);
    expect(related(["src/tail.css"])).toEqual(["tests/css.test.mjs"]);
  });

  it("a changed test file picks itself", () => {
    expect(related(["tests/third.test.mjs"])).toEqual(["tests/third.test.mjs"]);
  });
});
