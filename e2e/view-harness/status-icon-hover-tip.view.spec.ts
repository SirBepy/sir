// asserts: src/views/sessions/chat-dashboard/status-icon.css, src/views/sessions/chat-dashboard/status-icon.ts, src/views/sessions/chat-dashboard/status-tip.ts, src/views/sessions/session-thinking-bar.ts
import path from "node:path";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { shotDir } from "./shot-dir";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Joe, 2026-12-16: the activity icon at the box's bottom left answers a hover like the "+" and Send, and its tip is
// fixed rows (the clock, the action, the file or command, a plain "only thinking" state) with no "click to open".
// Alignment and clipping are read from painted pixels and element boxes, never by eye. Pictures carry SHOT_TAG.

const TAG = process.env.SHOT_TAG ?? "now";
const NOW = Date.now();
const LONG_PATH = "C:/Users/tecno/Desktop/Projects/claude_conductor/src/views/sessions/chat-dashboard/status-icon-hover-tip.ts";
const LONG_COMMAND = "pnpm vitest run --poolOptions.threads.maxThreads=5 --poolOptions.threads.minThreads=1 tests/status-line.test.mjs";

const user = { type: "user_message", content: [{ type: "text", text: "Check the modal." }], timestamp: NOW - 83_000, remote_echo: false, is_meta: false };
const use = (tool_name: string, input: Record<string, unknown>, id = "tu-1") => ({ type: "tool_use", tool_name, input, id, timestamp: NOW - 80_000, parent_tool_use_id: null });
const result = (id = "tu-1") => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: "ok" }, is_error: false, timestamp: NOW - 70_000 });

const page_ = (events: unknown[]) => ({ events, oldest_seq: 0, newest_seq: events.length, has_more: false });
const invoke = (events: unknown[], busy: boolean) => {
  const sess = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc", busy, awaiting: null });
  return {
    ...SESSIONS_BASE_INVOKE,
    get_settings: { theme: "void", chatView: "dashboard" },
    list_instances: [sess], get_active_sessions: [sess],
    list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
    load_history_page: page_(events),
    get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
  };
};

const pane = (page: Page) => page.locator("#session-pane");
const ib = (page: Page) => pane(page).locator(".composer-shell .cs-ib");
const tip = (page: Page) => pane(page).locator(".composer-shell .cs-tip");

interface Ink { left: number; top: number; right: number; bottom: number; w: number; h: number }

/** The painted pixels of `box` (page coordinates) that differ from the colour most of it is made of. */
async function ink(page: Page, box: { x: number; y: number; width: number; height: number }): Promise<Ink | null> {
  const png = await page.screenshot({ clip: box, animations: "disabled" });
  return page.evaluate(async ({ data }) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, c.width, c.height).data;
    const counts = new Map<number, number>();
    for (let i = 0; i < px.length; i += 4) {
      const k = (px[i]! << 16) | (px[i + 1]! << 8) | px[i + 2]!;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    let bg = 0, best = -1;
    for (const [k, n] of counts) if (n > best) { best = n; bg = k; }
    const br = (bg >> 16) & 255, bgn = (bg >> 8) & 255, bb = bg & 255;
    let left = 1e9, top = 1e9, right = -1, bottom = -1;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        const i = (y * c.width + x) * 4;
        if (Math.abs(px[i]! - br) + Math.abs(px[i + 1]! - bgn) + Math.abs(px[i + 2]! - bb) > 60) {
          left = Math.min(left, x); right = Math.max(right, x + 1); top = Math.min(top, y); bottom = Math.max(bottom, y + 1);
        }
      }
    }
    const k = devicePixelRatio;
    return right < 0 ? null : { left: left / k, top: top / k, right: right / k, bottom: bottom / k, w: (right - left) / k, h: (bottom - top) / k };
  }, { data: png.toString("base64") });
}

/** What a CSS colour expression computes to, read off a throwaway element so it compares as the browser prints it. */
const colour = (page: Page, expr: string) => page.evaluate((e) => {
  const p = document.createElement("i");
  p.style.cssText = `position:absolute;color:${e}`;
  document.body.appendChild(p);
  const c = getComputedStyle(p).color;
  p.remove();
  return c;
}, expr);

