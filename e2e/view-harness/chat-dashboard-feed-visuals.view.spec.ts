// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, run after the change and passing.
// asserts: src/views/sessions/chat-dashboard/feed-visual-slot.ts, src/views/sessions/chat-dashboard/feed-visual-slot.css, src/views/sessions/chat-dashboard/feed-card-anatomy.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card-folds.ts, src/shared/chat/message-visuals-render.ts, src/shared/chat/message-visuals.css, src/shared/chat/dashboard/dashboard-model.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, installFeedMarks, sessionInstance, openChat } from "./harness";

// A Feed card's visuals (PLAN-topic-cards.md round 14, frame q4-charts.png) in a real engine: a small chart
// in the slot on the right of the body, the whole charts opening under it on a tap, drawn by the dataviz
// rules (one accent plus grey, thin rounded bars, a split bar, a line with a soft fill), in both modes and
// on a phone.

const SEND = "mcp__cc_conductor__send_message";
const STATUS = "mcp__cc_conductor__report_turn_status";
const NOW = Date.now();

let n = 0;
const tool = (tool_name: string, input: Record<string, unknown>, at: number, id = `t${++n}`) => [
  { type: "tool_use", tool_name, input, id, timestamp: at, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: id, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: at },
];
const user = (text: string, at: number) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: at });

const DAYS = ["Nov 29", "Nov 30", "Dec 1", "Dec 2", "Dec 3", "Dec 4", "Dec 5", "Dec 6", "Dec 7", "Dec 8", "Dec 9", "Dec 10"];
const PER_DAY = [121, 108, 105, 223, 62, 138, 96, 18, 128, 82, 14, 165];
let run = 0;
const TOTAL = PER_DAY.map((v) => (run += v));

const HISTORY = [
  user("how busy was the decisions log?", NOW - 600_000),
  ...tool(SEND, { kind: "answer", verdict: "165 decisions logged today", text: "The busiest was Dec 2 with 223.", visuals: [{ type: "bar", title: "A count per day", data: PER_DAY.map((value, i) => ({ label: DAYS[i]!, value })) }] }, NOW - 590_000),
  ...tool(SEND, { kind: "report", verdict: "1,260 decisions in 12 days", tone: "good", text: "About 120 a day.", visuals: [{ type: "line", title: "A running total", labels: DAYS, series: [{ name: "Decisions", values: TOTAL }] }] }, NOW - 380_000),
  ...tool(SEND, { kind: "do_this", verdict: "286 cards from subs", text: "Three in four were finished reports.", visuals: [{ type: "donut", title: "Parts of a whole", data: [{ label: "Finished", value: 217 }, { label: "Answers", value: 43 }, { label: "All subs done", value: 21 }, { label: "Ratings and blockers", value: 5 }] }] }, NOW - 370_000),
  ...tool(SEND, { kind: "blocker", verdict: "Cost by model", tone: "bad", text: "Opus costs most.", visuals: [{ type: "table", columns: ["Model", "Cost"], rows: [["Opus", "$18.40"], ["Sonnet", "$9.75"]] }] }, NOW - 60_000),
  ...tool(STATUS, { status: "done" }, NOW - 59_000),
];

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const row = (page: Page, kind: string) => feed(page).locator(`.fd-row[data-kind="${kind}"]`);
const SESSION = sessionInstance();

async function open(page: Page, mode: "dark" | "light"): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 1100 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
    },
  });
  await page.evaluate((m) => { document.documentElement.dataset.mode = m; }, mode);
  await installFeedMarks(page, {});
  await openChat(page, SESSION.session_id);
  await expect(feed(page).locator(".fd-row")).toHaveCount(4);
}

