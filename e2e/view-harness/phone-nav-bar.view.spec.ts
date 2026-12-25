// Reviewed 2026-12-21 (pc-2014: a swipe that throws lets go of both boxes, a slide ending inside another keeps its direction, the dashboard cache drops an account-less read, the release card names the newest version): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/phone-nav.ts, src/shared/phone-nav.css, src/shared/menu-lead.ts, src/views/sessions/template.ts, src/views/dashboard/dashboard.ts, src/views/settings/ui.ts, src/views/skills/skills.ts, src/views/characters/characters.ts, src/views/history/history-render.ts, src/views/schedule/schedule.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// The phone's one navigation (Joe 2026-12-11): a bottom bar on the top-level screens
// (Chats list, Dashboard, Settings), no burger anywhere, and no bar on any screen that
// hangs off one of those: an open chat, a setting's page, History, Schedule, Skills.

const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [PLAIN], get_active_sessions: [PLAIN],
  list_subchats_on: [],
  list_session_characters: {},
  get_project_icon: null,
  get_project_tech: null,
  list_installed_skills: [],
  get_skill_usage_detail: { skill: "x", invocations: { total: 0, manual: 0, skill: 0, auto: 0 }, events: [] },
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

const bar = (page: Page) => page.locator("#phone-nav");
// History opens one closed chat that something queued; with none queued it bounces back to Chats.
const goHistory = (page: Page) => page.evaluate(async () => {
  const m = await import(/* @vite-ignore */ "/views/history/history.ts");
  m.queueHistorySelect("closed-1");
  await (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo("history");
});
const go = (page: Page, view: string) => view === "history" ? goHistory(page) : page.evaluate((v) => (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo(v), view);

/** A picture of the screen at rest: the dev banner gone and the view's own fade-in finished. */
async function shot(page: Page, label: string): Promise<void> {
  await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
  await page.waitForTimeout(500);
  await capture(page, label);
}

/** The bar has finished its slide: a shown bar rests in place, a hidden one is off screen. */
async function settled(page: Page, shown: boolean): Promise<void> {
  if (shown) await expect(bar(page)).toBeVisible();
  else await expect(bar(page)).toBeHidden();
}

async function openChat(page: Page): Promise<void> {
  await page.locator('#sessions-list li[data-session-id="plain"]').first().tap();
  await page.locator("#session-pane .session-composer").waitFor();
}

test.describe("view-harness / the phone's bottom navigation bar", () => {
  test("the Chats list, the Dashboard and the Settings index each carry the bar, lit on their own place", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await settled(page, true);
    await expect(bar(page).locator('[data-bar="chats"]')).toHaveClass(/is-on/);
    await shot(page, "phone-nav-chats-list");

    await go(page, "dashboard");
    await settled(page, true);
    await expect(bar(page).locator('[data-bar="dash"]')).toHaveClass(/is-on/);
    await expect(bar(page).locator('[data-bar="chats"]')).not.toHaveClass(/is-on/);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "on");
    await shot(page, "phone-nav-dashboard");

    await go(page, "settings");
    await settled(page, true);
    await expect(bar(page).locator('[data-bar="settings"]')).toHaveClass(/is-on/);
    await shot(page, "phone-nav-settings");
  });

  test("the bar's places open their screens, Jarvis and the recorder leave the page", async ({ page }) => {
    await mountViewPhone(page, { view: "dashboard", invoke: INVOKE });
    await settled(page, true);
    await bar(page).locator('[data-bar="settings"]').tap();
    await expect(page.locator(".view-settings")).toBeVisible();
    await bar(page).locator('[data-bar="chats"]').tap();
    await expect(page.locator(".view-sessions")).toBeVisible();
    await bar(page).locator('[data-bar="dash"]').tap();
    await expect(page.locator(".view-dashboard")).toBeVisible();
    // The recorder lives in the Android app only: no bridge here, no button.
    await expect(bar(page).locator('[data-bar="voice"]')).toBeHidden();
    await expect(bar(page).locator("[data-bar]:visible")).toHaveCount(4);
  });

  test("in the Android app the bar has five places, the recorder second, and it opens the recorder", async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __recorderOpened: number }).__recorderOpened = 0;
      (window as unknown as { ConductorVoice: unknown }).ConductorVoice = {
        openRecorder: () => { (window as unknown as { __recorderOpened: number }).__recorderOpened++; return '{"ok":true}'; },
        state: () => '{"status":"idle"}',
      };
    });
    await mountViewPhone(page, { view: "dashboard", invoke: INVOKE });
    await settled(page, true);
    const places = bar(page).locator("[data-bar]:visible");
    await expect(places).toHaveCount(5);
    expect(await places.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.bar))).toEqual(["chats", "voice", "dash", "jarvis", "settings"]);
    await shot(page, "phone-nav-dashboard-five-tabs");
    await bar(page).locator('[data-bar="voice"]').tap();
    expect(await page.evaluate(() => (window as unknown as { __recorderOpened: number }).__recorderOpened)).toBe(1);
    await go(page, "settings");
    await settled(page, true);
    await expect(places).toHaveCount(5);
    await shot(page, "phone-nav-settings-five-tabs");
    await go(page, "sessions");
    await settled(page, true);
    await shot(page, "phone-nav-chats-list-five-tabs");
  });

  test("no screen has a burger, and no side menu exists", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(page.locator(".view-sessions")).toBeVisible();
    for (const view of ["sessions", "dashboard", "settings", "skills", "characters", "history", "schedule"]) {
      await go(page, view);
      await expect(page.locator(`.view-${view === "sessions" ? "sessions" : view}`)).toBeVisible();
      await expect(page.locator(".burger, [data-burger]"), view).toHaveCount(0);
    }
    await expect(page.locator("#sidemenu, #sidemenuBackdrop")).toHaveCount(0);
  });

  test("an open chat has no bar; the stack fanned over it brings the bar back", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await settled(page, true);
    await openChat(page);
    await settled(page, false);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");
    await shot(page, "phone-nav-chat-no-bar");

    await page.locator("#sessions-list li[data-heads-fan]").tap();
    await settled(page, true);
    // Chats on that bar puts the stack away, back onto the chat.
    await bar(page).locator('[data-bar="chats"]').tap();
    await settled(page, false);
    await expect(page.locator("#session-pane .session-composer")).toBeVisible();
  });

  test("a question for the open chat, raised while the stack is fanned over it, drops the bar and shows the card", async ({ page }) => {
    const PENDING = [{
      id: "q-fan", event: "question-requested", durable: false,
      payload: { id: "q-fan", session_id: "plain", questions: [{ question: "Should Claude ship it?", options: [{ label: "Yes" }, { label: "No" }] }] },
    }];
    await mountViewPhone(page, { view: "sessions", invoke: { ...INVOKE, list_pending_prompts: [] } });
    // The phone learns of a new question from the daemon's pending list (its poll), so the list
    // is the spec's own switch: empty until the stack is fanned.
    let listed: unknown[] = [];
    await page.route("**/api/rpc", async (route) => {
      if ((route.request().postDataJSON() as { method: string }).method === "list_pending_prompts") await route.fulfill({ json: listed });
      else await route.fallback();
    });
    await openChat(page);
    await page.locator("#sessions-list li[data-heads-fan]").tap();
    await settled(page, true);
    await expect(page.locator("#sessions-list li[data-heads-fan]")).toHaveAttribute("aria-expanded", "true");
    listed = PENDING;
    const card = page.locator(".prompt-card");
    await expect(card).toBeVisible({ timeout: 10_000 });
    await settled(page, false);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");
    // Nothing of the card is under the bar's old place or off screen.
    await shot(page, "phone-nav-question-over-fan");
    const box = (await card.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(800);
    await expect(card.getByText("Should Claude ship it?")).toBeInViewport({ ratio: 1 });
    await expect(card.getByText("Yes", { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(card.getByText("No", { exact: true })).toBeInViewport({ ratio: 1 });
    // The chat's own fan is folded again, and still opens by hand afterwards.
    await expect(page.locator("#sessions-list li[data-heads-fan]")).toHaveAttribute("aria-expanded", "false");
    // Folded to its bar, the card lets the stack be fanned by hand again, and it then stays.
    await card.locator('[data-act="minimize"]').tap();
    await expect(card).toBeHidden();
    await page.locator("#sessions-list li[data-heads-fan]").tap();
    await settled(page, true);
    await page.waitForTimeout(400);
    await settled(page, true);
  });

  test("the bar slides away and fades rather than vanishing, and comes back the same way", async ({ page }) => {
    await mountViewPhone(page, { view: "dashboard", invoke: INVOKE });
    await settled(page, true);
    const style = () => bar(page).evaluate((el) => {
      const cs = getComputedStyle(el);
      return { transform: cs.transform, opacity: cs.opacity, duration: cs.transitionDuration };
    });
    await expect.poll(async () => (await style()).transform).toBe("none");
    await go(page, "settings-voice");
    await settled(page, false);
    const away = await style();
    expect(away.opacity).toBe("0");
    expect(away.transform).not.toBe("none");
    await go(page, "settings");
    const back = await style();
    // The way back animates too: a non-zero duration on both transform and opacity.
    expect(back.duration.split(",").some((d) => parseFloat(d) > 0)).toBe(true);
    await settled(page, true);
    await expect.poll(async () => (await style()).opacity).toBe("1");
  });

  test("every screen that hangs off a top-level one goes without the bar", async ({ page }) => {
    await mountViewPhone(page, { view: "settings", invoke: INVOKE });
    await settled(page, true);
    const subs: Array<[string, string]> = [
      ["settings-appearance", "settings-appearance"],
      ["settings-voice", "settings-voice"],
      ["settings-about", "settings-about"],
      ["skills", "skills"],
      ["characters", "characters"],
      ["history", "history"],
      ["schedule", "schedule"],
    ];
    for (const [view, name] of subs) {
      await go(page, view);
      await settled(page, false);
      await expect(page.locator("body"), view).toHaveAttribute("data-phone-nav", "off");
      await shot(page, `phone-nav-sub-${name}`);
      await go(page, "settings");
      await settled(page, true);
    }
  });

  test("Skills and Characters hang off Settings, so their header is a way back to it", async ({ page }) => {
    await mountViewPhone(page, { view: "skills", invoke: INVOKE });
    await page.locator(".view-skills .menu-lead-back").tap();
    await expect(page.locator(".view-settings")).toBeVisible();
    await go(page, "characters");
    await page.locator(".view-characters .menu-lead-back").tap();
    await expect(page.locator(".view-settings")).toBeVisible();
  });

  test("a page's content ends above the bar instead of under it", async ({ page }) => {
    await mountViewPhone(page, { view: "settings", invoke: INVOKE });
    await settled(page, true);
    const gap = await page.evaluate(() => {
      const body = document.querySelector(".view-settings .view-body")!.getBoundingClientRect();
      const nav = document.getElementById("phone-nav")!.getBoundingClientRect();
      return Math.round(nav.top - body.bottom);
    });
    expect(gap).toBeGreaterThanOrEqual(-1);
  });
});

// Reviewed 2026-12-12 (chats-by-project header button removed): nothing this spec asserts changed, and it passes.
// Checked 2026-12-15 (selectHtml now emits cc-select): nothing this spec asserts changed.
// Rechecked 2026-12-15 (settings selects became cc-select): this contract is unchanged, and it passes.
// pc-2007 round 2: reviewed, the phone's bar screens now stay mounted (router slots); this spec's contract holds.

// Reviewed 2026-12-16 (pc-2007 round 4: the recorder is a screen of the app, the voice change hook fans out to every listener): nothing this spec asserts changed, run after it and passing.

// pc-2007 P6: re-checked against the bar-screen slide transition (router.ts, phone-nav.css); contract unchanged.
// Reviewed 2026-12-21 (G7: a Google account gets tray dials, dashboard cards, phone header dials and a Settings line beside Claude's): nothing this spec asserts changed, run after it and passing.
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.
// Reviewed 2026-12-25 (Settings S1: the Chats window's Settings is a full-screen page with a sidebar and search, the router hands it a view lookup so "settings" opens a section, settingsHeader marks its back target, the role sheet is a side panel there): what this spec asserts is unchanged, run after it and passing.