const boxOf = async (l: Locator) => (await l.boundingBox())!;

/** The painted ring and glyph of the hovered button, against the button's own centre. */
async function expectCircled(page: Page, seat: "rest" | "lifted" = "rest"): Promise<void> {
  const b = await boxOf(ib(page));
  // Two pixels around the button only: the placeholder starts 6px right of it and must not count as ring.
  const pad = 2;
  const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
  // On the box's edge the ring crosses the field's own border line, so its box cannot be read from the ink there.
  if (seat === "rest") {
    const ring = (await ink(page, { x: b.x - pad, y: b.y - pad, width: b.width + 2 * pad, height: b.height + 2 * pad }))!;
    expect(Math.abs(b.x - pad + (ring.left + ring.right) / 2 - cx)).toBeLessThanOrEqual(0.75);
    expect(Math.abs(b.y - pad + (ring.top + ring.bottom) / 2 - cy)).toBeLessThanOrEqual(0.75);
    expect(ring.w).toBeGreaterThanOrEqual(22);
    expect(ring.w).toBeLessThanOrEqual(26);
  }
  const inner = (await ink(page, { x: b.x + 5, y: b.y + 5, width: b.width - 10, height: b.height - 10 }))!;
  expect(Math.abs(b.x + 5 + (inner.left + inner.right) / 2 - cx)).toBeLessThanOrEqual(1.5);
  expect(Math.abs(b.y + 5 + (inner.top + inner.bottom) / 2 - cy)).toBeLessThanOrEqual(1.5);
}

/** The tip's rows line up, nothing is cut off, and it sits inside the window. */
async function expectTipSound(page: Page, kind: string): Promise<void> {
  const t = tip(page);
  await expect(t).toHaveAttribute("data-kind", kind);
  const win = page.viewportSize()!;
  const tb = await boxOf(t);
  expect(tb.x).toBeGreaterThanOrEqual(0);
  expect(tb.y).toBeGreaterThanOrEqual(0);
  expect(tb.x + tb.width).toBeLessThanOrEqual(win.width);
  expect(tb.y + tb.height).toBeLessThanOrEqual(win.height);
  const action = await boxOf(t.locator(".cs-tip-action"));
  const time = await boxOf(t.locator(".cs-tip-time"));
  // The clock keeps the right edge of the first row; the action starts where the second row starts.
  expect(Math.abs(time.x + time.width - (tb.x + tb.width - 11))).toBeLessThanOrEqual(1);
  expect(action.x + action.width).toBeLessThanOrEqual(time.x);
  expect(Math.abs(action.x - (tb.x + 11))).toBeLessThanOrEqual(1);
  const clipped = await t.evaluate((el) => [".cs-tip-action", ".cs-tip-body"].map((s) => {
    const n = el.querySelector<HTMLElement>(s)!;
    return n.scrollWidth - n.clientWidth;
  }));
  expect(clipped[0]).toBeLessThanOrEqual(0);
  expect(clipped[1]).toBeLessThanOrEqual(0);
  // Painted ink stays inside the tip's own padding: nothing touches or crosses its edge.
  const painted = (await ink(page, { x: tb.x + 2, y: tb.y + 2, width: tb.width - 4, height: tb.height - 4 }))!;
  expect(painted.left).toBeGreaterThanOrEqual(8);
  expect(painted.right).toBeLessThanOrEqual(tb.width - 4 - 8);
  expect(painted.top).toBeGreaterThanOrEqual(4);
  expect(painted.bottom).toBeLessThanOrEqual(tb.height - 4 - 4);
}