/** WCAG contrast of two computed `rgb(a)` colours. */
async function contrast(page: Page, fg: string, bg: string): Promise<number> {
  return page.evaluate(([a, b]) => {
    const parse = (s: string) => (s.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
    const lum = (rgb: number[]) => {
      const [r, g, bl] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!;
    };
    const [l1, l2] = [lum(parse(a!)), lum(parse(b!))];
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }, [fg, bg]);
}

for (const mode of ["dark", "light"] as const) {
  test.describe(`Feed card visuals, desktop ${mode}`, () => {
    test("the slot holds a small chart per card and a tap opens the whole one under the body", async ({ page }) => {
      await open(page, mode);
      await expect(feed(page).locator(".fd-vis-t")).toHaveCount(4);
      await expect(feed(page).locator(".fd-list")).not.toContainText(/look at/i);
      const answer = row(page, "answer");
      const w = answer.locator(".fd-visf-w");
      expect(await w.evaluate((el) => el.getBoundingClientRect().height)).toBe(0);
      const style = await w.evaluate((el) => { const cs = getComputedStyle(el); return { prop: cs.transitionProperty, dur: cs.transitionDuration, vis: cs.visibility }; });
      expect(style.prop).toContain("grid-template-rows");
      expect(parseFloat(style.dur)).toBeGreaterThan(0);
      expect(style.vis).toBe("hidden");
      // The slot sits at the right of the body, inside the card.
      const geo = await answer.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const s = el.querySelector(".fd-vis-t")!.getBoundingClientRect();
        const t = el.querySelector(".fd-text")!.getBoundingClientRect();
        return { slotRight: s.right, cardRight: r.right, slotLeft: s.left, textRight: t.right };
      });
      expect(geo.slotRight).toBeLessThanOrEqual(geo.cardRight);
      expect(geo.slotLeft).toBeGreaterThanOrEqual(geo.textRight - 1);
      await capture(feed(page), `feed-visuals-${mode}-closed`);
      for (const kind of ["answer", "report", "do_this", "blocker"]) await row(page, kind).locator(".fd-vis-t").click();
      await expect(answer.locator(".fd-visf")).toHaveClass(/is-open/);
      await expect.poll(() => w.evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(100);
      await expect(feed(page).locator(".fd-row.is-open")).toHaveCount(0);
      await page.waitForTimeout(450);
      await capture(feed(page), `feed-visuals-${mode}-open`);
    });

    test("a run of short labels draws as columns: one accent plus grey, thin, with the largest and the latest written out", async ({ page }) => {
      await open(page, mode);
      await row(page, "answer").locator(".fd-vis-t").click();
      const cols = row(page, "answer").locator(".mv-cols .mv-col");
      await expect(cols).toHaveCount(12);
      const info = await cols.evaluateAll((els) => els.map((el) => ({ fill: getComputedStyle(el).backgroundColor, w: el.getBoundingClientRect().width })));
      // One grey for eleven columns and one accent for the largest.
      expect(new Set(info.map((i) => i.fill)).size).toBe(2);
      expect(info.filter((i) => i.fill === info[3]!.fill)).toHaveLength(1);
      for (const i of info) expect(i.w).toBeLessThanOrEqual(24.01);
      await expect(row(page, "answer").locator(".mv-cols .mv-colv")).toHaveText(["223", "165"]);
      await page.waitForTimeout(450);
      await capture(row(page, "answer"), `feed-visuals-${mode}-columns`);
    });

    test("a split bar is 28px tall with 2px gaps and 4px corners, a share inside the wide parts, and a legend", async ({ page }) => {
      await open(page, mode);
      await row(page, "do_this").locator(".fd-vis-t").click();
      const bar = row(page, "do_this").locator(".mv-splitbar");
      const geo = await bar.evaluate((el) => {
        const cs = getComputedStyle(el);
        const segs = [...el.children].map((s) => { const r = s.getBoundingClientRect(); return { l: r.left, r: r.right, h: r.height, rad: getComputedStyle(s).borderTopLeftRadius, text: s.textContent }; });
        return { gap: cs.columnGap, segs };
      });
      expect(geo.gap).toBe("2px");
      expect(geo.segs.map((s) => s.h)).toEqual([28, 28, 28, 28]);
      expect(geo.segs.every((s) => s.rad === "4px")).toBe(true);
      expect(Math.round(geo.segs[1]!.l - geo.segs[0]!.r)).toBe(2);
      // 76 percent and 15 percent print; the two thin parts stay silent (their numbers are in the legend and the tooltip).
      expect(geo.segs.map((s) => s.text)).toEqual(["76%", "15%", "", ""]);
      await expect(row(page, "do_this").locator(".mv-key")).toHaveCount(4);
      // The share inside a part is readable against the part's fill.
      const colours = await bar.locator(".mv-seg").first().evaluate((el) => { const cs = getComputedStyle(el); return { fg: cs.color, bg: cs.backgroundColor }; });
      const ratio = await contrast(page, colours.fg, colours.bg);
      console.log(`[contrast] ${mode} split label ${ratio.toFixed(2)}`);
      expect(ratio).toBeGreaterThanOrEqual(3);
      await capture(row(page, "do_this"), `feed-visuals-${mode}-split`);
    });

    test("a lone line has a soft fill, a solid hairline grid, a ringed end dot and the end value", async ({ page }) => {
      await open(page, mode);
      await row(page, "report").locator(".fd-vis-t").click();
      const fig = row(page, "report").locator(".mv-line");
      expect(await fig.locator(".mv-area").evaluate((el) => parseFloat(getComputedStyle(el).opacity))).toBeLessThanOrEqual(0.15);
      expect(await fig.locator(".mv-grid").first().evaluate((el) => getComputedStyle(el).strokeDasharray)).toBe("none");
      expect(await fig.locator("polyline").evaluate((el) => getComputedStyle(el).strokeWidth)).toBe("2px");
      expect(await fig.locator(".mv-dot").evaluate((el) => getComputedStyle(el).strokeWidth)).toBe("2px");
      await expect(fig.locator(".mv-end")).toHaveText("1,260");
    });
  });
}

