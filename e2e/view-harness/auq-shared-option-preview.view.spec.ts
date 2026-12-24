// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-10 (the question card's Next arrow, footer Next and fullscreen Next work on an unanswered question; only the last position stops them): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// Reviewed 2026-12-08 (new card top: type and name left, number right, progress line, pictures first): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-12-02: a question card that arrives while Joe is typing mounts as its bar (startMinimized) and opens on send, after 10 s of quiet or on a click, and the desktop card covers the composer again; nothing this spec asserts changed, and it passes (run of every dependent spec).
// asserts: src/views/sessions/permission-modal/question-state.ts
// asserts: src/views/sessions/permission-modal/option-previews.ts
import { test, expect, type Page } from "@playwright/test";
import { mountView } from "./harness";

// pc-1787: a `ux` question whose options all carry the one same picture drew it
// once per option (Joe, 2026-11-19). The card now draws it once, as the
// question's own picture, and options whose pictures differ keep their own.
// Drives extractQuestions -> the real renderQuestionUI, in dark and light.

const frag = (label: string) =>
  `<div class="probe" style="padding:10px;background:var(--color-surface);color:var(--color-text)">${label}</div>`;
const SHARED = frag("the screen under discussion");

type RawQuestion = Record<string, unknown>;

const sharedOnOptions: RawQuestion = {
  question: "Is this good?",
  domain: "ux",
  options: [
    { label: "Good", badges: ["recommended"], preview: SHARED },
    { label: "Change something", preview: SHARED },
  ],
};
const sharedAlsoOnQuestion: RawQuestion = { ...sharedOnOptions, preview: SHARED };
const differing: RawQuestion = {
  question: "Which marker?",
  domain: "ux",
  options: [
    { label: "Dot", preview: frag("a dot") },
    { label: "Ring", preview: frag("a ring") },
    { label: "Plain" },
  ],
};

// `raw` = the pre-fix card: the payload handed to the renderer as it arrived.
async function openCard(page: Page, input: RawQuestion, mode: "dark" | "light", raw = false): Promise<void> {
  await mountView(page);
  await page.evaluate(({ m }) => {
    document.documentElement.dataset.theme = m === "light" ? "nord" : "void";
    document.documentElement.dataset.mode = m;
  }, { m: mode });
  await page.evaluate(async ({ input, raw }) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    const qs = raw ? [input] : mod.extractQuestions({ questions: [input] })!;
    mod.renderQuestionUI({
      questions: qs as never,
      submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip",
      onSubmit: () => {},
      onCancel: () => {},
    });
  }, { input, raw });
  await page.locator(".prompt-card").waitFor();
  // Frames fill from srcdoc, so wait until they have laid out before a still.
  await page.waitForTimeout(400);
}

const active = ".prompt-panel.is-active";
const optPics = (page: Page) => page.locator(`${active} .prompt-opt__pic`);
const qPics = (page: Page) => page.locator(`${active} .prompt-qpic`);

async function still(page: Page, name: string): Promise<void> {
  const dir = process.env.UX_OPTIONS_STILLS;
  if (dir) await page.locator(".prompt-card").screenshot({ path: `${dir}/${name}.png` });
}

for (const mode of ["dark", "light"] as const) {
  test.describe(`view-harness / AUQ shared option preview (${mode})`, () => {
    test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1280, height: 1000 }); });

    test("one image on every option is drawn once, as the question's picture", async ({ page }) => {
      await openCard(page, sharedOnOptions, mode);
      await expect(qPics(page)).toHaveCount(1);
      await expect(optPics(page)).toHaveCount(0);
      await expect(page.locator(`${active} .prompt-opt`)).toHaveCount(2);
      await still(page, `after-shared-${mode}`);
    });

    test("the pre-fix card repeats it per option (what the dedupe replaces)", async ({ page }) => {
      await openCard(page, sharedOnOptions, mode, true);
      await expect(optPics(page)).toHaveCount(2);
      await still(page, `before-shared-${mode}`);
    });

    test("an image the question already shows is not drawn again on the options", async ({ page }) => {
      await openCard(page, sharedAlsoOnQuestion, mode);
      await expect(qPics(page)).toHaveCount(1);
      await expect(optPics(page)).toHaveCount(0);
    });

    test("options whose pictures really differ keep their own, the unpictured one stays plain", async ({ page }) => {
      await openCard(page, differing, mode);
      await expect(optPics(page)).toHaveCount(2);
      await expect(qPics(page)).toHaveCount(0);
      await expect(page.locator(`${active} .prompt-opt`)).toHaveCount(3);
      await still(page, `after-differing-${mode}`);
    });

    test("a plain option still picks after the dedupe", async ({ page }) => {
      await openCard(page, sharedOnOptions, mode);
      await page.locator(`${active} .prompt-opt`, { hasText: "Change something" }).click();
      const picked = await page.evaluate(
        () => document.querySelector<HTMLInputElement>(".prompt-panel.is-active .prompt-opt > input:checked")?.dataset.label ?? null,
      );
      expect(picked).toBe("Change something");
    });
  });
}
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-15 (a lone local <img> line in a question's text is drawn as the card's picture, not as the tag): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-22 (option badges show on the picture stage's name line and filmstrip thumbnails, and badge-chips.ts now builds the chips): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
