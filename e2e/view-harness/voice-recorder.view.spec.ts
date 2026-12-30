// asserts: src/views/voice/voice.ts, src/views/voice/voice.css, src/views/voice/voice-bridge.ts, src/views/voice/voice-format.ts, src/shared/mobile/voice-entry.ts, src/shared/phone-nav.ts, src/shared/mobile/recorder-place.ts, src/shared/mobile/voice-note-button.ts, src/views/sessions/session-header.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountViewPhone, openChat, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";
import { RECORDER_PLACE } from "../../src/shared/mobile/recorder-place";
import { openJarvis } from "./visual-review-scenes";

// The phone's recorder is a screen of the app (docs/architecture/voice-notes.md, pc-2007 round 4):
// the bar opens it without leaving the page, it drives the native ConductorVoice bridge alone,
// and a dropped link neither stops a recording nor hides the list. The bridge is faked before
// the page boots, as the Android WebView would hand it over.

const PLAIN = sessionInstance({ session_id: "plain", name: "Fix the footer", pid: 202, cwd: "C:/Projects/conductor", project_id: "p-cc" });
const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: [PLAIN], get_active_sessions: [PLAIN],
  list_subchats_on: [], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
};

test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

interface FakeVoice {
  status: "idle" | "recording" | "paused";
  startedAt: number;
  frozenMs: number;
  error: string | null;
  startResult: string;
  rows: Array<Record<string, unknown>>;
  calls: string[];
  openRecorderCalls: number;
}

type VoiceWindow = { __voice: FakeVoice; __ccVoiceChanged?: () => void; __spaMarker?: string };

async function fakeBridge(page: Page, opts: { rows?: Array<Record<string, unknown>>; retry?: boolean } = {}): Promise<void> {
  await page.addInitScript(({ rows, retry }) => {
    const w = window as unknown as VoiceWindow & { ConductorVoice: Record<string, unknown> };
    const v: FakeVoice = { status: "idle", startedAt: 0, frozenMs: 0, error: null, startResult: "started", rows: rows ?? [], calls: [], openRecorderCalls: 0 };
    w.__voice = v;
    const changed = (): void => { w.__ccVoiceChanged?.(); };
    const bridge: Record<string, unknown> = {
      state: () => JSON.stringify({
        bridgeVersion: 2, supported: true, status: v.status, recordingId: null,
        elapsedMs: v.status === "recording" ? Date.now() - v.startedAt : v.frozenMs, error: v.error, micPermission: true,
      }),
      start: () => {
        v.calls.push("start");
        if (v.startResult === "started") { v.status = "recording"; v.startedAt = Date.now(); v.error = null; }
        changed();
        return JSON.stringify({ ok: true, result: v.startResult });
      },
      stop: () => {
        v.calls.push("stop");
        const ms = Date.now() - v.startedAt;
        v.status = "idle";
        v.frozenMs = 0;
        v.rows.unshift({ id: `r${v.rows.length + 1}`, file: "x.opus", recordedAtMs: Date.now(), durationMs: ms, sizeBytes: 11_000 * Math.max(1, Math.round(ms / 1000)), bytesUploaded: 0, state: "saved", error: null });
        changed();
        return '{"ok":true}';
      },
      list: () => JSON.stringify(v.rows),
      dismissError: () => { v.error = null; changed(); return '{"ok":true}'; },
      openRecorder: () => { v.openRecorderCalls++; return '{"ok":true}'; },
    };
    if (retry) {
      bridge.retry = (id: string) => {
        v.calls.push(`retry:${id}`);
        const row = v.rows.find((r) => r.id === id);
        if (row) { row.state = "queued"; row.error = null; }
        changed();
        return '{"ok":true}';
      };
    }
    w.ConductorVoice = bridge;
  }, { rows: opts.rows ?? null, retry: opts.retry ?? false });
}

const bar = (page: Page) => page.locator("#phone-nav");
const voice = (page: Page) => page.evaluate(() => (window as unknown as VoiceWindow).__voice);

