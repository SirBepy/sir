// Reviewed 2026-12-21 (a question card with no page tile gets an Open preview button in its header when the chat has a page): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-09 (question card: the body fades its bottom edge while it scrolls and keeps 20px under the last option; the final-stamp chip strip is switched off): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// Reviewed 2026-12-08 (new card top: type and name left, number right, progress line, pictures first): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04: a card header's asker is now the chat name alone, with the chat card on hover (from-hover.ts); nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-19: a question card pick now carries the card body's scrollTop across its rebuild (question-ui-render.ts); nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-15: the question card gained an `ordered` question type (tap options in sequence to number them); nothing this spec asserts changed, and it passes (full run of the dependent specs).
// Reviewed 2026-11-12: the card header's asker chip became an avatar for a sub and a "Main chat" chip for a main chat (C5, asker-face.ts); this spec's contract is unchanged and it passes.
// Reviewed 2026-11-10 (question-card-ask): the Ask panel and its strip/dial entries are gone, a question card's Ask (shown only in Dashboard view) minimizes the card and opens a thread in the Answers card, and the thread classes moved from ask-* to ax-*; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-05: quiet daemon cards (a checkup yields, no dot), the mode-set nudge, the draft header dressing, the statusbar model sync and the sub-aware /close chip touch permission-modal and the sessions chrome; this spec's contract is unchanged and it passes.
// Reviewed 2026-11-05: permission-modal/gating.ts and index.ts gained hydrateSubchatsOn/isSubchatsOn/setSubchatsOn (the Use subchats toggle's in-memory state, hydrated at install time) - additive; the harness's unmocked list_subchats_on rejection is caught inside the hydrate, no change to this spec's contract.
// asserts: src/views/sessions/permission-modal-shell.css, src/views/sessions/permission-modal-question.css, src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/permission-modal/question-ui-answer-bar.ts
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";
import { shotDir } from "./shot-dir";

// Joe, 2026-11-03: an open question card replaces the chat input (one text box
// on screen; minimize to reach the chat's own), pasted images sit above the
// card's answer box instead of under the options, and minimize plays an exit.
// Mounts the real sessions view at a desktop width, so the card lands in
// --composer mode.

const DESKTOP = { width: 1280, height: 800 };
const SHOTS = shotDir();
const SESSION = sessionInstance();

const QUESTIONS = [{
  question: "Which approach fits the migration best?",
  header: "Approach",
  domain: "arch",
  options: [
    { label: "Big bang", description: "Cut over in one release." },
    { label: "Incremental", description: "Move one module at a time behind a flag." },
    { label: "Strangler", description: "Route new traffic to the new path." },
  ],
}];

async function mountDesktopSession(page: Page): Promise<void> {
  await page.setViewportSize(DESKTOP);
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
}

async function openCard(page: Page): Promise<void> {
  await page.evaluate(async (q) => {
    const qm = await import("/views/sessions/permission-modal/index.ts");
    qm.handleQuestionRequested({ id: "q-1", session_id: "s1", questions: q as never });
  }, QUESTIONS);
  await page.locator(".prompt-card").waitFor();
  await page.waitForTimeout(400);
}

test.describe("view-harness / question card covers the chat input", () => {
  test("open card sits over the composer and hides it; minimize reveals it again", async ({ page }) => {
    await mountDesktopSession(page);
    await openCard(page);

    const composer = page.locator("#session-pane .session-composer");
    const card = page.locator(".prompt-card");
    const composerBox = (await composer.boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(cardBox.y).toBeLessThan(composerBox.y);
    expect(cardBox.y + cardBox.height).toBeGreaterThanOrEqual(composerBox.y + composerBox.height - 1);
    await expect(composer.locator(".composer-textarea:not(#prompt-card-host *)")).toBeHidden();
    await page.screenshot({ path: `${SHOTS}/auq-covers-composer-open.png` });

    await card.locator('[data-act="minimize"]').click();
    await expect(page.locator(".prompt-card--leaving")).toHaveCount(1);
    const bar = page.locator(".prompt-collapsed");
    await expect(bar).toBeVisible();
    await page.waitForTimeout(400);
    await expect(composer.locator(".composer-textarea:not(#prompt-card-host *)")).toBeVisible();
    const barBox = (await bar.boundingBox())!;
    const composerAfter = (await composer.boundingBox())!;
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(composerAfter.y + 1);
    await page.screenshot({ path: `${SHOTS}/auq-covers-composer-minimized.png` });
  });

  test("a pasted image shows above the answer box without scrolling", async ({ page }) => {
    await mountDesktopSession(page);
    await openCard(page);

    await page.evaluate(() => {
      const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
      const file = new File([png], "paste.png", { type: "image/png" });
      const evt = new Event("paste", { bubbles: true, cancelable: true });
      Object.defineProperty(evt, "clipboardData", {
        value: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }], getData: () => "" },
      });
      document.querySelector(".prompt-q__other-input")!.dispatchEvent(evt);
    });

    const thumb = page.locator(".prompt-card__answer-bar .prompt-attachments img");
    await expect(thumb).toBeVisible();
    // The box's height follows its content over ~200 ms (composer-field.ts trackHeight) and the bar grows upward from
    // the bottom, so two bounding boxes read mid-motion disagree: measure once it has settled.
    await page.waitForFunction(() => document.querySelector(".prompt-card__answer-bar .composer-input-wrap")?.getAnimations().length === 0);
    const thumbBox = (await thumb.boundingBox())!;
    const fieldBox = (await page.locator(".prompt-q__other-input").boundingBox())!;
    expect(thumbBox.y + thumbBox.height).toBeLessThanOrEqual(fieldBox.y);
    await page.locator(".prompt-card").screenshot({ path: `${SHOTS}/auq-covers-composer-image.png` });
  });
});
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Rechecked 2026-12-18: the fullscreen question page now ends at the desktop rail (permission-modal-shell.css), and this spec's contract still holds.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
