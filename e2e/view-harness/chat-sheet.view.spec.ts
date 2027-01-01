// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/views/sessions/chat-dashboard/chat-sheet.ts, src/views/sessions/chat-dashboard/chat-sheet.css, src/views/sessions/chat-dashboard/status-icon.ts, src/views/sessions/chat-dashboard/status-icon.css, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Round 2 of the desktop chat sheet: the icon opens a sheet
// that holds the chat's own live transcript, revealed upward by clipping, and the strip is gone.

const SESSION = sessionInstance();
const OTHER = sessionInstance({ session_id: "s2", pid: 102, name: "Other chat" });
const SEND = "mcp__cc_conductor__send_message";
const PLAN = "mcp__cc_conductor__write_plan";
const T0 = Date.UTC(2026, 10, 10, 13, 40);
const min = (m: number) => T0 + m * 60_000;
let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, ts = 0, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: ts, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: ts },
];
const user = (text: string, ts = 0) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: ts });
const steps = (labels: string[], done: number) => labels.map((text, i) => ({ text, status: i < done ? "done" : i === done ? "active" : "pending" }));
function job(at: number, ask: string): unknown[] {
  const labels = ["Read", "Change", "Test"];
  const out: unknown[] = [user(ask, min(at)), ...tool(SEND, { kind: "plan", text: `Plan for ${ask}.` }, min(at))];
  for (let d = 0; d <= labels.length; d++) out.push(...tool(PLAN, { steps: steps(labels, d) }, min(at + 1 + d)));
  out.push(...tool(SEND, { kind: "report", verdict: `Done ${ask}`, tone: "good", text: "All of it works." }, min(at + 6)));
  return out;
}
const HISTORY = [...Array.from({ length: 9 }, (_, i) => job(i * 20, `job number ${i + 1}`)).flat(), user("the last thing I said", min(300))];

async function open(page: Page, opts: { more?: boolean; sessions?: ReturnType<typeof sessionInstance>[] } = {}): Promise<void> {
  await page.setViewportSize({ width: 1000, height: 700 });
  const sessions = opts.sessions ?? [SESSION];
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: "dashboard" },
      list_instances: sessions,
      get_active_sessions: sessions,
      load_history_page: { events: HISTORY, oldest_seq: 40, newest_seq: 100, has_more: !!opts.more },
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
    },
  });
  await openChat(page, sessions[0]!.session_id);
  await page.locator("#session-pane .session-composer").first().waitFor();
  await waitForPaneSettled(page);
  await expect(page.locator("#session-pane .cs-panel")).toHaveCount(1);
}

const pane = (page: Page) => page.locator("#session-pane");
const panel = (page: Page) => page.locator("#session-pane .cs-panel");
const msgs = (page: Page) => page.locator("#session-pane .cs-panel > .session-messages");
const lead = (page: Page) => page.locator("#session-pane .cs-ib");
const row = (page: Page) => page.locator("#session-pane .composer-shell .composer-row");
const isOpen = (page: Page) => page.locator("#session-pane[data-sheet-open]");
const clip = (page: Page) => panel(page).evaluate((el) => getComputedStyle(el).clipPath);

