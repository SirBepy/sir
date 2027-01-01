// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// asserts: src/views/sessions/chat-dashboard/feed-swipe.ts, src/views/sessions/chat-dashboard/feed-menu.css, src/views/sessions/chat-dashboard/feed-card.css, e2e/view-harness/visual-review-scenes.ts
// Reviewed 2026-12-26 (Jarvis home R2: visual-review-scenes.ts gains bootChatsWindow, sceneFor is untouched): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-28 (visual-review-scenes.ts gains an opt-in `icons` fixture for the Projects card): the Feed scenes this spec reads are unchanged.
import { test, expect, type Page } from "@playwright/test";
import { sceneFor } from "./visual-review-scenes";

// What the visual review of the Feed (2026-12-15) found in the pictures, as numbers: the moved card stays inside the
// panel on both sides, leaves no lone sliver of a glyph at the edge that cuts it, and a finger resting on a card
// shows a press. The pictures come from the same scene states `pnpm run visual-review` uses (real touch events through
// CDP on mountViewPhone, never scrollLeft), so what is asserted is what the reviewer looked at.

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

const feedState = (name: string) => sceneFor("feed").states[name]!;

/** The pixels of a screen strip as [r,g,b] triples, read back through a canvas (a screenshot is the only view of what is
 *  painted: a clip or a mask changes no layout number). */
async function strip(page: Page, x: number, y: number, width: number, height: number): Promise<number[][]> {
  const b64 = (await page.screenshot({ clip: { x, y, width, height } })).toString("base64");
  return page.evaluate(async (d) => {
    const img = new Image();
    img.src = `data:image/png;base64,${d}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const out: number[][] = [];
    for (let i = 0; i < px.length; i += 4) out.push([px[i]!, px[i + 1]!, px[i + 2]!]);
    return out;
  }, b64);
}

const differs = (a: number[], b: number[]) => Math.abs(a[0]! - b[0]!) + Math.abs(a[1]! - b[1]!) + Math.abs(a[2]! - b[2]!) > 12;

/** How many pixels of a strip differ from `bg`. */
function inkIn(pixels: number[][], bg: number[]): number {
  return pixels.filter((p) => differs(p, bg)).length;
}

async function cardBg(page: Page): Promise<number[]> {
  const css = await page.evaluate(() => getComputedStyle(document.querySelector(".cdash-left .fd-row[data-fd-key]")!).backgroundColor);
  return css.match(/\d+/g)!.slice(0, 3).map(Number);
}

for (const dir of ["left", "right"] as const) {
  test(`a card held mid-swipe ${dir} stays inside the panel: the gutter and the panel border beside it are untouched`, async ({ page }) => {
    const held = (await feedState(`swipe-${dir}-60`).run(page, "phone"))!;
    await page.waitForTimeout(200);
    const item = page.locator(".fd-item.is-swipe-on");
    const box = (await item.boundingBox())!;
    const y = Math.round(box.y + 12);
    // The panel's own pixels beside the swiped card, taken from the gap above it where nothing moves.
    const gap = Math.round(box.y - 5);
    const side = dir === "left" ? { x: 8, w: Math.round(box.x) - 8 } : { x: Math.round(box.x + box.width), w: 378 - Math.round(box.x + box.width) + 8 };
    const beside = await strip(page, side.x, y, side.w, 4);
    const reference = await strip(page, side.x, gap, side.w, 4);
    // The panel border and the page behind it run the full height, so the strip above the card is the same pixel for pixel.
    const changed = beside.filter((p, i) => differs(p, reference[i]!)).length;
    expect(changed, "pixels beside the card that the panel does not own").toBe(0);
    await held.release!();
  });
}

test("a swipe right leaves no sliver of the time at the edge that cuts the card", async ({ page }) => {
  await feedState("swipe-right-released-25").run(page, "phone");
  const item = page.locator(".fd-item.is-swipe-on");
  const box = (await item.boundingBox())!;
  const bg = await cardBg(page);
  // The last 8 px of the card's visible width, between the 10px corner radii: the card's own colour only.
  const ink = await strip(page, Math.round(box.x + box.width) - 8, Math.round(box.y) + 11, 8, Math.round(box.height) - 22);
  expect(inkIn(ink, bg), "glyph pixels in the card's last 8px").toBe(0);
});

test("a swipe left leaves no sliver of the title at the edge that cuts the card", async ({ page }) => {
  await feedState("swipe-left-released-25").run(page, "phone");
  const item = page.locator(".fd-item.is-swipe-on");
  const box = (await item.boundingBox())!;
  const bg = await cardBg(page);
  const ink = await strip(page, Math.round(box.x), Math.round(box.y) + 11, 8, Math.round(box.height) - 22);
  expect(inkIn(ink, bg), "glyph pixels in the card's first 8px").toBe(0);
});

test("a finger resting on a card darkens it a little and lets go when it lifts", async ({ page }) => {
  const pressed = (await feedState("pressed").run(page, "phone"))!;
  const bgOf = (text: string) => page.evaluate((t) => {
    const row = [...document.querySelectorAll<HTMLElement>(".cdash-left .fd-row")].find((e) => e.textContent?.includes(t))!;
    return getComputedStyle(row).backgroundColor;
  }, text);
  await page.waitForTimeout(300);
  const held = await bgOf("Trello is in");
  const other = await bgOf("Add the Trello key");
  expect(held, "the pressed card differs from its untouched sibling").not.toBe(other);
  await pressed.release!();
  await page.waitForTimeout(400);
  expect(await bgOf("Trello is in"), "the card is back to its own colour once the finger lifts").toBe(other);
});
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-16 (visual-review-scenes.ts gained a status-icon scene): this spec drives the feed scene only, its contract is unchanged.
// Reviewed 2026-12-17 (the draft scene opens the card by its words): this spec drives the feed scene only, its contract is unchanged.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Re-run green after the Plan line state change (a stopped sub with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed when the Draft and Note tabs began showing only on an open card (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// The Feed's two-day age rule (topic-model.ts `olderThanCutoff`) leaves this spec's contract as it was: its cards are fresh or of a kind that needs Joe.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (visual-review-scenes.ts opens its chats through the harness's openChat instead of a chat head): the feed scene this spec drives is unchanged, run green.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R8): visual-review-scenes.ts only registers the jarvis-home scene; this spec does not use it.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
