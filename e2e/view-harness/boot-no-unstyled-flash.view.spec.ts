// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-26 (Jarvis home R2: main.ts's Chats-window and phone boots land on Jarvis when nothing is queued): this spec's desktop index runs neither boot, so what it asserts is unchanged, run after it and passing.
// Reviewed 2026-12-25 (Settings redesign S2: src/main.ts gains the settings-models route): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-23 (index.html's content-security-policy lets the Spoken asks page fetch its voice list and clips from sirbepy.dev): the boot gate this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-23 (a Spoken asks page and its Stop key and toast listener were added to main.ts and the Settings list): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Boot also installs the shared image menu (src/shared/image-menu), which draws nothing until a right-click.
// Reviewed 2026-12-02 (one shared scrollbar, src/styles/scrollbar.css, replaces the per-surface scrollbar rules): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-01 (project groups, step 7: main.ts registers the settings-project-groups route): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-25 (main.ts registers the settings-accounts and settings-api-keys routes of the merged Accounts & models page): the boot styling this spec asserts is unchanged, and it passes.
// Reviewed 2026-11-23: Endpoint accounts and the Models & providers page do not change what this spec asserts.
// Reviewed 2026-11-17 (chat heads replace the sidemenu, pc-1769): what this spec asserts holds with the heads in place of the chat list (at most it clicks a chat to open it), and it passes in the full view-harness run after the change.
import { test, expect } from "@playwright/test";
// Reviewed 2026-10-28: main.ts gained a Files window branch (`?filewindow=1`), taken only for that URL; this spec boots the plain index URL, so its contract is unaffected. Passed after the change.
// asserts: src/index.html, src/main.ts
import { mountView } from "./harness";

// index.html keeps the body hidden until main.ts has run, so no frame shows
// the app's markup before its stylesheets apply. The vite dev server (which
// this harness and `cargo tauri dev` both run on) delivers each view's
// stylesheet as a style tag only as its module evaluates, so without the gate
// the first frames are a bare list of side-menu links on a white page. Every
// frame is sampled, since the flash lasts a few frames and an end-state check
// cannot see it.

interface Frame { visibility: string; sidemenuPosition: string | null }

test.describe("view-harness / boot", () => {
  test("no frame shows the app's markup before its stylesheets are applied", async ({ page }) => {
    await page.addInitScript(() => {
      const frames: Frame[] = [];
      (window as unknown as { __bootFrames: Frame[] }).__bootFrames = frames;
      const sample = (): void => {
        if (document.body) {
          const menu = document.getElementById("sidemenu");
          frames.push({
            visibility: getComputedStyle(document.body).visibility,
            sidemenuPosition: menu ? getComputedStyle(menu).position : null,
          });
        }
        requestAnimationFrame(sample);
      };
      requestAnimationFrame(sample);
    });
    await mountView(page);
    await page.waitForTimeout(500);

    const frames = await page.evaluate(() => (window as unknown as { __bootFrames: Frame[] }).__bootFrames);
    // Sanity: the sampler saw the app shown and styled once ready. A hidden
    // frame is not required: a fast dev server can finish before the first sample.
    expect(frames.some((f) => f.visibility === "visible" && f.sidemenuPosition === "fixed")).toBe(true);
    const flashes = frames.filter((f) => f.visibility !== "hidden" && f.sidemenuPosition !== "fixed");
    expect(flashes).toEqual([]);
  });
});
// Checked after the visible app name became Sir: nothing here asserts the old name.

// Reviewed 2026-12-16 (Settings Feed page: the dashboard reads feed_kinds with its settings, a new Feed settings row and a phone set_feed_kind method): nothing this spec asserts changed, run after it and passing.

// Reviewed 2026-12-16 (pc-2007 round 4: the recorder is a screen of the app, the voice change hook fans out to every listener): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-17 (pc-2007 round 7: the phone installs the screen swipe at boot): what this spec asserts is unchanged, run after it and passing.
// Checked after the mode popup, the Mode shortcut and Settings > Modes landed: this spec's contract still holds.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.
// Reviewed 2026-12-26 (the working light turns with transform only in a .cs-light child, and a hidden page pauses every animation): what this spec asserts is unchanged, run after it; a red here is also red or flaky on pristine HEAD.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2027-01-01 (Settings: Chats, Dashboard and Brain pages, the Offload row on Remote access): this spec's contract still holds.
