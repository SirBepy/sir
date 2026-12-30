// No `#!` line: a test imports this file, and in a CRLF checkout vite's SSR
// transform misses the hashbang and hoists the imports above it, a SyntaxError.
// It runs through `node` (package.json's test:related) anyway.
//
// Runs the vitest files close to the given files in the import graph, for a
// per-change run: a test that imports a changed file, or imports a file that
// imports it (depth 2). The full suite at the push gate covers what sits further out.
//
// Why not `vitest related`: it walks the graph through vite's transform
// pipeline, one test file at a time, and on 2026-12-26 it had not started a
// single test after 30 minutes on a loaded PC, longer than a full run. Why not
// the whole graph: this SPA is so connected that one leaf (chunked-upload.ts)
// reaches 431 of 779 test files at full depth and 3 at depth 2. Joe picked
// depth 2 (2026-12-26).
//
// The scan reads import text, so a vi.mock path, an `// asserts:` header and a
// type-only import all count as a link. A stylesheet's `@import` counts too: the
// Plan card's CSS is split into parts that only another .css file imports.
//
// Usage: pnpm run test:related <file> [file...]   (no files: git diff HEAD)
// `--list` prints the test files without running them; extra vitest flags go after `--`.

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const ROOT = process.cwd();
export const DEPTH = 2;
const SOURCE_EXT = /\.(ts|tsx|mts|js|mjs)$/;
const SCANNED_EXT = /\.(ts|tsx|mts|js|mjs|css)$/;
// A change here can move any test, so it runs them all.
const RUN_ALL = /^(vitest\.config\.mjs|package\.json|pnpm-lock\.yaml|tsconfig\.json|tests\/helpers\/)/;
const SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(?\s*|\bvi\.(?:mock|doMock|importActual)\s*\(\s*)["'`]([^"'`]+)["'`]/g;
const ASSERTS_RE = /\/\/\s*asserts:\s*(.+)$/gm;
const CSS_IMPORT_RE = /@import\s+(?:url\(\s*)?["']([^"']+)["']/g;

const posix = (p) => p.split("\\").join("/");

export function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (SCANNED_EXT.test(e.name)) out.push(p);
  }
  return out;
}

/**
 * A relative specifier as the file it names: as written, with an extension
 * added, a .js written for its .ts, or an index file. Looked up in the set of
 * scanned files, not on disk: a stat per guess made the scan take 27 s.
 * A non-code import (`./x.css?raw`, a .png) is linked as written.
 */
function resolveSpecifier(root, fromFile, spec, known) {
  const base = posix(relative(root, resolve(dirname(fromFile), spec.replace(/\?.*$/, ""))));
  const tries = [base, ...[".ts", ".tsx", ".mjs", ".js"].map((x) => base + x), base.replace(/\.js$/, ".ts"), `${base}/index.ts`];
  const found = tries.find((t) => known.has(t));
  if (found) return found;
  const nonCode = /\.[a-z]+$/i.test(base) && !SOURCE_EXT.test(base);
  return nonCode ? base : null;
}

/** file -> the files that import it, all repo-relative posix paths. */
export function importersMap(files, root = ROOT) {
  const importers = new Map();
  const known = new Set(files.map((f) => posix(relative(root, f))));
  const link = (dep, by) => {
    if (!importers.has(dep)) importers.set(dep, new Set());
    importers.get(dep).add(by);
  };
  for (const file of files) {
    const rel = posix(relative(root, file));
    const text = readFileSync(file, "utf8");
    if (rel.endsWith(".css")) {
      for (const m of text.matchAll(CSS_IMPORT_RE)) {
        // A bare CSS @import name is relative to the sheet; a URL or rooted path is not ours.
        if (/^[a-z]+:|^\//i.test(m[1])) continue;
        const dep = resolveSpecifier(root, file, m[1].startsWith(".") ? m[1] : `./${m[1]}`, known);
        if (dep) link(dep, rel);
      }
      continue;
    }
    for (const m of text.matchAll(SPECIFIER_RE)) {
      if (!m[1].startsWith(".")) continue;
      const dep = resolveSpecifier(root, file, m[1], known);
      if (dep) link(dep, rel);
    }
    for (const m of text.matchAll(ASSERTS_RE)) {
      for (const p of m[1].split(",")) if (p.trim()) link(posix(p.trim()), rel);
    }
  }
  return importers;
}

const isTest = (rel) => rel.startsWith("tests/") && rel.endsWith(".test.mjs");

/** The test files at most `depth` import links from a changed file; a changed test file counts itself. */
export function relatedTests(changed, importers, depth = DEPTH) {
  const seen = new Set(changed);
  let frontier = [...changed];
  for (let d = 0; d < depth && frontier.length > 0; d++) {
    const next = [];
    for (const file of frontier) {
      for (const by of importers.get(file) ?? []) {
        if (seen.has(by)) continue;
        seen.add(by);
        next.push(by);
      }
    }
    frontier = next;
  }
  return [...seen].filter(isTest).sort();
}

// cmd.exe refuses a command line over 8191 characters ("The command line is too long", no test runs, seen with 345 related
// files on 2026-12-27); the fixed words of the line and the pass-through flags come off this budget.
export const CMD_LINE_BUDGET = 7000;

/** The targets as lists that each fit `budget` characters beside the fixed command words and `passThrough`. Every chunk holds
 *  at least one target, and no targets (run everything) is one empty chunk. */
export function chunkTargets(targets, passThrough = [], budget = CMD_LINE_BUDGET) {
  if (targets.length === 0) return [[]];
  const fixed = ["pnpm", "exec", "vitest", "run", ...passThrough].reduce((n, w) => n + w.length + 1, 0);
  const chunks = [[]];
  let used = fixed;
  for (const t of targets) {
    const cur = chunks[chunks.length - 1];
    if (cur.length > 0 && used + t.length + 1 > budget) {
      chunks.push([t]);
      used = fixed + t.length + 1;
    } else {
      cur.push(t);
      used += t.length + 1;
    }
  }
  return chunks;
}

function main() {
  const dash = process.argv.indexOf("--");
  const own = dash === -1 ? process.argv.slice(2) : process.argv.slice(2, dash);
  const listOnly = own.includes("--list");
  const args = own.filter((a) => a !== "--list");
  const passThrough = dash === -1 ? [] : process.argv.slice(dash + 1);
  const changed = (args.length > 0 ? args : execFileSync("git", ["diff", "--name-only", "HEAD"], { cwd: ROOT, encoding: "utf8" }).split("\n"))
    .map((f) => posix(f.trim()).replace(/^\.\//, ""))
    .filter(Boolean);
  // A mistyped path matches nothing and would read as "no tests needed".
  for (const f of changed) if (!existsSync(join(ROOT, f))) console.log(`test-related: ${f} does not exist (deleted or mistyped)`);

  let targets;
  if (changed.some((f) => RUN_ALL.test(f))) {
    console.log("test-related: a config or test helper changed, running every test");
    targets = [];
  } else {
    targets = relatedTests(changed, importersMap([...walk(join(ROOT, "src")), ...walk(join(ROOT, "tests"))]));
    if (targets.length === 0) {
      console.log(`test-related: no vitest file within ${DEPTH} imports of ${changed.join(", ")}`);
      return 0;
    }
    console.log(`test-related: ${targets.length} test file(s)`);
  }
  if (listOnly) {
    for (const t of targets) console.log(t);
    return 0;
  }
  // One vitest run per chunk on Windows (see `chunkTargets`); the others take the whole list in one run.
  let status = 0;
  for (const chunk of chunkTargets(targets, passThrough, process.platform === "win32" ? CMD_LINE_BUDGET : Infinity)) {
    // shell: pnpm is a .cmd shim on Windows.
    const run = spawnSync("pnpm", ["exec", "vitest", "run", ...chunk, ...passThrough], { cwd: ROOT, stdio: "inherit", shell: process.platform === "win32" });
    status ||= run.status ?? 1;
  }
  return status;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename ?? "")) process.exit(main());