test.describe("Feed card visuals, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("the slot and the opened charts fit 390px and a tap opens them", async ({ page }) => {
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], get_project_icon: null, get_project_tech: null,
        load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
      },
    });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(feed(page).locator(".fd-row")).toHaveCount(4);
    for (const kind of ["answer", "report", "do_this", "blocker"]) await row(page, kind).locator(".fd-vis-t").tap();
    await expect(row(page, "answer").locator(".fd-visf")).toHaveClass(/is-open/);
    await page.waitForTimeout(450);
    for (const kind of ["answer", "report", "do_this", "blocker"]) {
      const geo = await row(page, kind).evaluate((el) => {
        const b = el.getBoundingClientRect();
        const figs = [...el.querySelectorAll(".mv-fig")].map((f) => f.getBoundingClientRect());
        const s = el.querySelector(".fd-vis-t")!.getBoundingClientRect();
        return { left: b.left, right: b.right, figRight: Math.max(...figs.map((f) => f.right)), slotRight: s.right, scroll: el.scrollWidth - el.clientWidth };
      });
      expect(geo.right).toBeLessThanOrEqual(390);
      expect(geo.figRight).toBeLessThanOrEqual(geo.right + 1);
      expect(geo.slotRight).toBeLessThanOrEqual(geo.right);
      expect(geo.scroll).toBeLessThanOrEqual(1);
    }
    await capture(page.locator("#session-pane"), "feed-visuals-phone-open");
  });
});

// Reviewed 2026-12-14 (round 15 deleted the Recap: Try again, the recap kind and the recap RPCs are gone; legacy cards still draw): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Feed card now has Reply and Close buttons and day-header Clear (2026-12-15): this spec's contract still holds, run green.
// Reviewed 2026-12-16 (Feed contract round 5: a seen quiet card leaves for History at the day change, a shipped release card): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub that finished and did not go idle later with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed when a draft card gained its Draft and Note tabs (docs/design/feed-draft-one-card-tabs/): the contract asserted here still holds.
// Reviewed 2026-12-21 (a report that lists a move for Joe is an amber only-you card, plainOf keeps a section label's colon, a page thumbnail fixture): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the Feed's Context fold reads a /compact as one quiet line with its hand-over behind a click and drops command stdout lines; contextLineOf added beside normalizeUserMessageText): the contract this spec asserts still holds, run green (auq-reply-slide's phone-page test is red on HEAD too).
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (the Jarvis Feed's question cards carry their options as answer buttons, askPickHtml and TinySource.answerPick): what this spec asserts is unchanged, run after the change (jarvis-screen's desktop Feed-order case is red on pristine HEAD too).
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054): this spec opens no sub and no Changes card, so its contract is unchanged; not re-run.