const NOW = Date.now();
const ROWS = [
  { id: "a", recordedAtMs: NOW - 60_000, durationMs: 754_000, sizeBytes: 8_400_000, bytesUploaded: 0, state: "saved", error: null },
  { id: "b", recordedAtMs: NOW - 3_600_000, durationMs: 62_000, sizeBytes: 700_000, bytesUploaded: 0, state: "queued", error: null },
  { id: "c", recordedAtMs: NOW - 7_200_000, durationMs: 301_000, sizeBytes: 3_300_000, bytesUploaded: 1_000_000, state: "uploading", error: null },
  { id: "d", recordedAtMs: NOW - 90_000_000, durationMs: 45_000, sizeBytes: 500_000, bytesUploaded: 500_000, state: "uploaded", error: null },
  { id: "e", recordedAtMs: NOW - 95_000_000, durationMs: 1_800_000, sizeBytes: 19_000_000, bytesUploaded: 19_000_000, state: "transcribed", error: null },
  { id: "f", recordedAtMs: NOW - 99_000_000, durationMs: 12_000, sizeBytes: 130_000, bytesUploaded: 0, state: "failed", error: "The PC refused the upload" },
];

async function openFromBar(page: Page): Promise<void> {
  await bar(page).locator('[data-bar="voice"]').tap();
  await expect(page.locator(".view-voice")).toBeVisible();
}

/** Goes to a screen the way the router does, with no bar to tap: the recorder's place may be off. */
async function go(page: Page, view: string): Promise<void> {
  await page.evaluate((v) => (window as unknown as { navigateTo: (n: string) => Promise<void> }).navigateTo(v), view);
  await expect(page.locator(`.view-${view}`)).toBeVisible();
}

