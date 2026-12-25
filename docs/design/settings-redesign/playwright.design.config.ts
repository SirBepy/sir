// Renders the Settings redesign pictures (shoot.design.ts) inside the real app,
// booted by the view harness against a mocked backend. Reuses the harness config
// and only points it at this folder; the vite it starts still runs from the repo
// root. Run from the repo root, on a port of its own so it never reuses another
// worktree's vite:
//   $env:VIEW_HARNESS_PORT=4487; pnpm exec playwright test --config docs/design/settings-redesign/playwright.design.config.ts
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@playwright/test";
import base from "../../../playwright.config";

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  ...base,
  testDir: here,
  testMatch: "shoot.design.ts",
  fullyParallel: false,
  workers: 1,
  webServer: { ...(base.webServer as object), cwd: path.resolve(here, "../../..") } as typeof base.webServer,
});
