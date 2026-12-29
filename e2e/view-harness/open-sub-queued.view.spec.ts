// asserts: src/views/sessions/chat-dashboard/chat-card-html.ts, src/views/sessions/chat-dashboard/chat-card.ts, src/views/sessions/chat-dashboard/features-card.ts, src/views/sessions/chat-dashboard/features-waits.ts, src/views/sessions/chat-dashboard/open-sub-windows.ts, src/views/sessions/chat-dashboard/sub-kinds.ts, src/views/sessions/chat-dashboard/subs-source.ts, src/views/sessions/chat-dashboard/features-card.css
import { test, expect, type Locator, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat } from "./harness";

// A queued sub opened from the Plan card (docs/design/open-sub-under-row.html, "A queued sub"): Steps shows the plan its
// main chat wrote at spawn (`progress.planned_steps`), Chat shows the first message it will be sent, and the foot says
// "Starts after X" as a button that shows X. The pictures are docs/design/open-sub-under-row/E-queue-*.png and
// F-queue-*.png. Run alone.

const CWD = "C:/Projects/cv-site";
const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) => sessionInstance({ session_id: id, name, pid, cwd: CWD, project_id: "p-cv", ...over });
const sub = (id: string, name: string, pid: number, over: Over = {}) =>
  chat(id, name, pid, { subchat_of: "main", busy: false, awaiting: null, started_at: ago(12 * MIN), ...over });

const PLAN = ["Reproduce the cut-off at 480 to 900 px", "Find what covers Send", "End the question page where the rail starts", "Spec with hit-test probes on Send"];
const FIRST = "Job: Fix the narrow submit cutoff\n\nGoal: Send is never cut off at 480 px\n\nDone means: A spec probes Send";

const MAIN = chat("main", "CV redesign", 101);
const RUN = sub("sub-run", "sc-56701 mac plan grouping", 102, { busy: true, progress: { plan: null, state_since: ago(2 * MIN) } });
const queued = (id: string, name: string, pid: number, steps: string[] | undefined) =>
  sub(id, name, pid, { started_at: null as never, progress: { plan: null, state_since: null, waiting_for: "mac plan grouping", waits_on: ["sub-run"], ...(steps ? { planned_steps: steps } : {}) } as never });
const QUEUE = queued("sub-queue", "sc-56702 narrow submit cutoff", 103, PLAN);
const BARE = queued("sub-bare", "sc-56704 older queued job", 105, undefined);

const SESSIONS = [MAIN, RUN, QUEUE, BARE];
const invokeFor = (settings: Record<string, unknown> = {}) => ({
  ...SESSIONS_BASE_INVOKE,
  ...(Object.keys(settings).length ? { get_settings: settings } : {}),
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_subchats_on: ["main"],
  list_session_characters: {}, get_project_icon: null, get_project_tech: null,
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  load_dashboard_digest: { events: [] },
  context_status: { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 },
  list_subchat_cards: [], list_session_images: { images: [] }, list_chat_questions: { questions: [] },
  list_done_history: { subs: [], total: 0 }, list_previews: [],
  get_sub_brief: { brief: { task: "Fix the narrow submit cutoff", goal: "Send is never cut off", done_when: "A spec probes Send", kind: "fix", first_message: FIRST } },
  set_sub_pinned: null, freeze_session: null,
});

const plan = (page: Page) => page.locator("#session-pane .cdash-plan");
const row = (page: Page, key: string) => plan(page).locator(`.pf-feat[data-feat$="${key}"] > .pf-row`);
const wins = (page: Page) => page.locator(".fw:not(.is-out)");
const RUNK = "ticket:sc-56701";
const QUEUEK = "ticket:sc-56702";
const BAREK = "ticket:sc-56704";

async function openDesktop(page: Page, openSubAs: "window" | "line"): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mountView(page, { view: "sessions", chatView: "dashboard", openSubAs, invoke: invokeFor() });
  await openChat(page, "main");
  await page.locator("#session-pane .cdash").waitFor();
  await plan(page).locator(".pf-list").waitFor();
}

const steps = (box: Locator): Promise<string[]> => box.locator(".cdash-step-l").allTextContents();

