// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-10 (the question card's Next arrow, footer Next and fullscreen Next work on an unanswered question; only the last position stops them): what this spec asserts is unchanged, and it passes.
// asserts: src/views/sessions/permission-modal-shell.css, src/views/sessions/permission-modal-track.css, src/views/sessions/permission-modal/question-ui-layout.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView } from "./harness";

// A question card taller than its max-height scrolls inside the card body. The last option must be
// reachable (wheel, keyboard focus), end with breathing room above the answer box, and the bottom
// edge fades while more waits below so a half-shown option reads as scrollable instead of sliced
// (Joe, 2026-12-09: "the bottom question is kinda cutoff ugly").

async function open(page: Page, n: number, withPicture = false): Promise<void> {
  await mountView(page);
  await page.evaluate(async ({ count, picture }) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      questions: [{
        question: "Form updated, still **not submitted**:\n\n- one\n- two\n- three\n\nAre these good to leave for you to submit?",
        header: "Check", domain: "tooling",
        preview: picture ? `<div style="padding:60px;background:var(--color-surface);color:var(--color-text)">A preview</div>` : undefined,
        options: Array.from({ length: count }, (_, i) => ({ label: `Option ${i + 1}`, description: "A description long enough to wrap onto a second line on a phone, so each option is a real card." })),
      }],
      submitLabel: "Submit", submitIcon: "ph-paper-plane-right", cancelLabel: "Skip",
      onSubmit: () => {}, onCancel: () => {},
    });
  }, { count: n, picture: withPicture });
  await page.locator(".prompt-card").waitFor();
}

const state = (page: Page) => page.evaluate(() => {
  const body = document.querySelector<HTMLElement>(".prompt-card__body")!;
  const last = [...document.querySelectorAll<HTMLElement>(".prompt-panel.is-active .prompt-opt")].pop()!;
  const b = body.getBoundingClientRect();
  const l = last.getBoundingClientRect();
  return {
    scrolls: body.scrollHeight > body.clientHeight + 1,
    top: body.scrollTop,
    max: body.scrollHeight - body.clientHeight,
    gapBelowLast: Math.round((b.bottom - l.bottom) * 10) / 10,
    fade: getComputedStyle(body).getPropertyValue("--card-fade-b").trim(),
  };
});

// The fade follows the scroll position on the next frame, so wait for it before reading anything else.
async function toBottom(page: Page): Promise<void> {
  await page.evaluate(() => { const b = document.querySelector<HTMLElement>(".prompt-card__body")!; b.scrollTop = b.scrollHeight; });
  await expect.poll(async () => (await state(page)).fade).toBe("0px");
}

for (const [name, size] of [["desktop", { width: 1280, height: 700 }], ["phone", { width: 393, height: 700 }]] as const) {
  test.describe(`${name} card`, () => {
    test.use({ viewport: size });

    for (const n of [2, 6]) {
      test(`${n} options: the last one ends clear of the answer box once scrolled to the end`, async ({ page }) => {
        await open(page, n);
        await toBottom(page);
        const s = await state(page);
        expect(s.gapBelowLast).toBeGreaterThanOrEqual(18);
        expect(s.fade).toBe("0px");
        await capture(page, `last-option-${name}-${n}-end`);
      });
    }

    test("6 options: the card scrolls by wheel, shows a soft bottom edge while more waits, and loses it at the end", async ({ page }) => {
      await open(page, 6);
      const start = await state(page);
      expect(start.scrolls).toBe(true);
      expect(start.top).toBe(0);
      expect(start.fade).toBe("28px");
      await capture(page, `last-option-${name}-6-start`);
      await page.locator(".prompt-card__body").hover();
      await page.mouse.wheel(0, 4000);
      await expect.poll(async () => (await state(page)).top).toBeGreaterThan(0);
      await expect.poll(async () => (await state(page)).fade).toBe("0px");
    });

    test("2 options that fit draw no fade", async ({ page }) => {
      await open(page, 2);
      const s = await state(page);
      expect(s.scrolls).toBe(false);
      expect(s.fade).toBe("0px");
    });

    test("with a picture above: the last option is still reachable with room below it", async ({ page }) => {
      await open(page, 6, true);
      await toBottom(page);
      const s = await state(page);
      expect(s.gapBelowLast).toBeGreaterThanOrEqual(18);
      expect(s.fade).toBe("0px");
    });

    test("keyboard focus on the last option scrolls it into view with room below", async ({ page }) => {
      await open(page, 6);
      await page.locator('.prompt-panel.is-active .prompt-opt:last-child input').focus();
      await expect.poll(async () => (await state(page)).gapBelowLast).toBeGreaterThanOrEqual(16);
    });
  });
}
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-16 (the track height reads the panel's layout height, not a transformed rect): nothing this spec asserts changed, and it passes.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Rechecked 2026-12-18: the fullscreen question page now ends at the desktop rail (permission-modal-shell.css), and this spec's contract still holds.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
