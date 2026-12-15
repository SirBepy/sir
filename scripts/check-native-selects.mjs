#!/usr/bin/env node
// Fails on a native <select> (markup or createElement("select")) in app code.
// The app's dropdown is <cc-select> (src/shared/cc-select), which reads options
// like a <select> does, so a call site changes its tag and keeps its ids.
// Comment-only lines are skipped: several files explain why they avoid <select>.
//
// Zero dependencies, ESM.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

const ROOT = process.cwd();
const SCAN = ["src", "e2e", "index.html"];
const EXT = /\.(ts|js|mjs|html|css)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "target", ".git"]);

// Paths (posix, relative to repo root) allowed to hold a native select.
const ALLOW = [
  // The shared-mockup page shell is plain HTML written by subs, outside the app's styling.
  /^src\/shared\/shared-mockup[^/]*$/,
  /^src\/views\/shared-mockup\//,
];

const PATTERN = /<select[\s>]|createElement\(\s*["'`]select["'`]\s*\)/;
const COMMENT = /^\s*(\/\/|\/\*|\*|<!--)/;

function* walk(p) {
  let entries;
  try {
    entries = readdirSync(p, { withFileTypes: true });
  } catch {
    yield p;
    return;
  }
  for (const e of entries) {
    if (SKIP_DIRS.has(e.name)) continue;
    yield* walk(join(p, e.name));
  }
}

const bad = [];
for (const root of SCAN) {
  for (const file of walk(join(ROOT, root))) {
    if (!EXT.test(file)) continue;
    const rel = relative(ROOT, file).split(sep).join("/");
    if (ALLOW.some((re) => re.test(rel))) continue;
    let text;
    try {
      text = readFileSync(file, "utf8");
    } catch {
      continue;
    }
    text.split("\n").forEach((line, i) => {
      if (COMMENT.test(line)) return;
      if (PATTERN.test(line)) bad.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
}

if (bad.length) {
  console.error("Native <select> found; use <cc-select> (src/shared/cc-select) instead:\n" + bad.join("\n"));
  process.exit(1);
}
console.log("check-native-selects: ok");
