// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// asserts: src/styles/tokens.css, src/styles/base.css, src/views/sessions/session-statusbar.css, src/shared/chat/composer.css, src/views/sessions/chat-dashboard/feed-card.css, src/views/sessions/chat-dashboard/feed-draft-card.css, src/views/sessions/chat-dashboard/feed-history.css, src/views/sessions/chat-dashboard/feed-yesno.css, src/views/sessions/chat-dashboard/feed-menu.css, src/shared/chat/caret-popup/popup.css, src/views/sessions/sessions.css
import { expect, test, type Page } from "@playwright/test";
import { openNarrow, VIEWPORTS } from "./visual-review-scenes";
// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field; feed-yesno.css keeps only the Yes and No buttons): the contract this spec asserts still holds.

// The desktop app in a small window has a mouse: a control there keeps its desktop size, and only a touch screen
// gets the finger-sized one. The 768px query used to hand every narrow window the phone's 44px buttons and 34px
// chips (Joe's small-window screenshots, 2026-12-17); touch sizing now sits under `(pointer: coarse)` too.

const SELECTORS = {
  send: "#session-pane .composer-field-send",
  plus: "#session-pane .composer-plus-in",
  chip: "#session-pane .sb-chip",
} as const;

async function heights(page: Page, selectors: string[]): Promise<number[]> {
  return page.evaluate((sels) => sels.map((s) => {
    const el = document.querySelector<HTMLElement>(s);
    return el ? Math.round(el.getBoundingClientRect().height) : -1;
  }), selectors);
}

const CHAT = [SELECTORS.send, SELECTORS.plus, SELECTORS.chip];

test.describe("narrow desktop window, mouse", () => {
  test.use({ viewport: VIEWPORTS.narrow });

  test("composer buttons and status chips are the wide desktop's size", async ({ page }) => {
    await openNarrow(page, "messages", true, "desktop");
    const wide = await heights(page, CHAT);
    await openNarrow(page, "messages", true, "narrow");
    const narrow = await heights(page, CHAT);
    expect(wide.every((h) => h > 0)).toBe(true);
    expect(narrow).toEqual(wide);
  });

  test("the Feed's Clear all is the wide desktop's size", async ({ page }) => {
    await openNarrow(page, "dashboard", true, "desktop");
    const wide = await heights(page, ["#session-pane .fd-all"]);
    await openNarrow(page, "dashboard", true, "narrow");
    expect(await heights(page, ["#session-pane .fd-all"])).toEqual(wide);
    expect(wide[0]).toBeGreaterThan(0);
  });

  test("Send is painted level with the message field: same centre, fills its whole box", async ({ page }) => {
    await openNarrow(page, "messages", true, "narrow");
    await page.getByPlaceholder("Type a message").fill("make the tags a bit smaller");
    await page.mouse.move(630, 400);
    await page.waitForTimeout(300);
    const send = (await page.locator(SELECTORS.send).first().boundingBox())!;
    const field = (await page.locator("#session-pane .session-composer .composer-field").first().boundingBox())!;
    const png = await page.screenshot({ animations: "disabled", clip: { x: Math.floor(send.x) - 2, y: Math.floor(send.y) - 6, width: Math.ceil(send.width) + 4, height: Math.ceil(send.height) + 12 } });
    // The pixels: the button's own fill is the only strongly violet thing inside its column.
    const painted = await page.evaluate(async ({ data }) => {
      const img = new Image();
      img.src = `data:image/png;base64,${data}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d")!;
      g.drawImage(img, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      let minY = 1e9, maxY = -1;
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          const i = (y * c.width + x) * 4;
          if (px[i + 2]! > 220 && px[i]! > 120 && px[i]! < 210 && px[i + 1]! > 90 && px[i + 1]! < 170) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
        }
      }
      return { minY, maxY };
    }, { data: png.toString("base64") });
    const top = Math.floor(send.y) - 6;
    const paintedH = painted.maxY - painted.minY + 1;
    const paintedCentre = top + (painted.minY + painted.maxY + 1) / 2;
    expect(Math.abs(paintedH - send.height)).toBeLessThanOrEqual(2);
    expect(Math.abs(paintedCentre - (field.y + field.height / 2))).toBeLessThanOrEqual(1.5);
  });
});

test.describe("narrow window with a finger", () => {
  test.use({ viewport: VIEWPORTS.narrow, hasTouch: true, isMobile: true });

  test("composer buttons and status chips keep the finger size", async ({ page }) => {
    await openNarrow(page, "messages", true, "narrow");
    const [send, plus, chip] = await heights(page, CHAT);
    expect(send).toBe(44);
    expect(plus).toBe(44);
    expect(chip).toBe(34);
  });
});
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed when the Draft and Note tabs began showing only on an open card (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (G7: a Google account gets tray dials, dashboard cards, phone header dials and a Settings line beside Claude's): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-27 for round R4 (on the desktop Jarvis has no bars across the top: its header shows only the detached window's menu button and its chips sit under the message box; a project's and a sub's chat keep both bars; Ctrl+Shift+D opens the project page in place): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R8): sessions.css gives the phone header dial placeholders a base darker than the header; this spec does not draw them.

// Reviewed 2026-12-29 (Jarvis's box lists projects on @, a new project picker row in the caret popup): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
