// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-21 (pc-2014: a swipe that throws lets go of both boxes, a slide ending inside another keeps its direction, the dashboard cache drops an account-less read, the release card names the newest version): what this spec asserts is unchanged, run after it and passing.
// asserts: src/router.ts, src/shared/phone-nav.css, src/shared/phone-nav.ts, src/shared/mobile/recorder-place.ts
import { test, expect, type Page } from "@playwright/test";
import { mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";
import { RECORDER_PLACE } from "../../src/shared/mobile/recorder-place";

// pc-2007 round 6: a switch between the phone's bar screens slides by bar order (the recorder,
// then Jarvis on the Chats screen; Settings swaps at once): further along the bar slides in from
// the right, back from the left. The bar keeps still, and reduced motion swaps at once.

const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const JARVIS = sessionInstance({ session_id: "jarvis", name: "Jarvis", pid: 900, cwd: "C:/Projects/jarvis", project_id: "p-jv", jarvis: true });
const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [JARVIS, PLAIN], get_active_sessions: [JARVIS, PLAIN], ensure_jarvis_session: { session_id: "jarvis" },
  list_subchats_on: [], get_project_icon: null, get_project_tech: null,
  list_accounts: [], get_usage_map: {}, get_auth_state_map: {},
};

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

/** The Android WebView's recorder bridge, handed over before the page boots: only there does the bar carry the recorder. */
async function fakeRecorder(page: Page): Promise<void> {
  await page.addInitScript(() => {
    (window as unknown as { ConductorVoice: unknown }).ConductorVoice = {
      state: () => JSON.stringify({ bridgeVersion: 2, supported: true, status: "idle", recordingId: null, elapsedMs: 0, error: null, micPermission: true }),
      start: () => '{"ok":true,"result":"started"}',
      stop: () => '{"ok":true}',
      list: () => "[]",
      openRecorder: () => '{"ok":true}',
    };
  });
}

interface Seen { name: string; duration: number; easing: string; pseudo: string; slide: string }

/** Taps a bar button and collects every view-transition animation seen in the next frames. */
async function tapAndWatch(page: Page, key: string): Promise<{ seen: Seen[]; barNamed: boolean }> {
  await page.evaluate(() => {
    const w = window as unknown as { __seen: Seen[]; __rec: boolean };
    w.__seen = [];
    w.__rec = true;
    const tick = (): void => {
      if (!w.__rec) return;
      for (const a of document.documentElement.getAnimations({ subtree: true })) {
        const e = a.effect as KeyframeEffect | null;
        const pseudo = e?.pseudoElement ?? "";
        if (!pseudo.startsWith("::view-transition")) continue;
        const name = (a as CSSAnimation).animationName ?? "";
        const t = e!.getTiming();
        w.__seen.push({ name, duration: Number(t.duration), easing: getComputedStyle(document.documentElement, pseudo).animationTimingFunction, pseudo, slide: document.documentElement.dataset.slide ?? "" });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.locator(`#phone-nav [data-bar="${key}"]`).tap();
  await page.waitForTimeout(500);
  return page.evaluate(() => {
    const w = window as unknown as { __seen: Seen[]; __rec: boolean };
    w.__rec = false;
    return {
      seen: w.__seen,
      barNamed: getComputedStyle(document.querySelector("#phone-nav")!).getPropertyValue("view-transition-name") === "phone-bar",
    };
  });
}

const slide = (seen: Seen[], pseudo: string) => seen.find((s) => s.pseudo === pseudo && s.name.startsWith("phone-slide"));

test.describe("view-harness / the phone's bar screens slide by bar order", () => {
  // The slide is between Record and Jarvis, and with the recorder's place off there is no bar to tap.
  test.skip(!RECORDER_PLACE, "the recorder's place is off (src/shared/mobile/recorder-place.ts): the bar does not stand");
  test("Jarvis to the recorder slides right, the recorder to Jarvis slides left, 220 ms on the nav easing, the bar still", async ({ page }) => {
    await fakeRecorder(page);
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(page.locator(".view-sessions #session-pane")).toBeVisible();

    // The first visit mounts the recorder; the slide covers that swap too.
    const back = await tapAndWatch(page, "voice");
    expect(slide(back.seen, "::view-transition-old(root)")?.name).toBe("phone-slide-out-right");
    expect(slide(back.seen, "::view-transition-new(root)")?.name).toBe("phone-slide-in-left");
    await expect(page.locator('#app > .view-slot[data-slot="voice"]:not([data-hidden])')).toHaveCount(1);

    const fwd = await tapAndWatch(page, "jarvis");
    expect(slide(fwd.seen, "::view-transition-old(root)")?.name).toBe("phone-slide-out-left");
    expect(slide(fwd.seen, "::view-transition-new(root)")?.name).toBe("phone-slide-in-right");
    expect(slide(fwd.seen, "::view-transition-new(root)")?.duration).toBe(220);
    expect(slide(fwd.seen, "::view-transition-new(root)")?.easing).toBe("cubic-bezier(0.2, 0.8, 0.2, 1)");
    expect(fwd.barNamed).toBe(true);
    // Nothing animates the bar's own group.
    expect(fwd.seen.filter((s) => s.pseudo.includes("phone-bar") && s.name.startsWith("phone-slide"))).toHaveLength(0);
    await expect(page.locator(".view-sessions")).toHaveAttribute("data-jarvis-open", "");

    // The direction flag is gone once the slide ends.
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.slide ?? "")).toBe("");
    await expect(page.locator("#app > .view-slot:not([data-hidden])")).toHaveCount(1);
  });

  test("with reduced motion the screens swap at once and nothing slides", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await fakeRecorder(page);
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(page.locator(".view-sessions #session-pane")).toBeVisible();
    const r = await tapAndWatch(page, "voice");
    expect(r.seen.filter((s) => s.name.startsWith("phone-slide"))).toHaveLength(0);
    await expect(page.locator('#app > .view-slot[data-slot="voice"]:not([data-hidden])')).toHaveCount(1);
  });
});
// Reviewed 2026-12-17 (pc-2007 round 7: a swipe lands without the view-transition slide, a tap still slides): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-25 (Settings S1: the Chats window's Settings is a full-screen page with a sidebar and search, the router hands it a view lookup so "settings" opens a section, settingsHeader marks its back target, the role sheet is a side panel there): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).
