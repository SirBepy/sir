// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// asserts: src/shared/chat/dashboard/dashboard-model.ts, src/shared/chat/dashboard/features-model.ts, src/views/sessions/chat-dashboard/features-html.ts
import { test, expect, type Locator } from "@playwright/test";
import { capture } from "./harness";
import { openPlan, planFixture } from "./visual-review-scenes";

// The Plan card's line state on Joe's game project (2026-12-18): a finished-but-open sub no longer holds "Tower site" under
// Running, and "Game polish round" (one working sub among 18 queued ones) is one Running line that says so on hover. The look
// is unchanged: same lines, same section words as docs/design/plan-card-one-list.html. (A stopped sub that went idle well after its
// finish stays Running; that case is pinned in tests/plan-card-line-state.test.mjs, where a row's idle time is set directly.)

const sectionOf = (card: Locator, word: string): Locator => card.locator(".pf-list > .pf-sec", { hasText: word });
/** The titles of the lines under one section line, up to the next one. */
const titlesUnder = (card: Locator, word: string): Promise<string[]> =>
  sectionOf(card, word).evaluate((sec) => {
    const out: string[] = [];
    for (let n = sec.nextElementSibling; n && !n.classList.contains("pf-sec"); n = n.nextElementSibling) {
      const t = n.querySelector(".pf-title")?.textContent;
      if (t) out.push(t);
    }
    return out;
  });

test.describe("Plan card line state / desktop", () => {
  test("a finished-but-open sub's line is under Today, a group with a working chat is one Running line", async ({ page }) => {
    const card = await openPlan(page, "desktop", planFixture("game-lines"));
    await expect(card.locator(".pf-list > .pf-sec .pf-sec-w")).toHaveText(["Running", "Queued", "Today"]);
    expect(await titlesUnder(card, "Running")).toEqual(["Game polish round"]);
    expect(await titlesUnder(card, "Queued")).toEqual(["Character look round", "Tower model upload"]);
    expect(await titlesUnder(card, "Today")).toEqual(["Tower site"]);
    // One line for the group, never split across two sections.
    await expect(card.locator(".pf-feat", { has: page.locator('.pf-title[title^="Game polish round"]') })).toHaveCount(1);
    await capture(card, "plan-line-state-desktop");
  });

  test("the group line says what its chats do on hover, and its +N names the queued ones", async ({ page }) => {
    const card = await openPlan(page, "desktop", planFixture("game-lines"));
    // A queued line's "after <job>" words also name the job, so a line is found by its own title.
    const line = (name: string): Locator => card.locator(".pf-feat").filter({ has: page.locator(".pf-title", { hasText: new RegExp(`^${name}$`) }) });
    await expect(line("Game polish round").locator(".pf-title")).toHaveAttribute("title", "Game polish round: 1 working, 18 queued");
    await expect(line("Game polish round").locator(".pf-fold")).toHaveAttribute("data-tip", /queued/);
    // A line of one chat keeps its plain title.
    await expect(line("Tower model upload").locator(".pf-title")).toHaveAttribute("title", "Tower model upload");
  });
});

test.describe("Plan card line state / phone, real touch", () => {
  test.use({ hasTouch: true });

  test("the same lines on a phone, and a tap on the +N lists the queued chats of the Running line", async ({ page }) => {
    const card = await openPlan(page, "phone", planFixture("game-lines"));
    await expect(card.locator(".pf-list > .pf-sec .pf-sec-w")).toHaveText(["Running", "Queued", "Today"]);
    expect(await titlesUnder(card, "Running")).toEqual(["Game polish round"]);
    expect(await titlesUnder(card, "Today")).toEqual(["Tower site"]);
    await card.locator(".pf-feat", { hasText: "Game polish round" }).locator(".pf-fold").tap();
    const rows = page.locator(".pf-pop .pf-pop-row");
    await expect(rows.first()).toBeVisible();
    await expect(page.locator('.pf-pop .pf-pop-row .pf-pop-p[data-st="queued"]')).not.toHaveCount(0);
    await capture(page, "plan-line-state-phone-tap");
  });
});
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
// Reviewed 2026-12-30 (the project page's right column gains a Todos chart card, todos zone + ProjectStatsSource): what this spec asserts is unchanged, run after the change; failures that remain here reproduce on HEAD without it.
// Reviewed 2026-12-30 (a project page's Previews card, `previews` zone in dashboard-model.ts and dashboard-zones.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain here (feed-blockers, chat-dashboard, jarvis-screen, jarvis-feed-faces phone) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the project page's Chat-made cards zone, chat-dashboard/custom-cards-card.ts, and dash-cards.ts/paging.ts taking a narrower ctx): what this spec asserts is unchanged, run after the change; the zone draws only on a project's page, which this spec does not open. Failures that remain here (status-single held-count, feed-blockers, jarvis-screen, feed-faces) are on cards this change does not touch.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.

// Reviewed 2027-01-01 (a sub draws its own dashboard and the chat sheet icon, pc-2054; dashboard-model, links-model +/- counts, chat-sheet-gate, phone-pages): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
