// Reviewed 2027-01-01 (Joe's own todos panel, its dashboard card and its tool are removed): what this spec asserts is unchanged, run after it and passing.
// asserts: src/views/sessions/chat-dashboard/feed-yesno.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card-clearing.ts
// asserts: src/views/sessions/chat-dashboard/tiny-source.ts, src/shared/chat/dashboard/tiny-model.ts, src/shared/chat/dashboard/jarvis-feed.ts, src/shared/chat/dashboard/feed-model.ts, src/shared/http-transport.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Another project's open question card, on Jarvis's Feed, carries its options as buttons: one tap answers it in place
// (held for the undo window, then sent to the asking chat as the ordinary question card's answer). A multi-select and a
// question with pictures keep Reply, which brings the real card up; permission and secret cards: jarvis-feed-permission-secret-pick.

const ASKER = "cc3";
const QUESTION = "Which look for the Projects card?";
const OPTIONS = ["P1 seven slots", "P2 status circles", "P3 work bars"];

const PENDING = [{
  id: "q1", event: "question-requested", ts: 0, durable: true,
  payload: { id: "q1", session_id: ASKER, seq: 1, questions: [{ question: QUESTION, options: OPTIONS.map((label) => ({ label })) }] },
}];

const invoke = {
  list_pending_prompts: PENDING, respond_question: true, send_message: null,
  get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null }, confirm_question_rendered: null,
};
const item = (page: Page) => page.locator('#session-pane [data-fd-item="ask:cc3/q1"]');
const calls = async (page: Page, cmd: string) => (await invokeCalls(page)).filter((c) => c.cmd === cmd).map((c) => c.args as Record<string, unknown>);

/** The phone is given the prompt after its tabs were switched: the asking chat's own question card rises over the tabs with it, so a
 *  finger could not reach them any more. The phone's poll (3.5 s) picks it up. `respond_question` is recorded on the phone through
 *  its rpc route, as the desktop's mock records its invokes. */
async function open(page: Page, viewport: "desktop" | "phone"): Promise<Record<string, unknown>[]> {
  const sent: Record<string, unknown>[] = [];
  if (viewport === "desktop") {
    await openJarvis(page, viewport, { inChats: true, invoke });
    return sent;
  }
  await openJarvis(page, viewport, { inChats: true, invoke: { ...invoke, list_pending_prompts: [] } });
  await page.locator('.cdp-tab[data-key="feed"]').tap();
  await page.route("**/api/rpc", async (route) => {
    const body = route.request().postDataJSON() as { method?: string; params?: Record<string, unknown> } | null;
    if (body?.method === "respond_question") sent.push(body.params ?? {});
    if (body?.method === "list_pending_prompts") await route.fulfill({ json: PENDING });
    else await route.fallback();
  });
  return sent;
}

for (const viewport of ["desktop", "phone"] as const) {
  test.describe(`Jarvis Feed question card on a ${viewport}`, () => {
    test.use(viewport === "phone" ? { hasTouch: true, isMobile: true } : {});

    test("the options are buttons on the card, beside Reply, and the card fits", async ({ page }) => {
      await open(page, viewport);
      const c = item(page);
      await c.waitFor();
      await expect(c.locator(".fd-yn-b")).toHaveText(OPTIONS);
      await expect(c.locator(".fd-acts .fd-reply")).toHaveCount(1);
      expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      const box = (await c.boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      // A permission card of another project the daemon listed no prompt for stays a plain card: no answer buttons.
      await expect(page.locator('#session-pane [data-fd-item="ask:rg1/q2"] .fd-yn-b')).toHaveCount(0);
      // The phone's picture would show the asking chat's own card over the Feed, not this one.
      if (viewport === "desktop") await capture(page.locator('#session-pane [data-zone="feed"]').first(), "jarvis-feed-question-pick-desktop");
    });

    test("a press leaves the card at once, Ctrl+Z inside the undo window brings it back with nothing sent", async ({ page }) => {
      test.skip(viewport === "phone", "a phone has no keyboard: its toast's Undo takes the same step");
      await open(page, viewport);
      await item(page).locator(".fd-yn-b", { hasText: OPTIONS[1]! }).click();
      await expect(item(page)).toHaveCount(0);
      await page.keyboard.press("Control+z");
      await expect(item(page).locator(".fd-yn-b")).toHaveText(OPTIONS);
      await page.waitForTimeout(7000);
      expect(await calls(page, "respond_question")).toHaveLength(0);
    });

    test("an option left alone is sent to the asking chat as the question's answer after the undo window, and the card stays gone", async ({ page }) => {
      const sent = await open(page, viewport);
      const option = item(page).locator(".fd-yn-b", { hasText: OPTIONS[2]! });
      // On the phone the asking chat's own question card is up over the lower Feed, where the real card's option sits above this
      // one: the click goes to the button itself, which is what this case drives.
      if (viewport === "phone") await option.dispatchEvent("click");
      else await option.click();
      await expect(item(page)).toHaveCount(0);
      const answers = async () => (viewport === "phone" ? sent : await calls(page, "respond_question"));
      await expect.poll(async () => (await answers()).length, { timeout: 14000 }).toBe(1);
      // The phone's transport names the same fields for the daemon (http-transport.ts `respond_question`).
      expect((await answers())[0]).toMatchObject(viewport === "phone"
        ? { request_id: "q1", session_id: ASKER, answers: { [QUESTION]: OPTIONS[2] }, skipped: false }
        : { id: "q1", sessionId: ASKER, answers: { [QUESTION]: OPTIONS[2] }, skipped: false });
      // The queue still lists the ask until the daemon refreshes it: the answered card must not flash back.
      await page.waitForTimeout(1500);
      await expect(item(page)).toHaveCount(0);
    });
  });
}
// Reviewed 2026-12-30 (a draft a Jarvis sub wrote in another project reaches the Jarvis Feed, and a sub's turnless finish joins its draft as one card; dashboard-feed.ts joinSub, jarvis-feed.ts jarvisAskCandidates): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2027-01-01 (the Autopilot picks card, its settings row and its phone count are removed): nothing this spec asserts involves that card.
// Reviewed with the phone settings writes (setting-write.ts): this spec's contract still holds.
