// asserts: src/views/sessions/chat-dashboard/feed-yesno.ts, src/views/sessions/chat-dashboard/feed-yesno.css, src/views/sessions/chat-dashboard/feed-card.ts, src/views/sessions/chat-dashboard/feed-card-clearing.ts
// asserts: src/views/sessions/chat-dashboard/tiny-source.ts, src/shared/chat/dashboard/tiny-model.ts, src/shared/chat/dashboard/jarvis-feed.ts, src/shared/chat/dashboard/feed-model.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls } from "./harness";
import { openJarvis } from "./visual-review-scenes";

// Another project's permission card on Jarvis's Feed is Allow and Deny under its whole tool input; its secret card is a masked
// field with Save and Cancel, on the desktop only (the daemon takes a secret from the desktop pipe alone).

const NOW = Date.now();
const ask = (id: string, kind: string, title: string, rank: number) => ({
  id: `rg1/${id}`, chat_id: "rg1", project_id: "p-rodge", kind, title, text: "", age_ms: 60_000, rank, topic: id, at_ms: NOW - 60_000,
  writer: "rg1", source: { source: "card", id }, rank_reason: "ask", focus: null,
});
const INPUT = { command: "pnpm run triage-import --mail 14", description: "Write 14 mail ids to the vault" };

const PENDING = [
  { id: "q2", event: "permission-requested", ts: 0, durable: true, payload: { id: "q2", session_id: "rg1", seq: 1, tool_name: "Bash", input: INPUT } },
  { id: "s1", event: "secret-requested", ts: 0, durable: true, payload: { id: "s1", session_id: "rg1", label: "Mail token", file: "C:/rodge/.env", key: "MAIL_TOKEN" } },
];

const invoke = {
  attention_queue: { items: [ask("q2", "permission", "Permission: Bash", 1), ask("s1", "secret", "Secret: Mail token", 2)] },
  list_pending_prompts: PENDING, respond_permission: true, respond_secret: true, send_message: null,
  get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null }, confirm_question_rendered: null,
};
const item = (page: Page, id: string) => page.locator(`#session-pane [data-fd-item="ask:rg1/${id}"]`);
const calls = async (page: Page, cmd: string) => (await invokeCalls(page)).filter((c) => c.cmd === cmd).map((c) => c.args as Record<string, unknown>);

/** The phone is handed the prompts after its tabs were switched, as in jarvis-feed-question-pick: its poll (3.5 s) picks them up. */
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
    if (body?.method === "respond_permission") sent.push(body.params ?? {});
    if (body?.method === "list_pending_prompts") await route.fulfill({ json: PENDING });
    else await route.fallback();
  });
  return sent;
}

for (const viewport of ["desktop", "phone"] as const) {
  test.describe(`Jarvis Feed permission and secret cards on a ${viewport}`, () => {
    test.use(viewport === "phone" ? { hasTouch: true, isMobile: true } : {});

    test("the permission shows its input and Allow and Deny; the secret is a masked field on the desktop only, and both fit", async ({ page }) => {
      await open(page, viewport);
      const perm = item(page, "q2");
      await perm.waitFor();
      await expect(perm.locator(".fd-yn-facts")).toContainText("pnpm run triage-import --mail 14");
      await expect(perm.locator(".fd-yn-b")).toHaveText(["Allow", "Deny"]);
      const sec = item(page, "s1");
      await sec.waitFor();
      await expect(sec.locator(".fd-yn-facts")).toContainText("MAIL_TOKEN");
      // The model-written label is never drawn inside the strip.
      await expect(sec.locator(".fd-yn-facts")).not.toContainText("Mail token");
      if (viewport === "desktop") {
        await expect(sec.locator("input.fd-secret-in")).toHaveAttribute("type", "password");
        await expect(sec.locator('[data-act="fd-secret-save"]')).toBeDisabled();
      } else {
        await expect(sec.locator("input, .fd-yn-b")).toHaveCount(0);
        await expect(sec.locator(".fd-yn-note")).toContainText("desktop");
      }
      for (const c of [perm, sec]) {
        expect(await c.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
        const box = (await c.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
      }
      if (viewport === "desktop") await capture(page.locator('#session-pane [data-zone="feed"]').first(), "jarvis-feed-permission-secret-pick-desktop");
    });

    test("Allow leaves the card at once and, after the undo window, answers the permission with the input it showed", async ({ page }) => {
      const sent = await open(page, viewport);
      const allow = item(page, "q2").locator(".fd-yn-b", { hasText: "Allow" });
      if (viewport === "phone") await allow.dispatchEvent("click");
      else await allow.click();
      await expect(item(page, "q2")).toHaveCount(0);
      const answers = async () => (viewport === "phone" ? sent : await calls(page, "respond_permission"));
      await expect.poll(async () => (await answers()).length, { timeout: 14000 }).toBe(1);
      expect((await answers())[0]).toMatchObject(viewport === "phone"
        ? { request_id: "q2", session_id: "rg1", allow: true, updated_input: INPUT }
        : { id: "q2", sessionId: "rg1", behavior: "allow", updatedInput: INPUT });
      await page.waitForTimeout(1500);
      await expect(item(page, "q2")).toHaveCount(0);
    });

    test("a secret typed on the desktop is saved at once through respond_secret and the field is empty before the card goes", async ({ page }) => {
      test.skip(viewport === "phone", "a phone cannot submit a secret");
      await open(page, viewport);
      const sec = item(page, "s1");
      const field = sec.locator("input.fd-secret-in");
      await field.fill("hunter2");
      await expect(sec.locator('[data-act="fd-secret-save"]')).toBeEnabled();
      await field.press("Enter");
      await expect.poll(async () => (await calls(page, "respond_secret")).length).toBe(1);
      expect((await calls(page, "respond_secret"))[0]).toEqual({ requestId: "s1", value: "hunter2", cancelled: false });
      await expect(item(page, "s1")).toHaveCount(0);
    });

    test("Cancel on a secret sends the daemon's cancel with no value", async ({ page }) => {
      test.skip(viewport === "phone", "a phone cannot submit a secret");
      await open(page, viewport);
      await item(page, "s1").locator('[data-act="fd-secret-cancel"]').click();
      await expect.poll(async () => (await calls(page, "respond_secret")).length).toBe(1);
      expect((await calls(page, "respond_secret"))[0]).toEqual({ requestId: "s1", value: null, cancelled: true });
    });
  });
}
