// Reviewed 2026-12-26 (Jarvis home R2: main.ts's phone boot lands on Jarvis when nothing is queued): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-25 (Settings redesign S2: src/main.ts gains the settings-models route): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-23 (a Spoken asks page and its Stop key and toast listener were added to main.ts and the Settings list): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-21 (pc-2014: a swipe that throws lets go of both boxes, a slide ending inside another keeps its direction, the dashboard cache drops an account-less read, the release card names the newest version): what this spec asserts is unchanged, run after it and passing.
// asserts: src/router.ts, src/shared/view-slots.css, src/shared/phone-swipe.ts, src/views/voice/voice.ts, src/main.ts
import { test, expect, type CDPSession, type Page } from "@playwright/test";
import { capture, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// pc-2007 round 7: a sideways swipe anywhere (the bottom bar included) moves between the phone's
// bar screens, Chats, Record and Dashboard. The screen follows the finger, commits at 30% of the
// width or on a fling and springs back otherwise; it gives way to every gesture that owns a
// sideways drag, ignores starts at the screen's edges and is off inside an open chat. All with real
// CDP touch events: a set scrollLeft or a tap skips what a finger goes through.

const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [PLAIN], get_active_sessions: [PLAIN],
  list_subchats_on: [], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
  list_accounts: [], get_usage_map: {}, get_auth_state_map: {},
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

const W = 390;
const Y = 400;

/** The Android app's recorder bridge, so the bar has its Record place and the swipe a middle screen. */
async function withRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { ConductorVoice: unknown }).ConductorVoice = {
      state: () => JSON.stringify({ bridgeVersion: 2, supported: true, status: "idle", recordingId: null, elapsedMs: 0, error: null, micPermission: true }),
      start: () => '{"ok":true,"result":"started"}',
      stop: () => '{"ok":true}',
      list: () => "[]",
      openRecorder: () => '{"ok":true}',
    };
  });
}

async function boot(page: Page, view: "sessions" | "dashboard" = "sessions", recorder = true): Promise<CDPSession> {
  if (recorder) await withRecorder(page);
  await mountViewPhone(page, { view, invoke: INVOKE });
  await expect(page.locator("#phone-nav")).toBeVisible();
  if (view === "sessions") await expect(page.locator('#sessions-list li[data-session-id="plain"]')).toBeVisible();
  return page.context().newCDPSession(page);
}

interface Pace { step: number; every: number }
/** A slow drag: about 0.15 px per ms, never a fling. */
const SLOW: Pace = { step: 6, every: 40 };
/** A fast one: well past the fling speed. The strides are big because CDP delivers a touch event about
 *  every 60 to 70 ms here, where a finger on glass sends one every 8 to 16. */
const FAST: Pace = { step: 45, every: 0 };

async function touchDown(cdp: CDPSession, x: number, y = Y): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
}
/** Moves from `from` by `by` px in `pace.step` strides, leaving the finger down. */
async function dragTo(cdp: CDPSession, page: Page, from: number, by: number, pace: Pace, y = Y): Promise<void> {
  const n = Math.ceil(Math.abs(by) / pace.step);
  for (let i = 1; i <= n; i++) {
    const dx = Math.sign(by) * Math.min(Math.abs(by), i * pace.step);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: from + dx, y }] });
    await page.waitForTimeout(pace.every);
  }
}
async function touchUp(cdp: CDPSession, page: Page, rest = 0): Promise<void> {
  // A finger that stops before it lifts is no fling, however fast it was before.
  if (rest) await page.waitForTimeout(rest);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
async function swipe(cdp: CDPSession, page: Page, from: number, by: number, pace: Pace, y = Y): Promise<void> {
  await touchDown(cdp, from, y);
  await dragTo(cdp, page, from, by, pace, y);
  await touchUp(cdp, page, pace === SLOW ? 160 : 0);
}

const shown = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll<HTMLElement>("#app > .view-slot:not([data-hidden])")].map((s) => s.dataset.slot));
const hash = (page: Page) => page.evaluate(() => location.hash);
const left = (page: Page, slot: string) => page.evaluate((s) => {
  const el = document.querySelector<HTMLElement>(`#app > .view-slot[data-slot="${s}"]`);
  return el ? Math.round(el.getBoundingClientRect().left) : null;
}, slot);
const paging = (page: Page) => page.evaluate(() => document.querySelectorAll("#app .view-slot.is-paging").length);
/** Waits for a swipe to be over: nothing half drawn, one screen on show. */
const atRest = async (page: Page, slot: string): Promise<void> => {
  // Past the 220 ms slide and a first mount, so a late commit would show before the assertions run.
  await page.waitForTimeout(450);
  await expect.poll(() => paging(page)).toBe(0);
  expect(await shown(page)).toEqual([slot]);
  expect(await hash(page)).toBe(`#${slot}`);
};
/** A box laid over the middle of the page that matches what owns a sideways drag there. */
const cover = (page: Page, html: string) => page.evaluate((h) => {
  const host = document.createElement("div");
  host.id = "swipe-cover";
  host.style.cssText = "position:fixed;left:0;right:0;top:300px;height:200px;z-index:50;background:#2a2a35;overflow:hidden";
  host.innerHTML = h;
  document.body.appendChild(host);
}, html);

