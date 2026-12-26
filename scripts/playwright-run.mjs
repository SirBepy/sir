// pnpm run test:view -- [playwright test args]
//
// Runs `playwright test` behind the machine-wide Playwright lock (scripts/playwright-lock.mjs): a second
// run anywhere on the PC (another chat, another worktree) waits for the first instead of starting beside it.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCK_HELD_ENV, acquirePlaywrightLock, forwardStops } from "./playwright-lock.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args[0] === "--") args.shift();

const release = await acquirePlaywrightLock({ label: ["test:view", ...args].join(" ") });
const env = { ...process.env, [LOCK_HELD_ENV]: String(process.pid) };
const child = spawn(process.execPath, [path.join(ROOT, "node_modules/@playwright/test/cli.js"), "test", ...args], { cwd: ROOT, env, stdio: "inherit" });
release.setChild(child.pid);
forwardStops(child);
child.on("error", (e) => {
  console.error(`[playwright-run] could not start playwright: ${e.message}`);
  release();
  process.exit(1);
});
child.on("close", (code) => {
  release();
  process.exit(code ?? 1);
});
