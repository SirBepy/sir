// asserts: src/views/sessions/permission-modal/question-ui-layout.ts, src/views/sessions/permission-modal-shell.css, src/views/sessions/permission-modal-track.css
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled } from "./harness";

// Joe, 2026-12-16: "we STILL have this weird unnecessary cutoff on the bottom": the last option
// sliced by a hard edge with its bottom border missing, a dead band under it, and no sign the
// list scrolls. A card restored from its minimized bar rises with scale(0.97) at its first frame,
// and the track viewport (overflow:clip) was pinned to the panel's getBoundingClientRect height,
// which that scale shrank by 3%. Nothing resizes afterwards, so the clip stayed ~12px short.

const PHONE = { width: 390, height: 844 };

async function open(page: Page, n: number, withPicture: boolean): Promise<void> {
  await page.evaluate(async ({ count, picture }) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      questions: [{
        question: "Where is the repo?",
        header: "Repo", domain: "tooling",
        preview: picture ? `<div style="padding:60px;background:var(--color-surface);color:var(--color-text)">A preview</div>` : undefined,
        options: Array.from({ length: count }, (_, i) => ({ label: `Option ${i + 1}`, description: "A clone already exists somewhere on this Mac. Reply with its absolute path." })),
      }],
      submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip",
      onSubmit: () => {}, onCancel: () => {},
    });
  }, { count: n, picture: withPicture });
  await page.locator(".prompt-card").waitFor();
}

/** Down to the bar and back up: the card's restore animation is the one that scales. */
async function minimizeAndRestore(page: Page): Promise<void> {
  await page.locator('[data-act="minimize"]').click();
  await page.locator(".prompt-collapsed").waitFor();
  await page.waitForTimeout(400);
  await page.locator(".prompt-collapsed").click();
  await page.locator(".prompt-card").waitFor();
  // Past the 0.28s rise, so a height read now is a settled one.
  await page.waitForTimeout(700);
}

const clip = (page: Page) => page.evaluate(() => {
  const body = document.querySelector<HTMLElement>(".prompt-card__body")!;
  body.scrollTop = body.scrollHeight;
  const vp = document.querySelector<HTMLElement>(".prompt-track-viewport")!;
  const panel = document.querySelector<HTMLElement>(".prompt-panel.is-active")!;
  const last = [...panel.querySelectorAll<HTMLElement>(".prompt-opt")].pop()!;
  return {
    pinned: parseFloat((document.querySelector<HTMLElement>(".prompt-track")!).style.height),
    layout: parseFloat(getComputedStyle(panel).height),
    // How far the last option's bottom edge (its border) sits past the clip; > 0 means sliced.
    pastClip: Math.round((last.getBoundingClientRect().bottom - vp.getBoundingClientRect().bottom) * 10) / 10,
  };
});

for (const n of [3, 6]) {
  for (const withPicture of [false, true]) {
    const what = `${n} options${withPicture ? " with a preview" : ""}`;

    test.describe(`desktop: ${what}`, () => {
      test.use({ viewport: { width: 1000, height: 760 } });

      test("a card restored from its bar still shows the whole last option", async ({ page }) => {
        await mountView(page);
        await open(page, n, withPicture);
        await minimizeAndRestore(page);
        const s = await clip(page);
        await capture(page, `restored-card-desktop-${n}${withPicture ? "-pic" : ""}`);
        expect(s.pinned).toBeGreaterThanOrEqual(s.layout - 0.5);
        expect(s.pastClip).toBeLessThanOrEqual(0.5);
      });
    });

    // The phone's fullscreen card runs no rise animation (permission-modal-shell.css), so the
    // scale never reached it; this holds it to the same rule so a later transform cannot either.
    test.describe(`phone: ${what}`, () => {
      test.use({ hasTouch: true, viewport: PHONE });

      test("a card restored from its bar still shows the whole last option", async ({ page }) => {
        await page.setViewportSize(PHONE);
        const SESSION = sessionInstance();
        await mountViewPhone(page, {
          view: "sessions",
          invoke: { ...SESSIONS_BASE_INVOKE, list_instances: [SESSION], get_active_sessions: [SESSION] },
        });
        await page.locator(`#sessions-list li[data-session-id="${SESSION.session_id}"]`).click();
        await waitForPaneSettled(page);
        await open(page, n, withPicture);
        await minimizeAndRestore(page);
        const s = await clip(page);
        await capture(page, `restored-card-phone-${n}${withPicture ? "-pic" : ""}`);
        expect(s.pinned).toBeGreaterThanOrEqual(s.layout - 0.5);
        expect(s.pastClip).toBeLessThanOrEqual(0.5);
      });
    });
  }
}
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Rechecked 2026-12-18: the fullscreen question page now ends at the desktop rail (permission-modal-shell.css), and this spec's contract still holds.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
