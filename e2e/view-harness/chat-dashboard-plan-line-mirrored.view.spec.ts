// Reviewed 2026-12-30 (a project page's Ship card, `ship` zone in dashboard-model.ts and dashboard-zones.ts, `ship` figures in project-scope-source.ts, shipPending in dash-sections.ts, a Settings switch in chat-defaults.ts): nothing this spec asserts changed; the zone draws only on a project's page; ran after the change, and failures that remain (chat-dashboard:176, jarvis-screen:20) reproduce on pristine HEAD.
// Reviewed 2026-12-30 (the Jarvis preview panel and Feed rows list and open every project's pages (preview-panel-selection.ts, shared-mockup-scope.ts, feed-html.ts)): contract unchanged, not re-run: the change only widens the Jarvis chat's preview list.
// asserts: src/shared/chat/dashboard/features-model.ts, src/shared/chat/dashboard/dashboard-model.ts, src/views/sessions/chat-dashboard/sub-kinds.ts, src/views/sessions/chat-dashboard/subs-source.ts, src/views/sessions/chat-dashboard/chat-dashboard.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, userMsg, openChat } from "./harness";

// A main chat mirrored from a paired PC: the host refuses every brief read (`get_sub_brief` answers
// `{brief: null}`), so the subs' only source for their line is the `plan_line` the host put on each row.
// The Plan card still draws the PC's one grouped line, with no hidden pending state.

const CWD = "C:/Projects/gemini";
const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
const MAC_PEER = { id: "pc", label: "Main_Desktop", online: true };
const LINE = { key: "feature:gemini slice 1", title: "Gemini Slice 1" };
type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) => sessionInstance({ session_id: id, name, pid, cwd: CWD, machine: MAC_PEER, ...over });
const sub = (id: string, name: string, pid: number, startedMin: number, over: Over = {}) =>
  chat(id, name, pid, { subchat_of: "main", busy: true, awaiting: null, started_at: ago(startedMin * MIN), plan_line: LINE, sub_kind: "build", ...over } as Over);

const SESSIONS = [
  chat("main", "Gemini work", 1),
  sub("s1", "Gemini s1c1 shim tools", 2, 30),
  sub("s2", "Gemini s1c2 permissions", 3, 20),
  sub("s3", "s1h hardening", 4, 10, { sub_kind: "review" }),
];

async function open(page: Page, planned: boolean): Promise<void> {
  const sessions = planned ? SESSIONS : SESSIONS.map((s) => ({ ...s, plan_line: undefined, sub_kind: undefined }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: sessions,
      get_active_sessions: sessions,
      list_subchats_on: ["main"],
      load_history_page: { events: [userMsg("go")], oldest_seq: 0, newest_seq: 1, has_more: false },
      load_dashboard_digest: { events: [] },
      list_subchat_cards: [],
      list_session_images: { images: [] },
      list_chat_questions: { questions: [] },
      list_done_history: { subs: [], total: 0 },
      get_sub_brief: { brief: null },
      list_previews: [],
    },
  });
  await openChat(page, "main");
  await page.locator("#session-pane .cdash").waitFor();
}

test.describe("chat dashboard / Plan card of a mirrored main chat", () => {
  test("draws one grouped line from the rows' plan_line although every brief read is refused", async ({ page }) => {
    await open(page, true);
    const lines = page.locator("#session-pane .cdash-plan .pf-feat");
    await expect(lines).toHaveCount(1);
    await expect(lines.first()).toHaveAttribute("data-feat", "feature:gemini slice 1");
    await expect(lines.first()).toContainText("Gemini Slice 1");
    await expect(lines.first().locator(".pf-ico, .pf-trail > *").first()).toBeVisible();
    await capture(page.locator("#session-pane .cdash-plan"), "plan-line-mirrored-grouped");
  });

  test("a row without plan_line (an older peer) still draws, one line per sub as the names give them", async ({ page }) => {
    await open(page, false);
    await expect.poll(() => page.locator("#session-pane .cdash-plan .pf-feat").count()).toBeGreaterThan(1);
  });
});

// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-21 (Feed kind icons: a card's mark carries a rich tip, a finish that only lists work left is a History note, Stop showing cards like this in the card menu): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-26 (Jarvis home R5b: project faces on the Jarvis chat's Feed cards, a four-card Feed skeleton, Jarvis's own message box text): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-28 (going into a project from Jarvis, its Open, menu, phone line or Feed face, shows its dashboard page instead of one of its chats): nothing this spec asserts changed.
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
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
