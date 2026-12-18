// asserts: src/shared/chat/dashboard/dashboard-feed.ts, src/shared/chat/dashboard/topic-keys.ts, src/shared/chat/chat-draft-card.ts, src/views/sessions/chat-dashboard/feed-html.ts, src/views/sessions/chat-dashboard/feed-card-anatomy.ts
import { test, expect, type Page } from "@playwright/test";
import { animationsDone, capture, installFeedMarks, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// One card per draft (docs/design/feed-draft-one-card/, variant B): the note a chat sends in the same turn as its
// write_draft is the draft card's "1 update", not a card of its own. The link is the turn the daemon stamped on both
// (the send reply's `turn`, the draft's `turn`). The OLD shape (no turn on either) still draws two cards.

const DRAFT_TOOL = "mcp__cc_conductor__write_draft";
const SEND_TOOL = "mcp__cc_conductor__send_message";
const STATUS_TOOL = "mcp__cc_conductor__report_turn_status";
const NOTE = "Draft for Tena is ready: it answers her question about the Revenue and Funnel design nudge.";

const draftOf = (session: string, turn: number | undefined) => ({
  id: "t1", topic: "Reply to Tena", brief: "", receipts: [], state: "needs-you", origin_session_id: session, origin_label: "",
  created_at: "", updated_at: "2026-12-18T09:00:00Z", seen_by_origin: true, ...(turn === undefined ? {} : { turn }),
  variants: [{
    recipient: "Tena Golem", handle_n: 1, current: 1, person: null, platform: "Slack", sent: false, target: null, person_name: "Tena Golem",
    versions: [{ n: 1, body: "Hi Tena, thanks for the nudge. The Revenue and Funnel design is in review and I will post the link in the thread today.", author: "ai", note: "First wording", created_at: "" }],
  }],
});

const user = (text: string) => ({ type: "user_message", content: [{ type: "text", text }], timestamp: 0 });
const use = (tool: string, input: Record<string, unknown>, id: string) => ({ type: "tool_use", tool_name: tool, input, id, timestamp: 0, parent_tool_use_id: null });
const res = (id: string, out: unknown) => ({ type: "tool_result", tool_use_id: id, output: { type: "text", text: JSON.stringify(out) }, is_error: false, timestamp: 0 });

/** One turn: the note first, then the draft, then the turn's end. `noteTurn` and `draftTurn` are what the daemon stamped. */
function history(session: string, noteTurn: number | undefined, draftTurn: number | undefined) {
  const draft = draftOf(session, draftTurn);
  return [
    user("answer tena about the nudge"),
    use(SEND_TOOL, { kind: "answer", verdict: "Draft ready", text: NOTE }, "s1"),
    res("s1", noteTurn === undefined ? { ok: true, message: 1 } : { ok: true, message: 1, turn: noteTurn }),
    use(DRAFT_TOOL, { action: "add", topic: "Reply to Tena", recipient: "Tena Golem", body: "Hi Tena" }, "w1"),
    res("w1", { ok: true, draft }),
    use(STATUS_TOOL, { status: "done" }, "st1"),
    res("st1", { ok: true }),
  ];
}

const feed = (page: Page) => page.locator("#session-pane .cdash-left .cdash-feed");
const rows = (page: Page) => feed(page).locator(".fd-row");

const DESKTOP = sessionInstance();
async function openDesktop(page: Page, noteTurn: number | undefined, draftTurn: number | undefined): Promise<void> {
  const events = history(DESKTOP.session_id, noteTurn, draftTurn);
  await mountView(page, {
    view: "sessions", chatView: "dashboard",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      get_settings: { theme: "void", chatView: "dashboard" },
      list_instances: [DESKTOP], get_active_sessions: [DESKTOP],
      load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
      ask_list_threads: [], list_previews: [],
      list_message_drafts: { drafts: [draftOf(DESKTOP.session_id, draftTurn)] },
    },
  });
  await installFeedMarks(page);
  await page.locator(`#sessions-list li[data-session-id="${DESKTOP.session_id}"]`).click();
  await page.waitForFunction((name) => {
    const w = window as unknown as { __ccListeners?: Map<string, Set<unknown>> };
    return (w.__ccListeners?.get(name)?.size ?? 0) > 0;
  }, `chat:${DESKTOP.session_id}`);
}

test.describe("Feed: a draft and its note are one card, on a desktop", () => {
  test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1280, height: 860 }); });

  test("the note sent in the same turn sits in the draft card's one update, closed, and opens on a click", async ({ page }) => {
    await openDesktop(page, 4, 4);
    await expect(rows(page)).toHaveCount(1);
    const card = rows(page).first();
    await expect(card).toHaveAttribute("data-kind", "draft");
    // The draft leads: its own topic and wording, the note is not drawn until the fold opens.
    await expect(card.locator(".fd-verdict")).toHaveText("Reply to Tena");
    await expect(card.locator(".fd-upd-t")).toHaveText("1 update");
    await expect(card.locator(".fd-upd")).not.toHaveClass(/is-open/);
    await expect(card).not.toContainText(NOTE);
    await capture(card, "feed-draft-one-card-closed-desktop");
    await card.locator(".fd-upd-t").click();
    await expect(card.locator(".fd-upd")).toHaveClass(/is-open/);
    await animationsDone(card.locator(".fd-upd"));
    await expect(card.locator(".fd-upd-in")).toContainText(NOTE);
    await capture(card, "feed-draft-one-card-open-desktop");
  });

  test("a note and a draft with no turn (the old shape) are two cards as before", async ({ page }) => {
    await openDesktop(page, undefined, undefined);
    await expect(rows(page)).toHaveCount(2);
    await expect(feed(page).locator(".fd-row[data-kind='draft']")).toHaveCount(1);
    await expect(feed(page).locator(".fd-upd-t")).toHaveCount(0);
  });

  test("a note of another turn stays its own card beside the draft", async ({ page }) => {
    await openDesktop(page, 3, 4);
    await expect(rows(page)).toHaveCount(2);
  });
});

test.describe("Feed: a draft and its note are one card, on a phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  const MAIN = sessionInstance({ session_id: "main", name: "Conductor", pid: 201, cwd: "C:/Projects/conductor", project_id: "p-cc" });

  test("a finger opens the one update under the draft and the card fits", async ({ page }) => {
    const events = history("main", 4, 4);
    await mountViewPhone(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [MAIN], get_active_sessions: [MAIN],
        list_subchats_on: ["main"], list_session_characters: {}, get_project_icon: null, get_project_tech: null,
        answers_state: { read: {}, threads: {}, questions: [], dismissed: {}, restored: {} },
        load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
        list_message_drafts: { drafts: [draftOf("main", 4)] },
      },
    });
    await page.locator('#sessions-list li[data-session-id="main"]').first().tap();
    await page.locator("#session-pane .session-composer").waitFor();
    await expect(rows(page)).toHaveCount(1);
    const card = rows(page).first();
    await expect(card).toHaveAttribute("data-kind", "draft");
    const fold = card.locator(".fd-upd-t");
    await expect(fold).toHaveText("1 update");
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
    await capture(card, "feed-draft-one-card-closed-phone");
    await fold.tap();
    await expect(card.locator(".fd-upd")).toHaveClass(/is-open/);
    await animationsDone(card.locator(".fd-upd"));
    await expect(card.locator(".fd-upd-in")).toContainText(NOTE);
    expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await capture(card, "feed-draft-one-card-open-phone");
  });
});
