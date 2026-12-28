// asserts: src/views/sessions/permission-modal/badge-chips.ts, src/views/sessions/permission-modal/option-previews.ts, src/views/sessions/permission-modal-badges.css, src/views/sessions/permission-modal-previews.css
// A question whose options are pictures (the stage, any phone or 4+ on desktop) shows
// each option's badges in two places: the same chips beside the name under the big
// picture, and an icon-only mark on its filmstrip thumbnail. An option with no badges,
// and a question stored before badges existed, draw exactly what they drew before.
import { test, expect, type Page } from "@playwright/test";
import { animationsDone, mountView, mountViewPhone } from "./harness";
import type { Question, QuestionOption } from "../../src/views/sessions/permission-modal/types";

const frag = (label: string) =>
  `<div style="padding:10px;background:var(--color-surface);color:var(--color-text)">${label}</div>`;

const OPTIONS: QuestionOption[] = ([
  { label: "A: ask queue + project lines", badges: ["recommended"] },
  { label: "B: one line per project", badges: ["long_term", "short_term"] },
  { label: "C: plain dashboard" },
] satisfies QuestionOption[]).map((o) => ({ ...o, description: `${o.label} desc`, preview: frag(o.label) }));

const QUESTION = { question: "Which layout?", header: "Layout", domain: "ux", options: OPTIONS } satisfies Question;
// The shape stored before badges existed: no `badges` key on any option.
const OLD_SHAPE = {
  question: "Which layout?", header: "Layout", domain: "ux",
  options: OPTIONS.map(({ label, description, preview }) => ({ label, description, preview })),
} satisfies Question;

async function render(page: Page, q: Question) {
  await page.evaluate(async (question) => {
    const mod = await import("/views/sessions/permission-modal/question-ui.ts");
    mod.renderQuestionUI({
      questions: [question],
      submitLabel: "Submit",
      submitIcon: "ph-paper-plane-right",
      cancelLabel: "Skip",
      onSubmit: () => {},
      onCancel: () => {},
    });
  }, q);
  const card = page.locator(".prompt-card");
  await animationsDone(card);
  return card;
}

const stage = (page: Page) => page.locator(".prompt-panel.is-active .prompt-stage");
const shotDir = ".for_bepy/screenshots/_specs";

async function colourOf(page: Page, selector: string, cssVar: string): Promise<[string, string]> {
  return page.locator(selector).first().evaluate((el, v) => {
    const probe = document.createElement("i");
    probe.style.color = `var(${v})`;
    document.body.appendChild(probe);
    const want = getComputedStyle(probe).color;
    probe.remove();
    return [getComputedStyle(el).color, want] as [string, string];
  }, cssVar);
}

test.describe("desktop stage (4 previewed options)", () => {
  const four = { ...QUESTION, options: [...OPTIONS, { label: "D: another", description: "d", preview: frag("D") }] };

  test("the name line wears the shown option's chips and follows hover", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await mountView(page, { invoke: { list_slash_commands: [] } });
    const card = await render(page, four);

    const row = stage(page).locator(".prompt-stage__badges");
    await expect(row.locator(".prompt-badge")).toHaveText(["Recommended"]);
    await expect(row.locator(".prompt-badge--rec")).toHaveCount(1);

    await card.locator(".prompt-opt").nth(1).hover();
    await expect(row.locator(".prompt-badge")).toHaveText(["Long-term best", "Short-term best"]);
    await expect(row.locator(".prompt-badge--long")).toHaveCount(1);
    await expect(row.locator(".prompt-badge--short")).toHaveCount(1);

    // A plain option clears the chips but keeps the row, so the card does not move.
    const before = (await stage(page).boundingBox())!.height;
    await card.locator(".prompt-opt").nth(2).hover();
    await expect(row.locator(".prompt-badge")).toHaveCount(0);
    expect((await stage(page).boundingBox())!.height).toBe(before);
    await card.screenshot({ path: `${shotDir}/auq-stage-badges-desktop.png` });
  });

  test("the old stored shape (no badges field) draws no chip row at all", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await mountView(page, { invoke: { list_slash_commands: [] } });
    await render(page, { ...OLD_SHAPE, options: [...OLD_SHAPE.options, { label: "D", description: "d", preview: frag("D") }] });
    await expect(stage(page)).toBeVisible();
    await expect(page.locator(".prompt-stage__badges")).toHaveCount(0);
    await expect(page.locator(".prompt-stage__marks")).toHaveCount(0);
    await expect(page.locator(".prompt-stage__bar")).not.toHaveClass(/has-badges/);
  });
});