test.describe("view-harness / swiping between the phone's bar screens", () => {
  test("the screen follows the finger, the next one comes in beside it, and a short slow drag springs back", async ({ page }) => {
    const cdp = await boot(page);
    await touchDown(cdp, 300);
    await dragTo(cdp, page, 300, -100, SLOW);
    // Held mid-drag: Chats is 100 px left of rest and Record waits one width to its right.
    await expect.poll(() => left(page, "sessions")).toBe(-100);
    expect(await left(page, "voice")).toBe(W - 100);
    expect(await paging(page)).toBe(2);
    await capture(page, "phone-swipe-mid-drag-chats-to-record");
    // 100 of 390 is under 30%: letting go springs both back.
    await touchUp(cdp, page, 160);
    await atRest(page, "sessions");
    // Record went back to waiting out of sight, as it was.
    await expect(page.locator('#app > .view-slot[data-slot="voice"]')).toHaveAttribute("data-hidden", "");
    await expect(page.locator("#phone-nav [data-bar='chats']")).toHaveAttribute("aria-current", "page");
  });

  test("past 30% of the width commits: Chats to Record to Dashboard, then back both ways", async ({ page }) => {
    const cdp = await boot(page);
    await swipe(cdp, page, 330, -130, SLOW); // 130 of 390 = 33%
    await atRest(page, "voice");
    await expect(page.locator("#phone-nav [data-bar='voice']")).toHaveAttribute("aria-current", "page");
    await swipe(cdp, page, 330, -130, SLOW);
    await atRest(page, "dashboard");
    await expect(page.locator("#phone-nav [data-bar='dash']")).toHaveAttribute("aria-current", "page");
    await swipe(cdp, page, 60, 130, SLOW);
    await atRest(page, "voice");
    await swipe(cdp, page, 60, 130, SLOW);
    await atRest(page, "sessions");
    await expect(page.locator('#sessions-list li[data-session-id="plain"]')).toBeVisible();
  });

  test("a fling commits a short drag, and a drag that stops before it lifts does not", async ({ page }) => {
    const cdp = await boot(page);
    await swipe(cdp, page, 300, -90, FAST);
    await atRest(page, "voice");
    // The same distance, but the finger rests before it lifts: nothing to carry it on.
    await touchDown(cdp, 300);
    await dragTo(cdp, page, 300, -90, FAST);
    await touchUp(cdp, page, 250);
    await atRest(page, "voice");
    await swipe(cdp, page, 60, 90, FAST);
    await atRest(page, "sessions");
  });

  test("a drag that comes back the way it went springs back even past the halfway mark", async ({ page }) => {
    const cdp = await boot(page);
    await touchDown(cdp, 330);
    await dragTo(cdp, page, 330, -200, SLOW);
    await dragTo(cdp, page, 130, 160, SLOW);
    await touchUp(cdp, page, 160);
    await atRest(page, "sessions");
  });

  test("a second finger landing mid-drag lets the swipe go: nothing stays half drawn", async ({ page }) => {
    const cdp = await boot(page);
    await touchDown(cdp, 330);
    await dragTo(cdp, page, 330, -250, SLOW);
    await expect.poll(() => paging(page)).toBe(2);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 330 - 250, y: Y }, { x: 200, y: 600 }] });
    await atRest(page, "sessions");
    await expect(page.locator('#app > .view-slot[data-slot="voice"]')).toHaveAttribute("data-hidden", "");
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  });

  test("a visit that lands mid-drag takes the page: the neighbour the finger was bringing goes back out of sight", async ({ page }) => {
    const cdp = await boot(page);
    await touchDown(cdp, 330);
    await dragTo(cdp, page, 330, -150, SLOW);
    await expect.poll(() => paging(page)).toBe(2);
    await page.evaluate(() => (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo("dashboard"));
    await touchUp(cdp, page, 160);
    await atRest(page, "dashboard");
    await expect(page.locator('#app > .view-slot[data-slot="voice"]')).toHaveAttribute("data-hidden", "");
    await expect(page.locator('#app > .view-slot[data-slot="sessions"]')).toHaveAttribute("data-hidden", "");
  });

  test("a swipe that starts on the bottom bar moves the screen too", async ({ page }) => {
    const cdp = await boot(page);
    const box = (await page.locator("#phone-nav").boundingBox())!;
    const y = Math.round(box.y + box.height / 2);
    await swipe(cdp, page, 320, -140, SLOW, y);
    await atRest(page, "voice");
    // The bar itself never moved with it.
    const after = (await page.locator("#phone-nav").boundingBox())!;
    expect(Math.round(after.x)).toBe(Math.round(box.x));
  });

  test("the ends of the bar have nothing to bring in: a drag past them moves nothing", async ({ page }) => {
    const cdp = await boot(page);
    await touchDown(cdp, 100);
    await dragTo(cdp, page, 100, 150, SLOW);
    expect(await paging(page)).toBe(0);
    expect(await left(page, "sessions")).toBe(0);
    await touchUp(cdp, page, 160);
    await atRest(page, "sessions");
  });

  test("a mostly vertical drag is a scroll and never starts a swipe", async ({ page }) => {
    const cdp = await boot(page);
    await touchDown(cdp, 200);
    for (let i = 1; i <= 10; i++) {
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 200 - i * 3, y: Y - i * 14 }] });
      await page.waitForTimeout(16);
    }
    expect(await paging(page)).toBe(0);
    await touchUp(cdp, page);
    await atRest(page, "sessions");
  });

  test("without the recorder bridge the bar has no Record place and Chats swipes straight to Dashboard", async ({ page }) => {
    const cdp = await boot(page, "sessions", false);
    await swipe(cdp, page, 330, -130, SLOW);
    await atRest(page, "dashboard");
    await swipe(cdp, page, 60, 130, SLOW);
    await atRest(page, "sessions");
  });

  test("with reduced motion it still follows the finger and lands at once", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const cdp = await boot(page);
    await touchDown(cdp, 330);
    await dragTo(cdp, page, 330, -90, SLOW);
    await expect.poll(() => left(page, "sessions")).toBe(-90);
    await dragTo(cdp, page, 240, -50, SLOW);
    await touchUp(cdp, page, 160);
    await atRest(page, "voice");
  });

  test("a screen reached by a swipe plays no second slide on top of it", async ({ page }) => {
    const cdp = await boot(page);
    await page.evaluate(() => {
      const w = window as unknown as { __vt: number };
      w.__vt = 0;
      const orig = document.startViewTransition?.bind(document);
      if (orig) document.startViewTransition = ((cb: () => void) => { w.__vt++; return orig(cb); }) as typeof document.startViewTransition;
    });
    await swipe(cdp, page, 330, -130, SLOW);
    await atRest(page, "voice");
    expect(await page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBe(0);
    // A tap on the bar still slides, as before.
    await page.locator('#phone-nav [data-bar="dash"]').tap();
    await expect.poll(() => shown(page)).toEqual(["dashboard"]);
    expect(await page.evaluate(() => (window as unknown as { __vt: number }).__vt)).toBe(1);
  });
});

