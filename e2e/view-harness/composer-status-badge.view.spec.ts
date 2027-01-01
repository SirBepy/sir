// asserts: src/views/sessions/chat-dashboard/status-icon.css, src/views/sessions/chat-dashboard/status-icon.ts, src/views/sessions/chat-dashboard/phone-pages.css, src/views/sessions/chat-dashboard/chat-sheet.ts, src/shared/chat/composer.css
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// The message box is as wide as its own padding says on every screen. The chat sheet's status icon has
// two seats: inside the box, centred, while the box is empty (the placeholder is padded for it), and on
// the box's top-left edge once anything is typed or attached, so text never loses width to it. A box
// with no icon (Messages view, a question card's answer field) has no empty strip at its left either.
// Pictures carry SHOT_TAG so a before and an after of the same state sit side by side.

const TAG = process.env.SHOT_TAG ?? "now";
const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc", busy: false, awaiting: null });
const BUSY = { ...MAIN, busy: true };

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];
const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });
const SEND = "mcp__cc_conductor__send_message";
const HISTORY = [
  user("can the phone show the dashboard?"),
  ...tool(SEND, { kind: "answer", verdict: "Yes", tone: "good", text: "As three swipe pages." }),
  user("do it, and tell me what you need"),
  ...tool("mcp__cc_conductor__write_plan", { steps: [{ text: "Build the pages", status: "active" }, { text: "Check on a phone", status: "pending" }] }),
  ...tool(SEND, { kind: "blocker", verdict: "Needs a pairing code", tone: "bad", text: "The test phone is not paired yet." }),
];
const QUESTION = {
  id: "q1", event: "question-requested", durable: false,
  payload: { id: "q1", session_id: "main", questions: [{ question: "Which phone should the pass run on?", options: [{ label: "Redmi" }, { label: "Z Flip4" }] }] },
};
const LONG = "I'll be honest, I didn't actually read too deep into it, so it might be best that you have multiple subagents verify something like this and maybe use higher reasoning models to do something like this, think about this and plan this out and implement it.";

const invoke = (sess: typeof MAIN, chatView: "dashboard" | "messages", extra: Record<string, unknown> = {}) => ({
  ...SESSIONS_BASE_INVOKE,
  get_settings: { theme: "void", chatView },
  list_instances: [sess], get_active_sessions: [sess],
  list_subchats_on: ["main"],
  get_project_icon: null, get_project_tech: null,
  load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
  get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
  ...extra,
});

const pane = (page: Page) => page.locator("#session-pane");
const field = (page: Page) => pane(page).locator(".composer-shell .session-composer > .composer-field .composer-input-wrap");
const badge = (page: Page) => pane(page).locator(".composer-shell .cs-ib");
const type = (page: Page, text: string) => pane(page).locator(".session-composer .composer-textarea").first().fill(text);

/** How far the text starts from the field's left edge, and how far the badge sits from the field's top and left edges. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const f = document.querySelector("#session-pane .session-composer > .composer-field .composer-input-wrap")!.getBoundingClientRect();
    const ta = document.querySelector("#session-pane .session-composer > .composer-field .composer-textarea") as HTMLElement;
    const textLeft = ta.getBoundingClientRect().left + parseFloat(getComputedStyle(ta).paddingLeft) - f.left;
    const b = document.querySelector("#session-pane .composer-shell .cs-ib")?.getBoundingClientRect();
    const ring = b ? getComputedStyle(document.querySelector("#session-pane .composer-shell .cs-ib")!, "::after") : null;
    return {
      circle: ring ? { opacity: Number(ring.opacity), scale: Number(ring.scale) } : null,
      textLeft,
      fieldH: f.height,
      badge: b ? { left: b.left - f.left, centreY: b.top + b.height / 2 - f.top, size: b.width, height: b.height } : null,
    };
  });
}

/** Empty box: inside it, centred, bare (no circle), the placeholder padded for it. */
function expectRestSeat(m: Awaited<ReturnType<typeof measure>>): void {
  expect(m.circle!.opacity).toBe(0);
  expect(m.badge!.size).toBe(24);
  expect(Math.abs(m.badge!.centreY - m.fieldH / 2)).toBeLessThanOrEqual(0.5);
  expect(m.badge!.left).toBe(6);
  expect(m.textLeft).toBe(36);
}

