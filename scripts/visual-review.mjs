// pnpm run visual-review -- <scene | view-hash | path/to/x.view.spec.ts> [--states a,b] [--viewports phone,desktop] [--port N]
//
// Mounts a surface through the view harness (e2e/view-harness: mountViewPhone for the phone, mountView for the
// desktop), drives named states, and writes labelled PNGs under .for_bepy/screenshots/<id>/ plus a manifest.
// Needs no live app, daemon, phone or billing. Reads docs/architecture/visual-review.md for what a reviewer does with it.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCK_HELD_ENV, acquirePlaywrightLock, forwardStops } from "./playwright-lock.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const out = { target: "", states: "", viewports: "", port: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") continue;
    if (a === "--states") out.states = argv[++i] ?? "";
    else if (a === "--viewports") out.viewports = argv[++i] ?? "";
    else if (a === "--port") out.port = argv[++i] ?? "";
    else if (a.startsWith("--")) throw new Error(`unknown flag ${a}`);
    else if (!out.target) out.target = a;
    else throw new Error(`one target only, got "${out.target}" and "${a}"`);
  }
  return out;
}

const USAGE = `usage: pnpm run visual-review -- <scene | view-hash | x.view.spec.ts> [--states a,b] [--viewports phone,desktop] [--port N]
  scene "feed" has idle, old-data, hover, menu, pressed, swipe-left, swipe-right, swipe-left-released, swipe-right-released
  any other word is a route hash ("settings", "schedule"): mounted on the boot seed, idle only
  a .view.spec.ts path runs that spec and lists the pictures its capture() calls wrote`;

let args;
try { args = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`${e.message}\n${USAGE}`); process.exit(2); }
if (!args.target) { console.error(USAGE); process.exit(2); }

const isSpec = args.target.endsWith(".view.spec.ts");
// A port derived from this tree's path, never 4420: reuseExistingServer would otherwise serve ANOTHER worktree's source.
const port = args.port || process.env.VIEW_HARNESS_PORT || String(4500 + (parseInt(createHash("sha1").update(ROOT).digest("hex").slice(0, 6), 16) % 400));
const run = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);

const env = { ...process.env, VIEW_HARNESS_PORT: port, VR_RUN: run };
const pwArgs = ["node_modules/@playwright/test/cli.js", "test", "--workers=1", "--reporter=line"];
if (isSpec) {
  pwArgs.push(args.target);
} else {
  Object.assign(env, { VR_TARGET: args.target, VR_STATES: args.states, VR_VIEWPORTS: args.viewports || "phone,desktop,narrow" });
  pwArgs.push("e2e/view-harness/visual-review.view.spec.ts");
}

// One Playwright process on the whole PC: the machine-wide lock makes this wait for any other run
// (test:view, another chat's visual review) instead of starting beside it.
const release = await acquirePlaywrightLock({ label: `visual-review ${args.target}` });
env[LOCK_HELD_ENV] = String(process.pid);
const child = spawn(process.execPath, pwArgs, { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
release.setChild(child.pid);
forwardStops(child);
let stdout = "";
child.stdout.on("data", (d) => { stdout += d; process.stdout.write(d); });
child.stderr.on("data", (d) => process.stderr.write(d));
child.on("close", (code) => {
  release();
  let entries = [];
  let manifest = "";
  if (isSpec) {
    const files = [...new Set([...stdout.matchAll(/\[capture\] (.+\.png)/g)].map((m) => m[1].trim()))];
    entries = files.map((file) => ({ file, scene: args.target, state: path.basename(file, ".png"), kind: "page", description: "written by the spec's own capture()" }));
  } else {
    const found = [...stdout.matchAll(/\[visual-review\] manifest: (.+\.manifest\.json)/g)].map((m) => m[1].trim());
    manifest = found.at(-1) ?? "";
    if (manifest) entries = JSON.parse(readFileSync(manifest, "utf8")).entries;
  }
  console.log("\n[visual-review] pictures (open each with the Read tool):");
  for (const e of entries) console.log(`  ${e.viewport ?? "-"}\t${e.state}\t${e.kind}\t${e.file}`);
  if (manifest) console.log(`[visual-review] manifest: ${manifest}`);
  if (code !== 0) console.error(`[visual-review] playwright exited ${code}: a state that failed to drive has no picture, say so in the review`);
  if (!entries.length) { console.error("[visual-review] no pictures were written"); process.exit(code || 1); }
  process.exit(code ?? 1);
});
