// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-reminder.ts, src/views/sessions/chat-dashboard/feed-reminder.css, src/views/sessions/chat-dashboard/reminder-source.ts, src/shared/chat/dashboard/reminder-model.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts, src/shared/http-transport.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, installFeedMarks, invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";
// Reviewed 2026-12-17 (http-transport.ts forwards the draft Send's ticket key): nothing this spec asserts changed, and it passes.

// Round 13 of the living topic cards (PLAN-topic-cards.md): a chat sets a reminder with the `remind_me` tool, the daemon's
// own clock turns it into a Feed card when it is due (no Claude turn), Done clears it with undo, and Snooze moves it, with
// undo. The page reads the daemon's `reminders_list`; here the daemon is a small stateful fake in the page that keeps the
// one undo step the real one keeps (daemon/reminders/book.rs).

const SESSION = sessionInstance();
const TEXT = "Send Bruno the estimate";
const NOW = Date.now();
const FIRED = { id: "rem-1", text: TEXT, topic: "the Stripe invoice", due_ms: NOW - 60_000, fired_ms: NOW - 30_000, state: "fired" };

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  get_settings: { theme: "void", chatView: "dashboard" },
  list_instances: [SESSION],
  get_active_sessions: [SESSION],
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  ask_list_threads: [],
  list_previews: [],
  reminders_list: { ok: true, reminders: [FIRED] },
  reminder_done: { ok: true },
  reminder_snooze: { ok: true },
  reminder_undo: { ok: true },
};

/** The daemon's reminders as a stateful fake: Done and Snooze change a reminder, undo puts back what was there, and the list
 *  holds the showing and the cleared ones (never a snoozed one). */
async function installReminders(page: Page): Promise<void> {
  await page.evaluate((first) => {
    const core = (window as unknown as { __TAURI__: { core: { invoke: (c: string, a?: Record<string, unknown>) => Promise<unknown> } } }).__TAURI__.core;
    const orig = core.invoke;
    const calls = (window as unknown as { __ccInvokeCalls: unknown[] }).__ccInvokeCalls;
    type R = typeof first;
    const items: R[] = [{ ...first }];
    let step: { id: string; before: R } | null = null;
    core.invoke = (cmd, args) => {
      if (!cmd.startsWith("reminder")) return orig(cmd, args);
      calls.push({ cmd, args });
      const id = args?.id as string | undefined;
      const r = items.find((x) => x.id === id);
      if (cmd === "reminders_list") return Promise.resolve({ ok: true, reminders: items.filter((x) => x.state === "fired" || x.state === "done") });
      if (!r) return Promise.resolve({ ok: false, error: "no such reminder" });
      if (cmd === "reminder_undo") {
        if (!step || step.id !== id) return Promise.resolve({ ok: false, error: "nothing to undo" });
        Object.assign(r, step.before);
        step = null;
        return Promise.resolve({ ok: true });
      }
      step = { id: r.id, before: { ...r } };
      r.state = cmd === "reminder_done" ? "done" : "pending";
      return Promise.resolve({ ok: true });
    };
  }, FIRED);
}

async function openChat(page: Page): Promise<void> {
  await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
  await installFeedMarks(page);
  await installReminders(page);
  await selectChat(page, SESSION.session_id);
}

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const card = (page: Page) => feed(page).locator(".fd-row[data-topic-kind='reminder']");
const calls = async (page: Page, cmd: string) => (await invokeCalls(page)).filter((c) => c.cmd === cmd).map((c) => c.args as Record<string, unknown>);
/** A window that gets its focus back reads again, which is how a snooze that took the card out is checked against the daemon. */
const reread = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event("focus")));

test.describe("Feed reminder card on a desktop", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await openChat(page);
  });

  test("a reminder the daemon wrote is a quiet card with Done and Snooze, and it fits", async ({ page }) => {
    const c = card(page);
    await expect(c).toHaveCount(1);
    await expect(c.locator(".fd-verdict")).toHaveText(TEXT);
    await expect(c.locator(".fd-kind")).toHaveAttribute("data-tip-name", "Reminder");
    await expect(c).toContainText("About the Stripe invoice.");
    await expect(c.locator("[data-act]").filter({ hasText: /Done|Snooze/ })).toHaveText(["Done", "Snooze"]);
    const box = (await c.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(1280);
    expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await capture(c, "feed-r13-reminder-1280");
  });

  test("Done clears the card at once and says Done, and Ctrl+Z brings it back as it was", async ({ page }) => {
    const c = card(page);
    await c.locator("[data-act='fd-rem-done']").click();
    await expect(c).toHaveCount(0);
    await expect(page.locator(".toast .toast-msg").filter({ hasText: "Done. Click to undo." })).toHaveCount(1);
    expect(await calls(page, "reminder_done")).toEqual([{ id: "rem-1", sessionId: SESSION.session_id }]);
    await page.keyboard.press("Control+z");
    await expect(c).toHaveCount(1);
    await expect(c.locator("[data-act='fd-rem-done']")).toBeVisible();
    await expect.poll(async () => (await calls(page, "reminder_undo")).length).toBe(1);
    // The daemon agrees: a re-read still shows the card, not a stale cleared one.
    await reread(page);
    await page.waitForTimeout(300);
    await expect(c).toHaveCount(1);
  });

  test("Snooze takes the card out until it is due again, and the toast puts it back", async ({ page }) => {
    const c = card(page);
    await c.locator("[data-act='fd-rem-snooze']").click();
    await expect(c).toHaveCount(0);
    await expect(page.locator(".toast .toast-msg").filter({ hasText: "Snoozed for an hour. Click to undo." })).toHaveCount(1);
    expect(await calls(page, "reminder_snooze")).toEqual([{ id: "rem-1", sessionId: SESSION.session_id }]);
    // The daemon holds it pending, so a re-read does not draw it again.
    await reread(page);
    await page.waitForTimeout(300);
    await expect(c).toHaveCount(0);
    // The only card went, so the Feed zone is gone with it and Ctrl+Z has no Feed to reach: the toast is the undo.
    await page.locator(".toast .toast-msg", { hasText: "Snoozed" }).click();
    await expect(c).toHaveCount(1);
    await expect.poll(async () => (await calls(page, "reminder_undo")).length).toBe(1);
    await reread(page);
    await page.waitForTimeout(300);
    await expect(c).toHaveCount(1);
  });
});

