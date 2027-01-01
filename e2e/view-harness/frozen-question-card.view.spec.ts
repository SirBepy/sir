// asserts: src/views/sessions/chats-by-project-model.ts, src/views/sessions/active-session.ts, src/views/sessions/sessions-helpers.ts, src/views/sessions/permission-modal/resurface.ts
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat as selectChat, chatsLoaded, invokeCalls, capture } from "./harness";

// A chat the daemon froze for sitting idle (`frozen` + `auto_frozen` + `idle_frozen`) can still wait on a question
// card: the idle freeze lets a durable question through (docs/architecture/chat-dashboard.md, "Freezing"). Such a
// chat must still show its question on screen, and `frozen` must never read as "nothing to show". This is the
// successor of the chat-heads spec that pinned it before the heads went (3b1148491).

const PROMPT_ID = "5f0c2b7e-6a41-4d0e-9a52-2d1f3c8e7b10";
const QUESTION = "Ship the footer redesign?";

const FROZEN = sessionInstance({
  session_id: "s1", name: "Footer redesign", frozen: true, auto_frozen: true, idle_frozen: true, awaiting: "question", busy: false,
} as never);

const PENDING = [{
  id: PROMPT_ID,
  event: "question-requested",
  durable: true,
  payload: { id: PROMPT_ID, session_id: "s1", seq: 3, questions: [{ question: QUESTION, options: [{ label: "Yes" }, { label: "No" }] }] },
}];

async function mount(page: Page, sessions: unknown[] = [FROZEN]): Promise<void> {
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: sessions,
      get_active_sessions: sessions,
      list_pending_prompts: PENDING,
      get_session_drafts: {},
      unfreeze_session: null,
      respond_question: false,
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await chatsLoaded(page);
}

test.describe("view-harness / a frozen chat that waits on a question still shows it", () => {
  test("opening an idle-frozen chat shows its open question card, and wakes the chat without a word", async ({ page }) => {
    await mount(page);
    await selectChat(page, "s1");
    await page.locator("#session-pane .session-composer").waitFor();

    await expect(page.locator(".prompt-card")).toHaveCount(1);
    await expect(page.locator(".prompt-card")).toContainText(QUESTION);
    await expect(page.locator(".prompt-collapsed")).toHaveCount(0);
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "unfreeze_session").length).toBe(1);
    expect((await invokeCalls(page)).find((c) => c.cmd === "unfreeze_session")!.args).toMatchObject({ sessionId: "s1" });
    await page.waitForTimeout(400);
    await capture(page, "frozen-question-card");
  });

  test("the Projects card lists a frozen chat that asks as asking, not as nothing", async ({ page }) => {
    await mount(page);
    const slot = await page.evaluate(async () => {
      const { state } = await import("/views/sessions/state.ts");
      const { chatSlotOf } = await import("/views/sessions/chats-by-project-model.ts");
      const s = state.sessions.find((x) => x.session_id === "s1")!;
      return { frozen: s.frozen, idle: s.idle_frozen, slot: chatSlotOf(s, state.sessions) };
    });
    expect(slot).toEqual({ frozen: true, idle: true, slot: "asking" });
  });

  test("a frozen chat with no question lists as nothing, so the asking slot is the question's, not the freeze's", async ({ page }) => {
    const quiet = sessionInstance({ session_id: "s1", name: "Footer redesign", frozen: true, auto_frozen: true, idle_frozen: true, awaiting: null, busy: false } as never);
    await mount(page, [quiet]);
    const slot = await page.evaluate(async () => {
      const { state } = await import("/views/sessions/state.ts");
      const { chatSlotOf } = await import("/views/sessions/chats-by-project-model.ts");
      return chatSlotOf(state.sessions.find((x) => x.session_id === "s1")!, state.sessions);
    });
    expect(slot).toBeNull();
  });
});
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
