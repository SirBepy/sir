// asserts: src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-swipe.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test, type Page } from "@playwright/test";
import { capture } from "./harness";
import { shotDir } from "./shot-dir";
import { sceneFor, VIEWPORTS, type Viewport } from "./visual-review-scenes";

// The picture-taking half of `pnpm run visual-review` (scripts/visual-review.mjs, docs/architecture/visual-review.md).
// Not a test of the app: it asserts nothing about what it sees, so a broken layout still produces its pictures for a
// reviewer to judge. It runs only when the script sets VR_TARGET, so the full `pnpm run test:view` skips it.

const TARGET = process.env.VR_TARGET ?? "";
const RUN = process.env.VR_RUN ?? "run";
const WANT_STATES = (process.env.VR_STATES ?? "").split(",").map((s) => s.trim()).filter(Boolean);
const WANT_VIEWPORTS = (process.env.VR_VIEWPORTS ?? "phone,desktop,narrow").split(",").map((s) => s.trim()).filter(Boolean);

interface Entry {
  file: string;
  scene: string;
  viewport: Viewport;
  state: string;
  kind: "page" | "crop";
  description: string;
  width: number;
  height: number;
}

function addToManifest(scene: string, entries: Entry[]): string {
  const manifest = path.join(shotDir(), `visual-review-${scene}-${RUN}.manifest.json`);
  const prior = existsSync(manifest) ? (JSON.parse(readFileSync(manifest, "utf8")) as { entries: Entry[] }).entries : [];
  writeFileSync(manifest, JSON.stringify({ scene, run: RUN, entries: [...prior, ...entries] }, null, 2));
  return manifest;
}

async function size(page: Page): Promise<{ width: number; height: number }> {
  return page.viewportSize() ?? { width: 0, height: 0 };
}

test.skip(!TARGET, "run through `pnpm run visual-review`");
test.describe.configure({ mode: "serial" });

if (TARGET) {
  const scene = sceneFor(TARGET);
  const unknown = WANT_STATES.filter((s) => !(s in scene.states));
  if (unknown.length) throw new Error(`[visual-review] scene "${scene.name}" has no state ${unknown.join(", ")}; it has: ${Object.keys(scene.states).join(", ")}`);

  for (const viewport of ["phone", "desktop", "narrow"] as Viewport[]) {
    if (!WANT_VIEWPORTS.includes(viewport)) continue;
    test.describe(`${scene.name} ${viewport}`, () => {
      test.use({
        viewport: VIEWPORTS[viewport],
        // The phone path is a touch device, so tap, pointer type and the swipe's touch events behave as on a phone.
        ...(viewport === "phone" ? { hasTouch: true, isMobile: true } : {}),
      });
      for (const [state, def] of Object.entries(scene.states)) {
        if (!def.viewports.includes(viewport)) continue;
        if (WANT_STATES.length && !WANT_STATES.includes(state)) continue;
        test(state, async ({ page }) => {
          const result = (await def.run(page, viewport)) ?? {};
          // Let a transition that the state just started finish: a half-slid picture would be the harness's, not the app's.
          // A mid-swipe state is the exception, where the held position is the point, so it never waits long.
          if (!def.immediate) await page.waitForTimeout(result.release ? 150 : 400);
          const label = `vr-${scene.name}-${viewport}-${state}`;
          const entries: Entry[] = [];
          const { width, height } = await size(page);
          entries.push({ file: await capture(page, label), scene: scene.name, viewport, state, kind: "page", description: def.description, width, height });
          if (result.crop) {
            const box = await result.crop.boundingBox();
            entries.push({
              file: await capture(result.crop, `${label}-card`), scene: scene.name, viewport, state, kind: "crop",
              description: `${def.description} (close crop of the card)`, width: Math.round(box?.width ?? 0), height: Math.round(box?.height ?? 0),
            });
          }
          if (result.frames) {
            await result.frames(async (suffix, what) => {
              entries.push({ file: await capture(page, `${label}-${suffix}`), scene: scene.name, viewport, state: `${state}/${suffix}`, kind: "page", description: `${def.description}: ${what}`, width, height });
            });
          }
          if (result.release) await result.release();
          console.log(`[visual-review] manifest: ${addToManifest(scene.name, entries)}`);
        });
      }
    });
  }
}
// Reviewed 2026-12-15 (visual-review fixes: press class, edge fade on a swiped card, phone pane clip): the contract this spec asserts still holds.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