test.describe("Feed reminder card on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("the card fits 390px with finger-sized buttons, and a tap on Done clears it", async ({ page }) => {
    const rpcs: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/rpc")) rpcs.push((r.postDataJSON() as { method: string }).method);
    });
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], get_project_icon: null, get_project_tech: null,
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      },
    });
    // The harness's own route answers one fixed list; this one, registered after it and so asked first, keeps the daemon's state, so
    // a Done is still Done when the page reads again.
    let state = "fired";
    const marks = { dismissed: {} as Record<string, number>, gone: {} as Record<string, unknown> };
    const snapshot = () => ({ read: {}, threads: {}, questions: [], dismissed: marks.dismissed, restored: {}, seen: {}, pinned: {}, muted: {}, ticked: {}, gone: marks.gone, recaps: [] });
    await page.route("**/api/rpc", async (route) => {
      const { method, params } = route.request().postDataJSON() as { method: string; params?: { keys?: string[]; state?: string; reason?: string } };
      if (method === "reminders_list") await route.fulfill({ json: { ok: true, reminders: [{ ...FIRED, state }] } });
      else if (method === "reminder_done") { state = "done"; await route.fulfill({ json: { ok: true } }); }
      else if (method === "answers_state") await route.fulfill({ json: snapshot() });
      else if (method === "feed_mark") {
        for (const k of params?.keys ?? []) {
          if (params?.state === "dismissed") marks.dismissed[k] = Date.now();
          if (params?.state === "gone") marks.gone[k] = { reason: params.reason, at: Date.now(), batch: null };
        }
        await route.fulfill({ json: snapshot() });
      } else await route.fallback();
    });
    await selectChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    const c = card(page);
    await expect(c).toHaveCount(1);
    await expect(c.locator("[data-act='fd-rem-done'], [data-act='fd-rem-snooze']")).toHaveCount(2);
    const geo = await c.evaluate((el) => {
      const b = el.getBoundingClientRect();
      return { right: b.right, scroll: el.scrollWidth - el.clientWidth, buttons: [...el.querySelectorAll("[data-act^='fd-rem']")].map((x) => x.getBoundingClientRect().height) };
    });
    expect(geo.right).toBeLessThanOrEqual(390);
    expect(geo.scroll).toBeLessThanOrEqual(1);
    for (const h of geo.buttons) expect(h).toBeGreaterThanOrEqual(33);
    await capture(page.locator("#session-pane"), "feed-r13-reminder-phone");
    await c.locator("[data-act='fd-rem-done']").tap();
    await expect(c).toHaveCount(0);
    await expect.poll(() => rpcs.filter((m) => m === "reminder_done").length).toBe(1);
  });
});
// Reviewed for the brain cards (tiny choices): the contract here still holds, run 2026-12-15.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (Feed swipe: one action per side, the card over a static row; the tray lost its More button): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15 (Feed swipe review fixes: a press mid-slide, dead menu press-toggle removed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-15: Feed gate without a timer, History pages of ten; this spec ran green or is red on HEAD.

// Reviewed 2026-12-15 (draft card Ask again: a bar button and a menu item): the contract this spec asserts still holds; run green, except the swipe and rodge-hold specs, which are red on pristine HEAD too.
// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-16 (History: smaller type per line, the filter moved to the Feed header's right end): the contract this spec asserts still holds, run green.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-17 (draft card Send, pc-2008 round 3): the contract this spec asserts still holds.

// Reviewed 2026-12-17 (the tiny yes/no card lost its inline reply field, Reply plus the bottom box answers it; chat-dashboard.ts and feed-card.ts gained an answer callback): the contract this spec asserts still holds, run after it.

// Reviewed 2026-12-17 (Plan card look round: one list, no tabs or header, queued lines keep their time column; the Plan card scene states in visual-review-scenes.ts): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Contract re-checked 2026-12-26 after F1: background reads queue 4 at a time and the heads read drafts per shown project.
// Reviewed 2026-12-26 (chat-dashboard.ts passes busy as unknown when the pane has no status line, which keeps the Feed's old end-of-turn reading; with a line, a turn with no report_turn_status ends at the next Joe message or wake or when idle): this spec's contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-29 (the phone Jarvis dashboard is kept while a project page has the pane, phone-pages.ts park/adopt): what this spec asserts is unchanged, run after the change.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (pc-2071: the chat heads' order RPC, the unused sidebar row-exit helpers and the hover card's row-fed state are gone; the open chat's header status class and a chat's card read one shared chat-status-class): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (chat-dashboard.ts split into drafts-source, dashboard-nav, feed-reply-composer and dashboard-chat-info, pc-1986): what this spec asserts is unchanged, run after the change and passing (a timing flake in a rerun passed).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (another project's permission and secret cards on the Jarvis Feed answer in place: AskPick kind permission or secret, a masked secret field, feed-yesno.css strip rules): what this spec asserts is unchanged, run after the change; failures that remain here (feed-blockers:288, feed-faces phone :208) reproduce on pristine HEAD.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.
// Reviewed with the phone settings writes (setting-write.ts): this spec's contract still holds.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