test.describe("status icon hover and tip / desktop", () => {
  test.use({ viewport: { width: 1000, height: 700 } });

  async function open(page: Page, events: unknown[], busy = true): Promise<void> {
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invoke(events, busy) });
    await openChat(page, "main");
    await pane(page).locator(".session-composer").first().waitFor();
    await waitForPaneSettled(page);
    await expect(pane(page).locator(".cdash")).toBeVisible();
    await page.waitForTimeout(300);
  }

  test("at rest the empty box shows a bare glyph; hover draws the circle in the colour of the + and Send hover", async ({ page }) => {
    await open(page, [user, use("PowerShell", { command: "rg -n prompt-card src" })]);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(300);
    const ring = (el: Element) => { const s = getComputedStyle(el, "::after"); return { opacity: s.opacity, border: s.borderTopColor, bg: s.backgroundColor }; };
    const rest = await ib(page).evaluate(ring);
    expect(rest.opacity).toBe("0");
    await capture(pane(page), `icon-${TAG}-rest`);
    await ib(page).hover();
    await page.waitForTimeout(450);
    const hot = await ib(page).evaluate(ring);
    expect(hot.opacity).toBe("1");
    // The edge is the field's focus colour at 75%, the tint is 10% of it: the same recipe composer.css gives the "+" and Send.
    expect(hot.border).toBe(await colour(page, "color-mix(in srgb, var(--color-primary) 75%, transparent)"));
    expect(hot.bg).not.toBe(rest.bg);
    // The glyph takes the accent like the + does.
    expect(await ib(page).evaluate((el) => getComputedStyle(el).color)).toBe(await colour(page, "var(--color-primary)"));
    await expectCircled(page);
    await capture(pane(page), `icon-${TAG}-hover`);
    // The effect takes no room and moves nothing.
    const b = await boxOf(ib(page));
    expect([b.width, b.height]).toEqual([24, 24]);
  });

  test("idle: hover also draws the circle, and the tip rests on Idle in the same two rows", async ({ page }) => {
    await open(page, [user], false);
    await ib(page).hover();
    await page.waitForTimeout(450);
    await expectCircled(page);
    await expectTipSound(page, "idle");
    await expect(tip(page).locator(".cs-tip-action")).toHaveText("Idle");
    await expect(tip(page).locator(".cs-tip-time")).toHaveText("");
    await capture(pane(page), `tip-${TAG}-idle`);
  });

  test("thinking only: says so plainly, no file, a clock in its own space", async ({ page }) => {
    await open(page, [user]);
    await ib(page).hover();
    await page.waitForTimeout(450);
    await expectCircled(page);
    await expectTipSound(page, "thinking");
    await expect(tip(page).locator(".cs-tip-action")).toHaveText("Thinking");
    await expect(tip(page).locator(".cs-tip-time")).toHaveText(/^1:\d\d$/);
    await expect(tip(page).locator(".cs-tip-body")).toHaveText("No file or command, Claude is only thinking");
    await expect(tip(page).locator(".cs-tip-body")).not.toHaveClass(/is-target/);
    await expect(tip(page)).not.toContainText(/click to open/i);
    await capture(pane(page), `tip-${TAG}-thinking`);
  });

  test("reading a file: the long path is cut in the middle, the whole path is the title", async ({ page }) => {
    await open(page, [user, use("Read", { file_path: LONG_PATH })]);
    await ib(page).hover();
    await page.waitForTimeout(450);
    await expectTipSound(page, "tool");
    await expect(tip(page).locator(".cs-tip-action")).toHaveText("Reading a file");
    const body = tip(page).locator(".cs-tip-body");
    await expect(body).toHaveClass(/is-target/);
    const shown = (await body.textContent())!;
    expect(shown).toContain("…");
    expect(shown.endsWith("status-icon-hover-tip.ts")).toBe(true);
    expect(shown.startsWith("C:/Users")).toBe(true);
    await expect(body).toHaveAttribute("title", LONG_PATH);
    await capture(pane(page), `tip-${TAG}-reading`);
  });

  test("running a command: the command is the second row, cut in the middle when long", async ({ page }) => {
    await open(page, [user, use("PowerShell", { command: LONG_COMMAND })]);
    await ib(page).hover();
    await page.waitForTimeout(450);
    await expectTipSound(page, "tool");
    await expect(tip(page).locator(".cs-tip-action")).toHaveText("Running a command");
    const body = tip(page).locator(".cs-tip-body");
    expect((await body.textContent())!.length).toBeLessThanOrEqual(40);
    await expect(body).toHaveAttribute("title", LONG_COMMAND);
    await capture(pane(page), `tip-${TAG}-command`);
  });

  test("between calls: a returned call reads as thinking about it, not as still running it", async ({ page }) => {
    await open(page, [user, use("Read", { file_path: LONG_PATH }), result()]);
    await ib(page).hover();
    await page.waitForTimeout(450);
    await expectTipSound(page, "thinking");
    await expect(tip(page).locator(".cs-tip-body")).toHaveText("Finished with the file, now thinking it over");
    await capture(pane(page), `tip-${TAG}-between`);
  });

  test("the pointer can cross the gap to the tip, and a click still opens the sheet", async ({ page }) => {
    await open(page, [user, use("Read", { file_path: LONG_PATH })]);
    await ib(page).hover();
    await page.waitForTimeout(300);
    const t = await boxOf(tip(page).locator(".cs-tip-body"));
    await page.mouse.move(t.x + 20, t.y + t.height / 2, { steps: 8 });
    await expect(tip(page)).toHaveCSS("opacity", "1");
    await ib(page).click();
    await expect(pane(page).locator(".cs-dock")).toHaveAttribute("data-open", "");
    await expect(tip(page)).toHaveCSS("opacity", "0");
  });

  test("a narrow window keeps the tip inside it", async ({ page }) => {
    await page.setViewportSize({ width: 380, height: 700 });
    await open(page, [user, use("Read", { file_path: LONG_PATH })]);
    await ib(page).hover();
    await page.waitForTimeout(450);
    await expectTipSound(page, "tool");
  });
});