test.describe("chat sheet / the reveal", () => {
  test("shut: the real transcript stays laid out inside a clipped, inert panel and the strip is gone", async ({ page }) => {
    await open(page);
    // The transcript node moved into the sheet: it is never display:none (the renderer measures it).
    await expect(page.locator("#session-pane > .session-messages")).toHaveCount(0);
    const m = (await msgs(page).boundingBox())!;
    expect(m.height).toBeGreaterThan(150);
    expect(await msgs(page).evaluate((el) => getComputedStyle(el).display)).not.toBe("none");
    // Pinned to its newest message while shut.
    expect(await msgs(page).evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(4);
    expect(await clip(page)).toMatch(/^inset\(100%/);
    await expect(panel(page)).toHaveAttribute("inert", "");
    await expect(panel(page)).toBeHidden();
    await expect(page.locator("#session-pane .session-messages")).toHaveCount(1);
    // The strip with Joe's last message is not drawn with the sheet on.
    await expect(page.locator("#session-pane .cdash-strip")).toBeHidden();
    await expect(page.locator("#session-pane .cdash-strip")).toHaveText("");
    // Open is 300ms on the app's ease, close is 200ms on the drawn ease-in curve.
    const shut = await panel(page).evaluate((el) => { const s = getComputedStyle(el); return [s.transitionProperty, s.transitionDuration, s.transitionTimingFunction]; });
    expect(shut[0]).toContain("clip-path");
    expect(shut[1]).toContain("0.2s");
    expect(shut[2]).toContain("cubic-bezier(0.4, 0, 1, 1)");
    await lead(page).click();
    const up = await panel(page).evaluate((el) => { const s = getComputedStyle(el); return [s.transitionDuration, s.transitionTimingFunction]; });
    expect(up[0]).toContain("0.3s");
    expect(up[1]).toContain("cubic-bezier(0.22, 1, 0.36, 1)");
  });

  test("the icon opens it: full frame, chevron, the box does not move, Joe's last message in view", async ({ page }) => {
    await open(page);
    const rest = (await row(page).boundingBox())!;
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    await expect.poll(() => clip(page)).toMatch(/^inset\(0px /);
    await expect(panel(page)).toBeVisible();
    await expect(panel(page)).not.toHaveAttribute("inert", "");
    await expect(lead(page)).toHaveAttribute("aria-expanded", "true");
    const face = (cls: string) => page.locator(`#session-pane .cs-face-${cls}`);
    await expect(face("open")).toHaveCSS("opacity", "1");
    await expect(face("idle")).toHaveCSS("opacity", "0");
    await page.waitForTimeout(450);
    // Nothing moved: the box is where it was, the sheet's bottom edge is the box's top edge.
    expect(await row(page).boundingBox()).toEqual(rest);
    const p = (await panel(page).boundingBox())!;
    expect(Math.abs(p.y + p.height - rest.y)).toBeLessThanOrEqual(1);
    // The sheet is as wide as the row and centred over the dashboard.
    expect(Math.abs(p.x - rest.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(p.width - rest.width)).toBeLessThanOrEqual(1);
    // Opens at the newest message: Joe's last one is on screen, inside the sheet.
    const last = page.locator("#session-pane .cs-panel .msg.user", { hasText: "the last thing I said" });
    await expect(last).toBeVisible();
    const lb = (await last.boundingBox())!;
    expect(lb.y).toBeGreaterThanOrEqual(p.y);
    expect(lb.y + lb.height).toBeLessThanOrEqual(p.y + p.height);
    await capture(pane(page), "chat-sheet-open");
  });

  test("icon, scrim and Escape close it; the shut sheet is inert and clipped again", async ({ page }) => {
    await open(page);
    const shutAgain = async () => {
      await expect(isOpen(page)).toHaveCount(0);
      await expect.poll(() => clip(page)).toMatch(/^inset\(100%/);
      await expect(panel(page)).toHaveAttribute("inert", "");
      await expect(page.locator("#session-pane .cs-face-open")).toHaveCSS("opacity", "0");
    };
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    await lead(page).click();
    await shutAgain();
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    await page.locator("#session-pane .cs-scrim").click({ position: { x: 6, y: 200 } });
    await shutAgain();
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await shutAgain();
  });

  test("opening and closing keeps the draft box's text, caret and focus", async ({ page }) => {
    await open(page);
    const ta = page.locator("#session-pane .composer-shell .composer-textarea");
    await ta.click();
    await page.keyboard.type("half a thought");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    const state = () => ta.evaluate((el) => ({ focus: document.activeElement === el, v: (el as HTMLTextAreaElement).value, at: (el as HTMLTextAreaElement).selectionStart }));
    expect(await state()).toEqual({ focus: true, v: "half a thought", at: 12 });
    await page.keyboard.press("Escape");
    await expect(isOpen(page)).toHaveCount(0);
    expect(await state()).toEqual({ focus: true, v: "half a thought", at: 12 });
  });

  test("a question card closes the sheet first and the icon cannot open it behind the card", async ({ page }) => {
    await open(page);
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    await page.evaluate(async () => {
      const qm = await import("/views/sessions/permission-modal/index.ts");
      qm.handleQuestionRequested({ id: "q-1", session_id: "s1", questions: [{ question: "Which one?", header: "Pick", options: [{ label: "A", description: "a" }, { label: "B", description: "b" }] }] as never });
    });
    await page.locator(".prompt-card").waitFor();
    await expect(isOpen(page)).toHaveCount(0);
    await expect(panel(page)).toHaveAttribute("inert", "");
    // Programmatic: the icon is under the card, but nothing may open the sheet while a card is up.
    await lead(page).evaluate((el) => (el as HTMLElement).click());
    await expect(isOpen(page)).toHaveCount(0);
  });

  test("Escape order: an Escape something nearer took leaves the sheet up; the plan list goes before the sheet", async ({ page }) => {
    await open(page);
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    // Something that closes on Escape itself (the picture viewer here) takes the press: the sheet stays.
    await page.evaluate(() => {
      const o = document.createElement("div");
      o.className = "lightbox-overlay";
      o.id = "fake-lightbox";
      document.body.appendChild(o);
    });
    await page.keyboard.press("Escape");
    await expect(isOpen(page)).toHaveCount(1);
    await page.evaluate(() => document.getElementById("fake-lightbox")!.remove());
    await page.keyboard.press("Escape");
    await expect(isOpen(page)).toHaveCount(0);

    // The Plan card's list of earlier plans closes before the sheet does.
    const card = page.locator("#session-pane .cdash-right .cdash-plan");
    await card.locator("[data-act='plan-list']").click();
    await expect(card).toHaveClass(/is-list/);
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(card).not.toHaveClass(/is-list/);
    await expect(isOpen(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(isOpen(page)).toHaveCount(0);
  });

  test("scrolling up in the sheet pages older history through the renderer's own pagination", async ({ page }) => {
    await open(page, { more: true });
    await lead(page).click();
    await expect(isOpen(page)).toHaveCount(1);
    await page.waitForTimeout(600);
    const loads = async () => (await invokeCalls(page)).filter((c) => c.cmd === "load_history_page").length;
    const before = await loads();
    await msgs(page).evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
    await expect.poll(loads).toBeGreaterThan(before);
  });

  test("five open/close/switch cycles leave one sheet, one transcript and no extra listener", async ({ page }) => {
    await page.addInitScript(() => {
      const counts: Record<string, number> = {};
      const seen = new WeakMap<object, Set<string>>();
      for (const target of [window, document] as EventTarget[]) {
        const add = target.addEventListener.bind(target);
        const rem = target.removeEventListener.bind(target);
        const name = target === window ? "window" : "document";
        target.addEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
          const key = `${name}:${type}`;
          const ids = seen.get(fn as object) ?? new Set<string>();
          if (!ids.has(key)) { ids.add(key); seen.set(fn as object, ids); counts[key] = (counts[key] ?? 0) + 1; }
          add(type, fn, opts as never);
        }) as typeof target.addEventListener;
        target.removeEventListener = ((type: string, fn: EventListenerOrEventListenerObject, opts?: unknown) => {
          const key = `${name}:${type}`;
          const ids = seen.get(fn as object);
          if (ids?.delete(key)) counts[key] = (counts[key] ?? 1) - 1;
          rem(type, fn, opts as never);
        }) as typeof target.removeEventListener;
      }
      (window as unknown as { __listenerCounts: Record<string, number> }).__listenerCounts = counts;
    });
    await open(page, { sessions: [SESSION, OTHER] });
    const keys = ["window:cc-active-question-changed", "document:keydown", "document:click"];
    const counts = () => page.evaluate((ks) => ks.map((k) => (window as unknown as { __listenerCounts: Record<string, number> }).__listenerCounts[k] ?? 0), keys);
    const base = await counts();
    for (let i = 0; i < 5; i++) {
      await lead(page).click();
      await expect(isOpen(page)).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(isOpen(page)).toHaveCount(0);
      await openChat(page, i % 2 === 0 ? "s2" : "s1");
      await page.locator("#session-pane .cs-panel").waitFor({ state: "attached" });
      await waitForPaneSettled(page);
    }
    await expect(page.locator(".cs-dock")).toHaveCount(1);
    await expect(page.locator(".cs-scrim")).toHaveCount(1);
    await expect(page.locator("#session-pane .session-messages")).toHaveCount(1);
    expect(await counts()).toEqual(base);
  });

  test("Messages view keeps the plain transcript: no sheet, no dashboard, no strip", async ({ page }) => {
    await page.setViewportSize({ width: 1000, height: 700 });
    await mountView(page, {
      view: "sessions",
      chatView: "messages",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        get_settings: { theme: "void", chatView: "messages" },
        list_instances: [SESSION],
        get_active_sessions: [SESSION],
        load_history_page: { events: HISTORY, oldest_seq: 40, newest_seq: 100, has_more: false },
        get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      },
    });
    await openChat(page, "s1");
    await page.locator("#session-pane .session-composer").first().waitFor();
    await expect(page.locator("#session-pane .cs-dock")).toHaveCount(0);
    await expect(page.locator("#session-pane > .session-messages")).toBeVisible();
    await expect(page.locator("#session-pane .cdash")).toHaveCount(0);
  });
});

// Reviewed 2026-12-11 (chat sheet round 3: the status line moves into the open sheet; assertions here unchanged)
// Reviewed 2026-12-11 (the sheet's transcript draws Started sub rows, sub-rows.ts): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11: round 5 sub split touched chat-dashboard.ts, chat-sheet.* and sub-rows.ts; this spec's contract is unchanged.
// Reviewed 2026-12-11: the sub pane gained a step line; assertions unchanged.

// Reviewed 2026-12-11 (the phone draws no latest-message strip, and its Settings row is gone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed 2026-12-14 (the phone's chat is a sheet from the status icon, two pages, chat-sheet-gate.ts now on for the phone's pages): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.

// Reviewed 2026-12-15 (the status icon is a 24px badge on the box top edge, no padding in the box; the now line indents 40px): the contract this spec asserts still holds, run after it and passing.
// Reviewed 2026-12-15 (the status icon sits inside an empty box and lifts to the top edge once typed): the contract this spec asserts still holds, run after it and passing.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.

// Reviewed 2026-12-16 (status icon hover lights the circle, the tip is two fixed rows, snapshot gained fields): the contract this spec asserts still holds; run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it; a red here is also red or flaky on pristine HEAD.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054; dashboard-model, links-model +/- counts, chat-sheet-gate, phone-pages): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