test.describe("view-harness / the screen swipe gives way", () => {
  test("to a Feed card's own swipe", async ({ page }) => {
    const cdp = await boot(page, "dashboard");
    await cover(page, `<div class="fd-item"><div class="fd-row" data-fd-key="k" style="height:200px"></div></div>`);
    await swipe(cdp, page, 330, -150, SLOW);
    expect(await paging(page)).toBe(0);
    await atRest(page, "dashboard");
    // Off the card the same drag moves the screen.
    await page.evaluate(() => document.getElementById("swipe-cover")?.remove());
    await swipe(cdp, page, 60, 150, SLOW, 200);
    await atRest(page, "voice");
  });

  test("to a chat card's picture track and the dashboard's pages", async ({ page }) => {
    const cdp = await boot(page, "dashboard");
    await cover(page, `<div class="pf-track pf-track-media" style="height:200px"></div>`);
    await swipe(cdp, page, 330, -150, SLOW);
    await atRest(page, "dashboard");
    await page.evaluate(() => { document.getElementById("swipe-cover")!.innerHTML = `<div class="cdp-scroller" style="height:200px"></div>`; });
    await swipe(cdp, page, 330, -150, SLOW);
    await atRest(page, "dashboard");
  });

  test("to a text field, a slider and anything that scrolls sideways", async ({ page }) => {
    const cdp = await boot(page, "dashboard");
    await cover(page, `<input type="text" style="width:100%;height:200px">`);
    await swipe(cdp, page, 330, -150, SLOW);
    await atRest(page, "dashboard");
    await page.evaluate(() => { document.getElementById("swipe-cover")!.innerHTML = `<input type="range" style="width:100%;height:200px">`; });
    await swipe(cdp, page, 330, -150, SLOW);
    await atRest(page, "dashboard");
    await page.evaluate(() => {
      document.getElementById("swipe-cover")!.innerHTML = `<div id="wide" style="height:200px;overflow-x:auto"><div style="width:1200px;height:100px"></div></div>`;
    });
    await swipe(cdp, page, 330, -150, SLOW);
    await atRest(page, "dashboard");
  });

  test("to a chat head that is lifted and being dragged", async ({ page }) => {
    const cdp = await boot(page);
    await page.evaluate(() => {
      const li = document.querySelector('#sessions-list li[data-session-id="plain"]')!;
      li.classList.add("is-dragging");
    });
    await swipe(cdp, page, 330, -150, SLOW);
    await atRest(page, "sessions");
  });

  test("to a sheet or dialog standing over the page", async ({ page }) => {
    const cdp = await boot(page);
    // The shape confirm.ts and the sheets draw: a modal dialog inside an overlay.
    await page.evaluate(() => {
      const o = document.createElement("div");
      o.className = "app-confirm-overlay";
      o.style.cssText = "position:fixed;inset:0;z-index:60;background:rgba(0,0,0,.4)";
      o.innerHTML = `<div class="app-confirm" role="dialog" aria-modal="true" style="margin:200px 20px;height:200px;background:#222"></div>`;
      document.body.appendChild(o);
    });
    await swipe(cdp, page, 330, -150, SLOW);
    await atRest(page, "sessions");
    await page.evaluate(() => document.querySelector(".app-confirm-overlay")?.remove());
    await swipe(cdp, page, 330, -150, SLOW);
    await atRest(page, "voice");
  });

  test("to Android's back gesture: a start within 24 px of either side is not a swipe", async ({ page }) => {
    const cdp = await boot(page);
    await swipe(cdp, page, 10, 150, SLOW);
    await atRest(page, "sessions");
    await swipe(cdp, page, W - 10, -150, SLOW);
    await atRest(page, "sessions");
    // The first pixel inside the edge zone is a swipe.
    await swipe(cdp, page, W - 26, -150, SLOW);
    await atRest(page, "voice");
  });

  test("and is off inside an open chat", async ({ page }) => {
    const cdp = await boot(page);
    await page.locator('#sessions-list li[data-session-id="plain"]').tap();
    await expect(page.locator('.view-sessions[data-mobile-pane="chat"]')).toBeVisible();
    await swipe(cdp, page, 330, -150, SLOW);
    expect(await paging(page)).toBe(0);
    expect(await shown(page)).toEqual(["sessions"]);
    await expect(page.locator('.view-sessions[data-mobile-pane="chat"]')).toBeVisible();
  });
});
// Checked after the mode popup, the Mode shortcut and Settings > Modes landed: this spec's contract still holds.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-25 (Settings S1: the Chats window's Settings is a full-screen page with a sidebar and search, the router hands it a view lookup so "settings" opens a section, settingsHeader marks its back target, the role sheet is a side panel there): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it; a red here is also red or flaky on pristine HEAD.