// The icon is 24px: pictures of its seats and hover are taken at 4x so a ring, a tint and a glyph can be seen and
// the centring read from the same pixels the probes above read.
test.describe("status icon hover / zoomed pictures", () => {
  test.use({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 4 });

  const crop = async (page: Page, label: string): Promise<void> => {
    const b = await boxOf(ib(page));
    await page.screenshot({ clip: { x: b.x - 10, y: b.y - 14, width: 150, height: 52 }, path: path.join(shotDir(), `${label}.png`) });
  };

  test("rest, hover, working hover and the lifted seat with text", async ({ page }) => {
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: invoke([user], false) });
    await openChat(page, "main");
    await pane(page).locator(".session-composer").first().waitFor();
    await waitForPaneSettled(page);
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    await crop(page, `zoom-${TAG}-idle-rest`);
    await ib(page).hover();
    await page.waitForTimeout(450);
    await crop(page, `zoom-${TAG}-idle-hover`);
    await expectCircled(page);
    await page.mouse.move(2, 2);
    await pane(page).locator(".session-composer .composer-textarea").first().fill("A draft that lifts the icon onto the edge");
    await page.waitForTimeout(500);
    await crop(page, `zoom-${TAG}-lifted-rest`);
    await ib(page).hover();
    await page.waitForTimeout(450);
    await crop(page, `zoom-${TAG}-lifted-hover`);
    await expectCircled(page, "lifted");
  });
});

test.describe("status icon hover and tip / phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("no hover on a finger: no circle at rest, no tip drawn, the glyph is still the call's icon; a tap opens the sheet", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: invoke([user, use("Read", { file_path: LONG_PATH })], true) });
    await openChat(page, "main");
    await pane(page).locator(".session-composer").waitFor();
    await page.waitForTimeout(400);
    expect(await ib(page).evaluate((el) => getComputedStyle(el, "::after").opacity)).toBe("0");
    expect(await tip(page).evaluate((el) => getComputedStyle(el).display)).toBe("none");
    await expect(pane(page).locator(".cs-lead .cs-face-work")).toHaveCSS("opacity", "1");
    await capture(page, `icon-${TAG}-phone`);
    await ib(page).tap();
    await expect(pane(page).locator(".cs-dock")).toHaveAttribute("data-open", "");
    await page.waitForTimeout(450);
    expect(await tip(page).evaluate((el) => getComputedStyle(el).display)).toBe("none");
    await capture(page, `icon-${TAG}-phone-open`);
  });
});
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it and passing except "thinking only", whose clock counts from NOW (read when the file loads), so a slow run reads 2:xx.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
