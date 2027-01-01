// Reviewed 2026-12-21 (pc-2014: a swipe that throws lets go of both boxes, a slide ending inside another keeps its direction, the dashboard cache drops an account-less read, the release card names the newest version): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/phone-nav.ts, src/shared/phone-nav.css, src/shared/menu-lead.ts, src/views/sessions/template.ts, src/views/dashboard/dashboard.ts, src/views/settings/ui.ts, src/views/settings/settings.ts, src/views/skills/skills.ts, src/views/history/history-render.ts, src/views/schedule/schedule.ts, src/shared/mobile/recorder-place.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";
import { RECORDER_PLACE } from "../../src/shared/mobile/recorder-place";

// The phone's one navigation (Joe 2026-12-11): a bottom bar on the top-level screens, no burger
// anywhere, and no bar on any screen that hangs off one of those: a project's chat, a setting's
// page, History, Schedule, Skills. The bar names the recorder (the Android app only) and Jarvis,
// and it stands over Jarvis's own chat. Settings left it for the chat's ⋮ sheet (Joe 2026-12-28),
// and the recorder's place is off for now (src/shared/mobile/recorder-place.ts), so with Jarvis
// its only place the bar does not stand, and the Settings screen's header leads back to Jarvis.

const PLACE_OFF = "the recorder's place is off (src/shared/mobile/recorder-place.ts): the bar does not stand";

/** The Android WebView's recorder bridge, handed over before the page boots: only there does the bar carry the recorder. */
async function fakeRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { ConductorVoice: unknown }).ConductorVoice = {
      openRecorder: () => '{"ok":true}',
      state: () => '{"status":"idle"}',
    };
  });
}

const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const JARVIS = sessionInstance({ session_id: "jarvis", name: "Jarvis", pid: 900, cwd: "C:/Projects/jarvis", project_id: "p-jv", jarvis: true });
const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [PLAIN], get_active_sessions: [PLAIN],
  list_subchats_on: [],
  get_project_icon: null,
  get_project_tech: null,
  list_installed_skills: [],
  get_skill_usage_detail: { skill: "x", invocations: { total: 0, manual: 0, skill: 0, auto: 0 }, events: [] },
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};
const WITH_JARVIS = { ...INVOKE, list_instances: [JARVIS, PLAIN], get_active_sessions: [JARVIS, PLAIN], ensure_jarvis_session: { session_id: "jarvis" } };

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
  await selectChat(page, "plain");
  await page.locator("#session-pane .session-composer").waitFor();
}

