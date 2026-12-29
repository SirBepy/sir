// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-15 (pc-1946, a line parked by gaming mode shows the pause mark where its age was): what this spec asserts is unchanged, run after it and passing.
// asserts: src/views/sessions/chat-dashboard/features-card.ts, src/views/sessions/chat-dashboard/features-waits.ts, src/views/sessions/chat-dashboard/features-html.ts, src/views/sessions/chat-dashboard/features-card.css, src/shared/chat/dashboard/features-model.ts, src/views/sessions/main-chat.ts, src/views/sessions/chat-dashboard/subs-source.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, SESSIONS_BASE_INVOKE, sessionInstance, userMsg, openChat } from "./harness";

// The Plan card's Queued lines: they sit in the one list under a Queued line, and who waits for whom is shown only
// by pointing at the arrow in a line's time column (look numbers: chat-dashboard-plan-look.view.spec.ts).

const CWD = "C:/Projects/cv-site";
const MIN = 60_000;
const ago = (ms: number): string => new Date(Date.now() - ms).toISOString();
type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) => sessionInstance({ session_id: id, name, pid, cwd: CWD, ...over });
const sub = (id: string, name: string, pid: number, minutes: number, over: Over = {}) =>
  chat(id, name, pid, { subchat_of: "main", busy: false, awaiting: null, started_at: ago(minutes * MIN), ...over });
const progress = (extra: Record<string, unknown>) => ({ plan: null, state_since: null, ...extra }) as never;

const MAIN = chat("main", "Conductor", 101);
const LOST = sub("sub-lost", "Sub message lost", 102, 1, { busy: true, progress: progress({}) });
const HEADER = sub("sub-header", "Header rename", 103, 25, { frozen: true, progress: progress({}) });
const GATE = sub("sub-gate", "Release gate dec4", 104, 30, { progress: progress({ declared_wait: "Sub message lost", declared_wait_on: "sub-lost" }) });
const PHONE = sub("sub-phone", "Phone pages polish", 105, 0, { started_at: null as never, progress: progress({ waiting_for: "waiting for Release gate dec4", waits_on: ["sub-gate"] }) });
const MAC = sub("sub-mac", "Mac build check", 106, 12, { local_task_running: true, progress: progress({ declared_wait: "the CI run on master" }) });
const SESSIONS = [MAIN, LOST, HEADER, GATE, PHONE, MAC];

async function openMain(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mountView(page, {
    view: "sessions", chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: SESSIONS, get_active_sessions: SESSIONS, list_subchats_on: ["main"],
      load_history_page: { events: [userMsg("ship it")], oldest_seq: 0, newest_seq: 1, has_more: false },
      load_dashboard_digest: { events: [] }, list_subchat_cards: [], list_done_history: { subs: [], total: 0 },
      get_sub_brief: { brief: { task: "t", goal: "g", done_when: "d" } }, list_previews: [],
    },
  });
  await openChat(page, "main");
  await page.locator("#session-pane .cdash-plan .pf-list .pf-sec").first().waitFor();
}

const plan = (page: Page) => page.locator("#session-pane .cdash-plan");
const line = (page: Page, name: string) => plan(page).locator(".pf-feat").filter({ has: page.locator(".pf-title", { hasText: name }) });
const settled = (page: Page) => expect.poll(() => plan(page).evaluate((e) => e.getAnimations({ subtree: true }).filter((a) => a.playState === "running").length)).toBe(0);

test.describe("chat dashboard / the Plan card's Queued lines", () => {
  test("the running lines, then a Queued line and the waiting ones, all in the one list", async ({ page }) => {
    await openMain(page);
    await expect(plan(page).locator(".pf-list .pf-sec .pf-sec-w")).toHaveText(["Running", "Queued"]);
    await expect(plan(page).locator(".pf-list > .pf-feat .pf-title")).toHaveText(["Header rename", "Sub message lost", "Release gate dec4", "Mac build check", "Phone pages polish"]);
    // Every waiting line keeps the time column, with the arrow where a running line's age is.
    await expect(plan(page).locator(".pf-feat:has(.pf-wait)")).toHaveCount(3);
    await expect(plan(page).locator(".pf-feat:has(.pf-wait) .pf-ago")).toHaveCount(0);
    await settled(page);
    await capture(plan(page), "queued-list");
  });

  test("pointing at a waiting line says nothing; pointing at its arrow names what it waits for and lights that line, tinted by nothing", async ({ page }) => {
    await openMain(page);
    const gate = line(page, "Release gate dec4");
    await gate.locator(".pf-title").hover();
    await expect(plan(page).locator(".pf-feat.is-lit")).toHaveCount(0);
    await expect(gate.locator(".pf-row")).not.toHaveClass(/is-asked/);
    await gate.locator(".pf-wait").hover();
    await expect(gate.locator(".pf-say")).toHaveText("after Sub message lost");
    await expect(line(page, "Sub message lost")).toHaveClass(/is-lit/);
    await expect(plan(page).locator(".pf-feat.is-lit")).toHaveCount(1);
    await settled(page);
    const lit = line(page, "Sub message lost").locator(".pf-row");
    await expect(lit).toHaveCSS("box-shadow", "none");
    await expect(lit).toHaveCSS("border-left-width", "0px");
    await expect(lit).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(line(page, "Header rename")).toHaveCSS("opacity", "1");
    await capture(plan(page), "queued-hover-arrow");
    await page.mouse.move(1270, 600);
    await expect(plan(page).locator(".pf-feat.is-lit")).toHaveCount(0);
  });

  test("a wait outside the app is named in the same words, and a line waiting for nothing named says so", async ({ page }) => {
    await openMain(page);
    const mac = line(page, "Mac build check");
    await expect(mac.locator(".pf-say")).toHaveText("after the CI run on master");
    await mac.locator(".pf-wait").hover();
    await expect.poll(() => mac.locator(".pf-say").evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    await expect(plan(page).locator(".pf-feat.is-lit")).toHaveCount(0);
    // A chat with no steps opens on Chat; its Steps view says what it waits for.
    await line(page, "Release gate dec4").locator(".pf-title").click();
    await expect(plan(page).locator(".pf-card .pf-dd-view")).toHaveText("Chat");
    await plan(page).locator(".pf-card .pf-dd-view").click();
    await page.locator(".pf-pop .pf-pop-n", { hasText: "Steps" }).click();
    await expect(plan(page).locator(".pf-card .pf-in")).toContainText("Waits for Sub message lost");
  });
});

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-16 (a stopped sub gets an idle-since stamp, a finish that lists not_done rows and a closed topic that needs Joe stay in the Feed): the contract this spec asserts still holds, run green.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed against the queued sub's box (plan under Steps, first message under Chat, Starts after foot): this spec's contract is unchanged.
// Reviewed 2026-12-23 (a missed question lapses after a week and a day-old line has a Dismiss): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (pc-1986: features-card.css split into @import parts and a shared chatIn lookup, both pure moves; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-28 (Jarvis's subs list under the project they run in, chats-by-project-model.ts chatHome): contract unchanged, run and passing.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.