test.describe("view-harness / the phone's recorder screen", () => {
  test("the bar opens the recorder inside the app, lit, with no page load and no shell page", async ({ page }) => {
    test.skip(!RECORDER_PLACE, "the recorder's place is off (src/shared/mobile/recorder-place.ts): the bar does not stand");
    await fakeBridge(page);
    // The bar stands over the Chats screen, where Jarvis lives (Settings is not a bar screen).
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await expect(bar(page)).toBeVisible();
    await page.evaluate(() => { (window as unknown as VoiceWindow).__spaMarker = "same-page"; });
    await openFromBar(page);
    // The same document: nothing reloaded, and the native shell loader was never called.
    expect(await page.evaluate(() => (window as unknown as VoiceWindow).__spaMarker)).toBe("same-page");
    expect((await voice(page)).openRecorderCalls).toBe(0);
    await expect(bar(page)).toBeVisible();
    await expect(bar(page).locator('[data-bar="voice"]')).toHaveClass(/is-on/);
    await expect(bar(page).locator('[data-bar="jarvis"]')).not.toHaveClass(/is-on/);
    await expect(page.locator("body")).toHaveAttribute("data-phone-nav", "on");
    // Idle: a quiet screen, no hint text, the button on Start.
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Start recording");
    await expect(page.locator(".vv-timer")).toHaveText("00:00");
    await expect(page.locator(".vv-safe")).toHaveCSS("opacity", "0");
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await page.waitForTimeout(450);
    await capture(page, "voice-recorder-idle");
    // The bar leads on to the other screens and back.
    await go(page, "sessions");
    await openFromBar(page);
  });

  test("a tap starts a note, the clock runs, a second tap stops it and the list has it", async ({ page }) => {
    await fakeBridge(page);
    await mountViewPhone(page, { view: "voice", invoke: INVOKE });
    await expect(page.locator(".view-voice")).toBeVisible();
    await page.locator(".vv-btn").tap();
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Stop recording");
    await expect(page.locator(".view-voice")).toHaveAttribute("data-rec", "on");
    await expect(page.locator(".vv-safe")).toContainText("Safe to lock the screen");
    if (RECORDER_PLACE) await expect(bar(page).locator('[data-bar="voice"]')).toHaveClass(/is-recording/);
    await expect(page.locator(".vv-timer")).toHaveText(/^00:0[1-9]$/, { timeout: 5000 });
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await capture(page, "voice-recorder-recording");
    await page.locator(".vv-btn").tap();
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Start recording");
    await expect(page.locator(".vv-timer")).toHaveText("00:00");
    expect((await voice(page)).calls).toEqual(["start", "stop"]);
    await page.locator(".vv-list-btn").tap();
    await expect(page.locator(".view-voice-list")).toBeVisible();
    await expect(page.locator(".vv-row")).toHaveCount(1);
    await expect(page.locator(".vv-row .vv-badge")).toContainText("Saved on phone");
  });

  test("the list shows every state, has no bar, and Back returns to the recorder", async ({ page }) => {
    await fakeBridge(page, { rows: ROWS, retry: true });
    await mountViewPhone(page, { view: "voice", invoke: INVOKE });
    await expect(page.locator(".view-voice")).toBeVisible();
    await page.locator(".vv-list-btn").tap();
    await expect(page.locator(".view-voice-list")).toBeVisible();
    await expect(bar(page)).toBeHidden();
    await expect(page.locator(".vv-row")).toHaveCount(6);
    const badges = await page.locator(".vv-row .vv-badge").allTextContents();
    expect(badges.map((t) => t.trim())).toEqual([
      "Saved on phone", "Waiting for PC", "Uploading 30%", "Uploaded", "Transcribed", "Upload failed",
    ]);
    await expect(page.locator(".vv-row-error")).toHaveText("The PC refused the upload");
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await page.waitForTimeout(450);
    await capture(page, "voice-list-states");
    // Retry puts a failed one back in the queue.
    await page.locator(".vv-retry").tap();
    await expect(page.locator('.vv-row[data-state="failed"]')).toHaveCount(0);
    expect((await voice(page)).calls).toEqual(["retry:f"]);
    await page.locator(".menu-lead-back").tap();
    await expect(page.locator(".vv-btn")).toBeVisible();
    // The recorder is a bar screen only while it is a place (src/shared/mobile/recorder-place.ts).
    await expect(bar(page)).toBeVisible({ visible: RECORDER_PLACE });
  });

  test("with no PC at all the recorder still records and lists", async ({ page }) => {
    await fakeBridge(page, { rows: ROWS });
    await mountViewPhone(page, { view: "voice", invoke: INVOKE });
    await expect(page.locator(".vv-btn")).toBeVisible();
    // The PC vanishes: every request to it fails and the browser reports no network.
    await page.unroute("**/api/rpc");
    await page.route("**/api/**", (route) => route.abort("connectionrefused"));
    await page.context().setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.locator(".vv-btn").tap();
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Stop recording");
    await page.locator(".vv-btn").tap();
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Start recording");
    await page.locator(".vv-list-btn").tap();
    await expect(page.locator(".vv-row")).toHaveCount(ROWS.length + 1);
    await expect(page.locator(".vv-row").first().locator(".vv-badge")).toContainText("Saved on phone");
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await page.waitForTimeout(450);
    await capture(page, "voice-list-offline");
    await page.locator(".menu-lead-back").tap();
    await expect(page.locator(".vv-btn")).toBeVisible();
    await page.context().setOffline(false);
  });

  test("a link drop in the middle of a note loses nothing", async ({ page }) => {
    await fakeBridge(page);
    await mountViewPhone(page, { view: "voice", invoke: INVOKE });
    await page.locator(".vv-btn").tap();
    await expect(page.locator(".vv-timer")).toHaveText(/^00:0[1-9]$/, { timeout: 5000 });
    const before = await page.locator(".vv-timer").textContent();

    // The link drops: every call to the PC fails, the tab reports offline.
    await page.unroute("**/api/rpc");
    await page.route("**/api/**", (route) => route.abort("connectionreset"));
    await page.context().setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event("offline")));
    await page.waitForTimeout(2200);

    // Native recording ran on, and the screen still shows it and keeps counting.
    expect((await voice(page)).status).toBe("recording");
    expect((await voice(page)).calls).toEqual(["start"]);
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Stop recording");
    await expect(page.locator(".view-voice")).toHaveAttribute("data-rec", "on");
    expect(await page.locator(".vv-timer").textContent()).not.toBe(before);
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await capture(page, "voice-recorder-link-dropped");

    // Leaving for another screen and coming back does not touch the note either.
    await go(page, "settings");
    expect((await voice(page)).status).toBe("recording");
    await go(page, "voice");
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Stop recording");

    // The link returns; stopping saves the note.
    await page.context().setOffline(false);
    await page.locator(".vv-btn").tap();
    const v = await voice(page);
    expect(v.status).toBe("idle");
    expect(v.rows).toHaveLength(1);
    expect(v.rows[0]).toMatchObject({ state: "saved" });
    expect(v.calls).toEqual(["start", "stop"]);
  });

  test("a note started from the tile, a locked app, and an error with Dismiss", async ({ page }) => {
    await fakeBridge(page);
    await mountViewPhone(page, { view: "voice", invoke: INVOKE });
    await expect(page.locator(".vv-btn")).toBeVisible();
    // Started natively (the Quick Settings tile): the native side only calls the change hook.
    await page.evaluate(() => {
      const w = window as unknown as VoiceWindow;
      w.__voice.status = "recording";
      w.__voice.startedAt = Date.now();
      w.__ccVoiceChanged?.();
    });
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Stop recording");
    await page.evaluate(() => {
      const w = window as unknown as VoiceWindow;
      w.__voice.status = "idle";
      w.__voice.error = "Recording stopped: the microphone was taken by another app.";
      w.__ccVoiceChanged?.();
    });
    await expect(page.locator(".vv-safe p")).toContainText("microphone was taken");
    await expect(page.locator(".vv-safe")).toHaveAttribute("data-tone", "error");
    await page.addStyleTag({ content: "#test-build-banner { display: none !important; }" });
    await capture(page, "voice-recorder-error");
    await page.locator(".vv-dismiss").tap();
    await expect(page.locator(".vv-dismiss")).toHaveCount(0);
    await page.evaluate(() => { (window as unknown as VoiceWindow).__voice.startResult = "locked"; });
    await page.locator(".vv-btn").tap();
    await expect(page.locator(".vv-safe p")).toContainText("Unlock the app");
    await expect(page.locator(".vv-btn")).toHaveAttribute("aria-label", "Start recording");
  });

  test("the recording row keeps the big button still: nothing moves when a note starts", async ({ page }) => {
    await fakeBridge(page);
    await mountViewPhone(page, { view: "voice", invoke: INVOKE });
    const btn = page.locator(".vv-btn");
    await expect(btn).toBeVisible();
    await page.waitForTimeout(450);
    const before = await btn.boundingBox();
    await btn.tap();
    await expect(page.locator(".view-voice")).toHaveAttribute("data-rec", "on");
    await page.waitForTimeout(450);
    const after = await btn.boundingBox();
    expect(after).toEqual(before);
    // The page makes room for the bar: the button ends above it.
    if (!RECORDER_PLACE) return;
    const gap = await page.evaluate(() => document.getElementById("phone-nav")!.getBoundingClientRect().top - document.querySelector(".vv-btn")!.getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThan(0);
  });

  test("Jarvis's header leads with a mic that opens the recorder and shows a note recording; another chat has none (pc-2095)", async ({ page }) => {
    await fakeBridge(page);
    await openJarvis(page, "phone", {});
    const mic = page.locator("#session-pane > .session-header .session-header-lead .voice-note-btn");
    await expect(page.locator("#session-pane > .session-header .title")).toHaveText("Jarvis");
    await expect(mic).toBeVisible();
    // Left-most item of the header, ahead of the title.
    const header = (await page.locator("#session-pane > .session-header").boundingBox())!;
    const box = (await mic.boundingBox())!;
    expect(box.x - header.x).toBeLessThanOrEqual(8);
    expect(box.x + box.width).toBeLessThanOrEqual((await page.locator("#session-pane > .session-header .title").boundingBox())!.x);
    await expect(mic).toHaveAttribute("aria-label", "Record a voice note");
    await page.waitForTimeout(500);
    await capture(page, "phone-jarvis-voice-button");
    // A note started from the tile or notification shows on the button.
    await page.evaluate(() => {
      const w = window as unknown as VoiceWindow;
      w.__voice.status = "recording";
      w.__voice.startedAt = Date.now();
      w.__ccVoiceChanged?.();
    });
    await expect(mic).toHaveClass(/is-recording/);
    await expect(mic).toHaveAttribute("aria-label", "Voice note recording, open the recorder");
    await page.evaluate(() => {
      const w = window as unknown as VoiceWindow;
      w.__voice.status = "idle";
      w.__ccVoiceChanged?.();
    });
    await expect(mic).not.toHaveClass(/is-recording/);
    await mic.tap();
    await expect(page.locator(".view-voice")).toBeVisible();
    // Another chat keeps the back arrow alone in the lead slot.
    await go(page, "sessions");
    await openChat(page, "cc");
    await expect(page.locator("#session-pane > .session-header .voice-note-btn")).toHaveCount(0);
  });

  test("a phone browser with no bridge gets no mic on Jarvis (pc-2095)", async ({ page }) => {
    await openJarvis(page, "phone", {});
    await expect(page.locator("#session-pane > .session-header .title")).toHaveText("Jarvis");
    await expect(page.locator(".voice-note-btn")).toHaveCount(0);
  });
});
// Reviewed 2026-12-17 (pc-2007 round 7: the recorder's clock runs only while it is on show): what this spec asserts is unchanged, run after it and passing.