/** A draft: on the top edge, 10px in from the corner, circled and a little smaller, the text at the field's own padding. */
function expectEdgeSeat(m: Awaited<ReturnType<typeof measure>>): void {
  expect(m.circle!.opacity).toBe(1);
  expect(m.circle!.scale).toBeCloseTo(0.85, 2);
  expect(m.badge!.size).toBe(24);
  expect(Math.abs(m.badge!.centreY)).toBeLessThanOrEqual(0.5);
  expect(m.badge!.left).toBe(10);
  expect(m.textLeft).toBe(12);
}

test.describe("composer status badge / desktop", () => {
  test.use({ viewport: { width: 1000, height: 700 } });

  async function open(page: Page, sess = MAIN, chatView: "dashboard" | "messages" = "dashboard", extra: Record<string, unknown> = {}) {
    await mountView(page, { view: "sessions", chatView, invoke: invoke(sess, chatView, extra) });
    await openChat(page, sess.session_id);
    await pane(page).locator(".session-composer").first().waitFor();
    await waitForPaneSettled(page);
    if (chatView === "dashboard") await expect(pane(page).locator(".cdash")).toBeVisible();
    await page.waitForTimeout(150);
  }

  test("empty: the badge is inside the box, centred; typing lifts it to the edge and the text keeps the field's padding", async ({ page }) => {
    await open(page);
    await page.waitForTimeout(400);
    await capture(pane(page), `badge-${TAG}-desktop-idle`);
    expectRestSeat(await measure(page));
    await type(page, LONG);
    await page.waitForTimeout(500);
    await capture(pane(page), `badge-${TAG}-desktop-idle-text`);
    expectEdgeSeat(await measure(page));
    // The box is as wide as the row less Send: nothing is reserved at its left.
    const row = (await pane(page).locator(".composer-shell .composer-row").boundingBox())!;
    const f = (await field(page).boundingBox())!;
    expect(f.x).toBe(row.x);
    // Emptied again, it settles back inside.
    await type(page, "");
    await page.waitForTimeout(500);
    expectRestSeat(await measure(page));
  });

  test("the badge follows the box's top edge as it grows", async ({ page }) => {
    await open(page);
    await type(page, `${LONG}\n${LONG}\n${LONG}`);
    await page.waitForTimeout(500);
    expectEdgeSeat(await measure(page));
    await capture(pane(page), `badge-${TAG}-desktop-grown`);
  });

  test("working and open: the rim takes the accent, then the chevron shows inside the empty box", async ({ page }) => {
    await open(page, BUSY);
    await page.waitForTimeout(400);
    await capture(pane(page), `badge-${TAG}-desktop-busy`);
    await badge(page).click();
    await expect(pane(page).locator(".cs-dock")).toHaveAttribute("data-open", "");
    await page.waitForTimeout(450);
    await capture(pane(page), `badge-${TAG}-desktop-open`);
    // The pointer is still on the badge after the click, and a hover draws the circle (status-icon.css): measure the seat at rest.
    await page.mouse.move(2, 2);
    await page.waitForTimeout(400);
    expectRestSeat(await measure(page));
    // With a draft the badge is on the seam and the now line steps right of it.
    await type(page, "hello");
    await page.waitForTimeout(500);
    await capture(pane(page), `badge-${TAG}-desktop-open-text`);
    expectEdgeSeat(await measure(page));
    const gap = await page.evaluate(() => {
      const icon = document.querySelector("#session-pane .cs-now .thinking-icon") as HTMLElement | null;
      const b = document.querySelector("#session-pane .composer-shell .cs-ib")!.getBoundingClientRect();
      return icon ? icon.getBoundingClientRect().left - b.right : null;
    });
    if (gap !== null) expect(gap).toBeGreaterThanOrEqual(5);
    await type(page, "");
    await page.waitForTimeout(500);
    // Not covered by the sheet: the button is what a press at its centre reaches.
    expect(await badge(page).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".cs-ib") === el;
    })).toBe(true);
  });

  test("Messages view draws no icon and the text has the same padding", async ({ page }) => {
    await open(page, MAIN, "messages");
    await type(page, LONG);
    await capture(pane(page), `badge-${TAG}-desktop-messages`);
    expect((await measure(page)).textLeft).toBe(12);
    await expect(pane(page).locator(".cs-lead")).toHaveCount(0);
  });

  test("a question card's answer box has no strip at its left and the badge is not drawn over the card", async ({ page }) => {
    await open(page);
    await page.evaluate(async () => {
      const qm = await import("/views/sessions/permission-modal/index.ts");
      qm.handleQuestionRequested({ id: "q-1", session_id: "main", questions: [{ question: "Which approach?", header: "Approach", domain: "arch", options: [{ label: "Big bang" }, { label: "Incremental" }] }] as never });
    });
    await page.locator(".prompt-card").waitFor();
    await page.waitForTimeout(500);
    await capture(pane(page), `badge-${TAG}-desktop-question`);
    const left = await page.evaluate(() => {
      const ta = document.querySelector(".prompt-card .composer-textarea") as HTMLElement | null;
      const wrap = ta?.closest(".composer-input-wrap");
      if (!ta || !wrap) return null;
      return ta.getBoundingClientRect().left + parseFloat(getComputedStyle(ta).paddingLeft) - wrap.getBoundingClientRect().left;
    });
    if (left !== null) expect(left).toBe(12);
    const shown = await badge(page).evaluate((el) => getComputedStyle(el.closest(".cs-lead")!).visibility);
    expect(shown).toBe("hidden");
  });

  test("narrow desktop width keeps the same seat", async ({ page }) => {
    await page.setViewportSize({ width: 560, height: 700 });
    await open(page);
    await page.waitForTimeout(300);
    expectRestSeat(await measure(page));
    await type(page, LONG);
    await page.waitForTimeout(500);
    await capture(pane(page), `badge-${TAG}-desktop-narrow`);
    expectEdgeSeat(await measure(page));
  });
});