test.describe("view-harness / the phone's bottom navigation bar", () => {
  test("Jarvis's screen goes without the bar, its ⋮ sheet opens Settings, and Settings leads back to Jarvis", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: WITH_JARVIS });
    await page.evaluate(async () => (await import("/shared/open-jarvis-safely.ts")).openJarvisSafely());
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-jarvis-open", "");
    await settled(page, false);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");
    await shot(page, "phone-nav-jarvis-no-bar");

    // Nothing on the phone links to the Dashboard any more (the Usage card's chart is its way in).
    await go(page, "dashboard");
    await settled(page, false);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");

    // Settings is reached from Jarvis's ⋮ (Joe 2026-12-28).
    await go(page, "sessions");
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-jarvis-open", "");
    await page.locator("#viewMoreBtn").tap();
    await expect(page.locator('.msheet[data-state="open"]')).toBeVisible();
    await expect.poll(() => page.locator(".msheet").evaluate((el) => (el as HTMLElement).style.getPropertyValue("--msheet-at"))).toBe("1");
    await shot(page, "phone-nav-jarvis-sheet-settings");
    await page.locator('.msheet-row[data-row="settings"]').tap();
    await expect(page.locator(".view-settings")).toBeVisible();
    await settled(page, false);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");
    await expect(bar(page).locator('[data-bar="settings"]')).toHaveCount(0);
    await shot(page, "phone-nav-settings-no-bar");
    await page.locator('.view-settings .back-to-settings[data-back-to="sessions"]').tap();
    await expect(page.locator(".view-sessions")).toBeVisible();
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-jarvis-open", "");
  });

  test("the bar stands over Jarvis's chat, leaves for a project's chat and comes back with Jarvis", async ({ page }) => {
    test.skip(!RECORDER_PLACE, PLACE_OFF);
    await fakeRecorder(page);
    await mountViewPhone(page, { view: "sessions", invoke: WITH_JARVIS });
    await bar(page).locator('[data-bar="jarvis"]').tap();
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-jarvis-open", "");
    await settled(page, true);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "on");
    await expect(bar(page).locator('[data-bar="jarvis"]')).toHaveAttribute("aria-current", "page");
    // Jarvis's page ends above the bar instead of under it.
    // The pane's padding follows the bar's slide, so read it once both rest.
    await expect.poll(() => page.evaluate(() => {
      const el = document.getElementById("session-pane")!;
      const pane = el.getBoundingClientRect();
      const nav = document.getElementById("phone-nav")!.getBoundingClientRect();
      return Math.round(nav.top - (pane.bottom - parseFloat(getComputedStyle(el).paddingBottom)));
    })).toBeGreaterThanOrEqual(-1);
    await shot(page, "phone-nav-over-jarvis");

    await openChat(page);
    await expect(page.locator(".view-sessions")).not.toHaveAttribute("data-jarvis-open", "");
    await settled(page, false);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");

    await page.evaluate(async () => (await import("/shared/open-jarvis-safely.ts")).openJarvisSafely());
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-jarvis-open", "");
    await settled(page, true);
  });

  test("in the Android app the recorder is the bar's first place while its place is on, and no bar stands while it is off", async ({ page }) => {
    await page.addInitScript(() => {
      (window as unknown as { __recorderOpened: number }).__recorderOpened = 0;
      (window as unknown as { ConductorVoice: unknown }).ConductorVoice = {
        openRecorder: () => { (window as unknown as { __recorderOpened: number }).__recorderOpened++; return '{"ok":true}'; },
        state: () => '{"status":"idle"}',
      };
    });
    await mountViewPhone(page, { view: "sessions", invoke: WITH_JARVIS });
    await page.evaluate(async () => (await import("/shared/open-jarvis-safely.ts")).openJarvisSafely());
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-jarvis-open", "");
    if (!RECORDER_PLACE) {
      await settled(page, false);
      await expect(bar(page).locator('[data-bar="voice"]')).toBeHidden();
      await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");
      await shot(page, "phone-nav-android-no-recorder");
      return;
    }
    await settled(page, true);
    const places = bar(page).locator("[data-bar]:visible");
    await expect(places).toHaveCount(2);
    expect(await places.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.bar))).toEqual(["voice", "jarvis"]);
    await bar(page).locator('[data-bar="voice"]').tap();
    expect(await page.evaluate(() => (window as unknown as { __recorderOpened: number }).__recorderOpened)).toBe(1);
    await shot(page, "phone-nav-chats-list-two-tabs");
  });

  test("no screen has a burger, and no side menu exists", async ({ page }) => {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(page.locator(".view-sessions")).toBeVisible();
    for (const view of ["sessions", "dashboard", "settings", "skills", "history", "schedule"]) {
      await go(page, view);
      await expect(page.locator(`.view-${view === "sessions" ? "sessions" : view}`)).toBeVisible();
      await expect(page.locator(".burger, [data-burger]"), view).toHaveCount(0);
    }
    await expect(page.locator("#sidemenu, #sidemenuBackdrop")).toHaveCount(0);
  });

  test("a project's open chat has no bar", async ({ page }) => {
    await fakeRecorder(page);
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    // The bare page carries the bar only while the recorder is a second place.
    await settled(page, RECORDER_PLACE);
    await openChat(page);
    await settled(page, false);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");
    await shot(page, "phone-nav-chat-no-bar");
    await expect(page.locator("#session-pane .session-composer")).toBeVisible();
  });

  test("a question for the open chat shows the card whole, with no bar", async ({ page }) => {
    const PENDING = [{
      id: "q-fan", event: "question-requested", durable: false,
      payload: { id: "q-fan", session_id: "plain", questions: [{ question: "Should Claude ship it?", options: [{ label: "Yes" }, { label: "No" }] }] },
    }];
    await mountViewPhone(page, { view: "sessions", invoke: { ...INVOKE, list_pending_prompts: [] } });
    // The phone learns of a new question from the daemon's pending list (its poll), so the list
    // is the spec's own switch: empty until the chat is open.
    let listed: unknown[] = [];
    await page.route("**/api/rpc", async (route) => {
      if ((route.request().postDataJSON() as { method: string }).method === "list_pending_prompts") await route.fulfill({ json: listed });
      else await route.fallback();
    });
    await openChat(page);
    listed = PENDING;
    const card = page.locator(".prompt-card");
    await expect(card).toBeVisible({ timeout: 10_000 });
    await settled(page, false);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "off");
    // Nothing of the card is off screen.
    await shot(page, "phone-nav-question");
    const box = (await card.boundingBox())!;
    expect(box.y + box.height).toBeLessThanOrEqual(800);
    await expect(card.getByText("Should Claude ship it?")).toBeInViewport({ ratio: 1 });
    await expect(card.getByText("Yes", { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(card.getByText("No", { exact: true })).toBeInViewport({ ratio: 1 });
    // Folded to its bar, the card leaves the chat as it was.
    await card.locator('[data-act="minimize"]').tap();
    await expect(card).toBeHidden();
  });

  test("the bar slides away and fades rather than vanishing, and comes back the same way", async ({ page }) => {
    test.skip(!RECORDER_PLACE, PLACE_OFF);
    await fakeRecorder(page);
    await mountViewPhone(page, { view: "voice", invoke: INVOKE });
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
    await go(page, "voice");
    const back = await style();
    // The way back animates too: a non-zero duration on both transform and opacity.
    expect(back.duration.split(",").some((d) => parseFloat(d) > 0)).toBe(true);
    await settled(page, true);
    await expect.poll(async () => (await style()).opacity).toBe("1");
  });

  test("every screen that hangs off a top-level one goes without the bar", async ({ page }) => {
    await mountViewPhone(page, { view: "settings", invoke: INVOKE });
    await settled(page, false);
    const subs: Array<[string, string]> = [
      ["settings-appearance", "settings-appearance"],
      ["settings-voice", "settings-voice"],
      ["settings-about", "settings-about"],
      ["skills", "skills"],
      ["history", "history"],
      ["schedule", "schedule"],
    ];
    for (const [view, name] of subs) {
      await go(page, view);
      await settled(page, false);
      await expect(page.locator("body"), view).toHaveAttribute("data-phone-nav", "off");
      await shot(page, `phone-nav-sub-${name}`);
      await go(page, "settings");
      await settled(page, false);
    }
  });

  test("Skills hangs off Settings, so its header is a way back to it", async ({ page }) => {
    await mountViewPhone(page, { view: "skills", invoke: INVOKE });
    await page.locator(".view-skills .menu-lead-back").tap();
    await expect(page.locator(".view-settings")).toBeVisible();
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
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).

// Reviewed 2027-01-01 (Power & startup is desktop-only and draws no Gaming toggle; remote-access uses the shared escapeHtml): nothing this spec asserts changed.
// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
// Reviewed with the phone settings writes (setting-write.ts): this spec's contract still holds.