test.describe("phone", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("name line chips and thumbnail marks for one badge, two badges and none", async ({ page }) => {
    await mountViewPhone(page, { invoke: { list_slash_commands: [] } });
    const card = await render(page, QUESTION);
    const s = stage(page);
    const thumbs = s.locator(".prompt-stage__thumb");
    await expect(thumbs).toHaveCount(3);

    // Option A (shown first): one chip on the name line, one mark on its thumbnail.
    await expect(s.locator(".prompt-stage__badges .prompt-badge")).toHaveText(["Recommended"]);
    await expect(thumbs.nth(0).locator(".prompt-mark")).toHaveCount(1);
    await expect(thumbs.nth(0).locator(".prompt-mark")).toHaveAttribute("aria-label", "Recommended");
    await expect(thumbs.nth(0).locator(".prompt-mark")).toHaveAttribute("title", "Recommended");
    await expect(thumbs.nth(0)).toHaveAttribute("aria-label", "Preview A: ask queue + project lines, Recommended");
    await card.screenshot({ path: `${shotDir}/auq-stage-badges-phone-one.png` });

    // Option B by a real tap on its thumbnail: two chips, two marks.
    await thumbs.nth(1).tap();
    await expect(s.locator(".prompt-stage__label")).toHaveText("B: one line per project");
    await expect(s.locator(".prompt-stage__badges .prompt-badge")).toHaveText(["Long-term best", "Short-term best"]);
    const marks = thumbs.nth(1).locator(".prompt-mark");
    await expect(marks).toHaveCount(2);
    await expect(marks.nth(0)).toHaveAttribute("aria-label", "Long-term best");
    await expect(marks.nth(1)).toHaveAttribute("aria-label", "Short-term best");
    await card.screenshot({ path: `${shotDir}/auq-stage-badges-phone-two.png` });

    // Option C: no chips and no marks, and the card keeps its height.
    const before = (await s.boundingBox())!.height;
    await thumbs.nth(2).tap();
    await expect(s.locator(".prompt-stage__label")).toHaveText("C: plain dashboard");
    await expect(s.locator(".prompt-stage__badges .prompt-badge")).toHaveCount(0);
    await expect(thumbs.nth(2).locator(".prompt-mark")).toHaveCount(0);
    expect((await s.boundingBox())!.height).toBe(before);
    await card.screenshot({ path: `${shotDir}/auq-stage-badges-phone-none.png` });
  });

  test("marks keep to the thumbnail's top-left, the name line fits 390 px, colours are the chips'", async ({ page }) => {
    await mountViewPhone(page, { invoke: { list_slash_commands: [] } });
    await render(page, QUESTION);
    const s = stage(page);
    const thumb = s.locator(".prompt-stage__thumb").nth(1);
    const tb = (await thumb.boundingBox())!;
    for (const i of [0, 1]) {
      const mb = (await thumb.locator(".prompt-mark").nth(i).boundingBox())!;
      expect(mb.width).toBeLessThanOrEqual(16);
      // Top-left only: the top-right is the pick's corner, the middle is the picture.
      expect(mb.y + mb.height).toBeLessThan(tb.y + tb.height / 2 + 1);
      expect(mb.x + mb.width).toBeLessThanOrEqual(tb.x + tb.width * 0.6);
    }
    await s.locator(".prompt-stage__thumb").nth(1).tap();
    const bar = (await s.locator(".prompt-stage__bar").boundingBox())!;
    for (const b of await s.locator(".prompt-stage__badges .prompt-badge").all()) {
      const bb = (await b.boundingBox())!;
      expect(bb.x).toBeGreaterThanOrEqual(bar.x);
      expect(bb.x + bb.width).toBeLessThanOrEqual(bar.x + bar.width);
    }
    // One colour language: a mark takes the same token as its chip.
    const [markLong, wantLong] = await colourOf(page, ".prompt-stage__thumb .prompt-mark--long", "--color-success");
    expect(markLong).toBe(wantLong);
    const [chipShort, wantShort] = await colourOf(page, ".prompt-stage__badges .prompt-badge--short", "--color-info");
    expect(chipShort).toBe(wantShort);
  });

  test("the old stored shape draws no chip row and no marks", async ({ page }) => {
    await mountViewPhone(page, { invoke: { list_slash_commands: [] } });
    const card = await render(page, OLD_SHAPE);
    await expect(stage(page).locator(".prompt-stage__thumb")).toHaveCount(3);
    await expect(page.locator(".prompt-stage__badges, .prompt-stage__marks, .prompt-mark")).toHaveCount(0);
    await expect(stage(page).locator(".prompt-stage__thumb").nth(0)).toHaveAttribute("aria-label", "Preview A: ask queue + project lines");
    await card.screenshot({ path: `${shotDir}/auq-stage-badges-phone-old.png` });
  });
});
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-28 (the question card's head is the asking chat's project icon with its chat type on the corner, then the card's title or the chat's name; it stays beside the askers picker): run after the change and it passes.
