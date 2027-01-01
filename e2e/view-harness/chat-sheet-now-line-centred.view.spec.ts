// asserts: src/views/sessions/chat-dashboard/chat-sheet.css, src/views/sessions/sessions.css, src/views/sessions/chat-dashboard/sheet-now-line.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Joe, 2026-12-15, over a crop of the open sheet's foot: "this icon is not vertically centered".
// The red Stop square sat above the elapsed time's centre line. Measured from the painted pixels
// (the square is a ::before, so no box can be read), against the elapsed text's own box.

const history = {
  events: [
    { type: "user_message", content: [{ type: "text", text: "Check the modal." }], timestamp: 0, remote_echo: false, is_meta: false },
    { type: "tool_use", tool_name: "PowerShell", input: { command: "rg -n prompt-card src" }, id: "tu-1", timestamp: 0, parent_tool_use_id: null },
  ],
  oldest_seq: 0,
  newest_seq: 1,
  has_more: false,
};

async function open(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 700 });
  const sess = sessionInstance({ busy: true, awaiting: null });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: "dashboard" },
      list_instances: [sess],
      get_active_sessions: [sess],
      load_history_page: history,
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").first().waitFor();
  await waitForPaneSettled(page);
  await page.locator("#session-pane .cs-ib").click();
  await page.locator("#session-pane .cs-now .thinking-pause-btn").waitFor();
}

test("the red Stop square is centred on the line, level with the elapsed time", async ({ page }) => {
  await open(page);
  const btn = page.locator("#session-pane .cs-now .thinking-pause-btn");
  const elapsed = page.locator("#session-pane .cs-now .thinking-elapsed");
  const b = (await btn.boundingBox())!;
  const e = (await elapsed.boundingBox())!;
  const row = (await page.locator("#session-pane .cs-now").boundingBox())!;
  // The red is the button's own colour: find the square in a shot of the row.
  const png = await page.locator("#session-pane .cs-now").screenshot({ animations: "disabled" });
  const sq = await page.evaluate(async ({ data }) => {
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
        // Strong red: the danger colour, which no other pixel in the line shares.
        if (px[i]! > 180 && px[i + 1]! < 120 && px[i + 2]! < 120) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
      }
    }
    return { cy: (minY + maxY + 1) / 2, h: maxY - minY + 1 };
  }, { data: png.toString("base64") });
  const squareCentre = row.y + sq.cy;
  expect(b.height).toBe(24);
  expect(sq.h).toBeGreaterThan(5);
  expect(Math.abs(squareCentre - (row.y + 1 + (row.height - 1) / 2))).toBeLessThanOrEqual(1);
  expect(Math.abs(squareCentre - (e.y + e.height / 2))).toBeLessThanOrEqual(1);
  await capture(page.locator("#session-pane .cs-now"), "chat-sheet-now-stop-centred");
});
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Reviewed 2026-12-21 (G7: a Google account gets tray dials, dashboard cards, phone header dials and a Settings line beside Claude's): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it; a red here is also red or flaky on pristine HEAD.
// Reviewed 2026-12-26 (a glyph read that misses puts the sheet line's light out): a real browser reads the glyph, so what this spec asserts is unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R8): sessions.css gives the phone header dial placeholders a base darker than the header; this spec does not draw them.

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