test.describe("A queued sub, desktop window (E)", () => {
  test("Steps shows the planned lines, Chat the first message, the foot Starts after as a button that opens the other chat in its own window", async ({ page }) => {
    await openDesktop(page, "window");
    await row(page, QUEUEK).click();
    await expect(wins(page)).toHaveCount(1);
    const win = wins(page).first();
    await expect.poll(() => steps(win)).toEqual(PLAN);
    const after = win.locator(".pf-foot .pf-after");
    await expect(after).toHaveText(/Starts after\s*sc-56701 mac plan grouping/);
    // The line the queued chat starts after lights up in the list while its window is open.
    await expect(plan(page).locator(`.pf-feat[data-feat$="${RUNK}"].is-lit`)).toHaveCount(1);
    await capture(page.locator("#session-pane"), "open-sub-queued-steps-desktop");

    await win.locator('[data-fw-tab="chat"]').click();
    await expect(win.locator(".pf-first")).toContainText("Goal: Send is never cut off at 480 px");
    await expect(win.locator(".pf-first")).toContainText("Done means: A spec probes Send");
    await capture(page.locator("#session-pane"), "open-sub-queued-chat-desktop");

    await after.click();
    // The queued window stays where it is; the other chat opens in a window of its own.
    await expect(wins(page)).toHaveCount(2);
    // The queued window's own foot names the other chat, so the new window is the one without a Starts after button.
    await expect(wins(page).locator(".pf-after")).toHaveCount(1);
    await expect(wins(page).filter({ hasNot: page.locator(".pf-after") }).filter({ hasText: "sc-56701 mac plan grouping" })).toHaveCount(1);
    await capture(page.locator("#session-pane"), "open-sub-queued-after-desktop");
  });

  test("a queued sub whose main chat wrote no plan says No plan written", async ({ page }) => {
    await openDesktop(page, "window");
    await row(page, BAREK).click();
    await expect(wins(page)).toHaveCount(1);
    await expect(wins(page).first().locator(".pf-empty")).toHaveText(/No plan written\./);
    await expect(wins(page).first().locator(".cdash-step")).toHaveCount(0);
    // The button still works for a sub with no plan.
    await expect(wins(page).first().locator(".pf-foot .pf-after")).toHaveText(/Starts after/);
  });
});

test.describe("A queued sub, under its line (F)", () => {
  test("the box shows the plan and Starts after moves the box to the other chat's line", async ({ page }) => {
    await openDesktop(page, "line");
    await row(page, QUEUEK).click();
    const box = plan(page).locator(`.pf-feat[data-feat$="${QUEUEK}"] > .pf-card.is-open`);
    await expect(box).toHaveCount(1);
    await expect.poll(() => steps(box)).toEqual(PLAN);
    await capture(plan(page), "open-sub-queued-F-desktop");
    await box.locator(".pf-foot .pf-after").click();
    await expect(plan(page).locator(`.pf-feat[data-feat$="${RUNK}"] > .pf-card.is-open`)).toHaveCount(1);
    await expect(plan(page).locator(".pf-card.is-open")).toHaveCount(1);
  });
});

test.describe("A queued sub, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  test("the sheet shows the plan and the first message, and Starts after switches the sheet to the other chat", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: invokeFor() });
    await openChat(page, "main");
    await page.locator("#session-pane .session-composer").waitFor();
    await page.locator('#session-pane .cdp-tab[data-page="1"]').tap();
    await plan(page).locator(".pf-list").waitFor();
    await page.waitForTimeout(600);
    await row(page, QUEUEK).tap();
    const sheet = page.locator(".msheet:not(.is-shutting) .msheet-panel.fw-sheet");
    await expect(sheet).toHaveCount(1);
    await expect.poll(() => steps(sheet)).toEqual(PLAN);
    await page.waitForTimeout(500);
    await capture(page, "open-sub-queued-steps-phone");
    await sheet.locator('[data-fw-tab="chat"]').tap();
    await expect(sheet.locator(".pf-first")).toContainText("Goal: Send is never cut off at 480 px");
    await capture(page, "open-sub-queued-chat-phone");
    await sheet.locator(".pf-foot .pf-after").tap();
    // One sheet: it now shows the chat it started after, with no queued foot.
    await expect(sheet.locator(".fw-sbar")).toContainText("sc-56701 mac plan grouping");
    await expect(sheet.locator(".pf-after")).toHaveCount(0);
    await expect(page.locator(".msheet:not(.is-shutting)")).toHaveCount(1);
  });
});
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
