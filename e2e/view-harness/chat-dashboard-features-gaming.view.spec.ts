// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/chat/dashboard/features-model.ts, src/views/sessions/chat-dashboard/features-html.ts, src/views/sessions/chat-dashboard/features-card.ts, src/views/sessions/chat-dashboard/plan-card.ts, src/views/sessions/main-chat.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// pc-1946: a line whose only unfinished chats were parked by gaming mode read like a queued one (a grey
// icon, an age). It now shows the pause mark where the age was, with its own hover text, and a truly
// queued line beside it sits under the Queued line with the wait arrow where the age would be.

const CWD = "C:/Projects/cv-site";
const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) => sessionInstance({ session_id: id, name, pid, cwd: CWD, project_id: "p-cv", ...over });
const sub = (id: string, name: string, pid: number, over: Over = {}) =>
  chat(id, name, pid, { subchat_of: "main", busy: false, awaiting: null, started_at: ago(12 * MIN), ...over });

const MAIN = chat("main", "CV redesign", 101);
const WORKING = sub("sub-work", "sc-56709 invite modal", 102, { busy: true, progress: { plan: null, state_since: ago(MIN) } });
// Parked by gaming mode: not frozen by Joe, the daemon holds it back until he stops gaming.
const GAMING = sub("sub-game", "sc-56710 export report", 103, { progress: { plan: null, state_since: ago(MIN), parked: true } as never });
const QUEUED = sub("sub-queued", "Contact form", 104, { started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "Invite modal" } as never });
const BYYOU = sub("sub-you", "Newsletter form", 105, { frozen: true, started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "Invite modal" } as never });

const SESSIONS = [MAIN, WORKING, GAMING, QUEUED];
const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_subchats_on: ["main"],
  list_session_characters: {}, get_project_icon: null, get_project_tech: null,
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  load_dashboard_digest: { events: [] },
  context_status: { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 },
  list_subchat_cards: [], list_session_images: { images: [] }, list_chat_questions: { questions: [] },
  list_done_history: { subs: [], total: 0 }, list_previews: [],
};

async function checkRows(plan: ReturnType<Page["locator"]>): Promise<void> {
  const feat = (key: string) => plan.locator(`.pf-feat[data-feat="${key}"]`);
  // The gaming line sits among the running ones, with the pause mark and its own words instead of an age.
  const mark = feat("ticket:sc-56710").locator(".pf-when");
  await expect(mark).toHaveAttribute("aria-label", "Paused while you game");
  await expect(mark.locator("i.ph-pause")).toHaveCount(1);
  await expect(mark.locator(".pf-ago")).toHaveCount(0);
  // The working line keeps its age; the queued line keeps its time column too, with the wait arrow where the age
  // would be, and it is the only line that says what it waits for.
  await expect(feat("ticket:sc-56709").locator(".pf-ago")).toHaveText("1m");
  await expect(plan.locator(".pf-feat:has(.pf-say)")).toHaveCount(1);
  await expect(feat("task:contact form").locator(".pf-when .pf-wait i.ph-arrow-bend-left-up")).toHaveCount(1);
  await expect(feat("task:contact form").locator(".pf-ago")).toHaveCount(0);
  await expect(feat("ticket:sc-56710").locator(".pf-say")).toHaveCount(0);
}

test.describe("Plan card / a line parked by gaming mode", () => {
  test("desktop: reads as paused beside a truly queued line", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: INVOKE });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash-plan");
    await plan.locator(".pf-list").waitFor();
    await checkRows(plan);
    await capture(plan, "plan-gaming-paused-desktop");
  });

  test("a line Joe paused keeps its own word, and one chat held by gaming and by Joe says Paused", async ({ page }) => {
    const both = sub("sub-both", "sc-56710 export docs", 106, { frozen: true, progress: { plan: null, state_since: ago(MIN), parked: true } as never });
    const sessions = [...SESSIONS, BYYOU, both];
    await page.setViewportSize({ width: 1280, height: 900 });
    await mountView(page, { view: "sessions", chatView: "dashboard", invoke: { ...INVOKE, list_instances: sessions, get_active_sessions: sessions } });
    await openChat(page, "main");
    const plan = page.locator("#session-pane .cdash-plan");
    await plan.locator(".pf-list").waitFor();
    await expect(plan.locator('.pf-feat[data-feat="task:newsletter form"] .pf-when')).toHaveAttribute("aria-label", "Paused");
    // sc-56710 holds a gaming-parked chat and one Joe froze: Joe's pause wins the wording.
    await expect(plan.locator('.pf-feat[data-feat="ticket:sc-56710"] .pf-when')).toHaveAttribute("aria-label", "Paused");
  });

  test.describe("phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

    test("reads as paused beside a truly queued line", async ({ page }) => {
      await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
      await openChat(page, "main");
      await page.locator("#session-pane .session-composer").waitFor();
      await page.locator('#session-pane .cdp-tab[data-page="1"]').tap();
      const plan = page.locator("#session-pane .cdash-right .cdash-plan");
      await plan.locator(".pf-list").waitFor();
      await expect(plan).toBeInViewport();
      await checkRows(plan);
      await capture(plan, "plan-gaming-paused-phone");
    });
  });
});

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).

// Reviewed 2026-12-27 (Jarvis home R8: a pending Plan card draws five shimmer lines at the list's height instead of nothing): what this spec asserts is unchanged, run after it and passing.
