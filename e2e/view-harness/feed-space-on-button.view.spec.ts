// asserts: src/shared/chat/composer-stray-input.ts, src/views/sessions/chat-dashboard/feed-card-keys.ts
import { test, expect, type Page } from "@playwright/test";
import { installFeedMarks, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat } from "./harness";

// The composer's stray-input relay types a key that lands on no field into the composer. Space on a
// focused Feed button is that button's own activation: the relay must leave it alone (pc-2055), while a
// letter typed with the same button focused still lands in the composer.

const SESSION = sessionInstance();
const CHANNEL = `chat:${SESSION.session_id}`;
const SEND = "mcp__cc_conductor__send_message";

const HISTORY = [
  { type: "user_message", content: [{ type: "text", text: "is the board id stored per project?" }], timestamp: 0 },
  { type: "tool_use", tool_name: SEND, input: { kind: "answer", verdict: "Yes, per project", text: "Each project keeps its own board id." }, id: "t1", timestamp: 0, parent_tool_use_id: null },
  { type: "tool_result", tool_use_id: "t1", output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];

// has_more draws the fold's Show earlier button.
const CONTEXT = {
  started_by: { role: "user", text: "is the board id stored per project?", at_ms: 0, brief: false },
  earlier: [{ role: "user", text: "Also check how the trackers are set up.", at_ms: 0, brief: false }],
  has_more: true,
};

async function openEarlier(page: Page) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await mountView(page, {
    view: "sessions",
    chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: HISTORY, oldest_seq: 0, newest_seq: HISTORY.length, has_more: false },
    },
  });
  await installFeedMarks(page, { context: CONTEXT });
  await selectChat(page, SESSION.session_id);
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, CHANNEL);
  const r = page.locator("#session-pane .cdash-left .cdash-feed .fd-row", { has: page.locator(".fd-verdict", { hasText: "Yes, per project" }) });
  await r.click();
  await r.locator(".fd-ctx-t").click();
  const more = r.locator(".fd-ctx-in .fd-more");
  await expect(more).toBeVisible();
  await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "feed_context").length).toBe(1);
  await more.focus();
  return { more, composer: page.locator("#session-pane .composer-textarea").first() };
}

test.describe("Space on a focused Feed button", () => {
  test("presses the button and types nothing into the composer", async ({ page }) => {
    const { composer } = await openEarlier(page);
    await expect(composer).toHaveValue("");
    await page.keyboard.press(" ");
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "feed_context").length).toBe(2);
    await expect(composer).toHaveValue("");
  });

  test("a letter typed with the button focused still lands in the composer", async ({ page }) => {
    const { composer } = await openEarlier(page);
    await page.keyboard.press("x");
    await expect(composer).toHaveValue("x");
  });
});