test.describe("composer status badge / phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  async function open(page: Page, sess = MAIN, extra: Record<string, unknown> = {}) {
    await mountViewPhone(page, { view: "sessions", invoke: invoke(sess, "dashboard", extra) });
    await openChat(page, "main");
    await pane(page).locator(".session-composer").waitFor();
    await page.waitForTimeout(300);
  }

  test("empty: inside the box and centred; typing lifts it to the edge; the press area is 44px", async ({ page }) => {
    await open(page);
    await capture(page, `badge-${TAG}-phone-idle`);
    expectRestSeat(await measure(page));
    const hit = await badge(page).evaluate((el) => {
      const r = el.getBoundingClientRect();
      const probe = (x: number, y: number) => document.elementFromPoint(x, y)?.closest(".cs-ib") === el;
      // 44px target around a 24px badge: 9px outside still lands on it.
      return [probe(r.left - 9, r.top + r.height / 2), probe(r.right + 9, r.top + r.height / 2), probe(r.left + r.width / 2, r.top - 9), probe(r.left + r.width / 2, r.bottom + 9)];
    });
    expect(hit).toEqual([true, true, true, true]);
    await type(page, LONG);
    await page.waitForTimeout(500);
    await capture(page, `badge-${TAG}-phone-text`);
    expectEdgeSeat(await measure(page));
  });

  test("working, then the open sheet", async ({ page }) => {
    await open(page, BUSY);
    await capture(page, `badge-${TAG}-phone-busy`);
    await badge(page).tap();
    await expect(pane(page).locator(".cs-dock")).toHaveAttribute("data-open", "");
    await page.waitForTimeout(500);
    await capture(page, `badge-${TAG}-phone-open`);
    expectRestSeat(await measure(page));
    expect(await badge(page).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".cs-ib") === el;
    })).toBe(true);
  });

  test("a question card covers the box and the badge", async ({ page }) => {
    await open(page, MAIN, { list_pending_prompts: [QUESTION] });
    await expect(page.locator("#prompt-card-host .prompt-card")).toBeVisible();
    await page.waitForTimeout(400);
    await capture(page, `badge-${TAG}-phone-question`);
    expect(await badge(page).evaluate((el) => getComputedStyle(el.closest(".cs-lead")!).visibility)).toBe("hidden");
  });
});
// Reviewed 2026-12-15 (visual-review fixes: press class, edge fade on a swiped card, phone pane clip): the contract this spec asserts still holds.
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-16 (status icon hover lights the circle, the tip is two fixed rows, snapshot gained fields): the contract this spec asserts still holds; run green.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it; a red here is also red or flaky on pristine HEAD.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
