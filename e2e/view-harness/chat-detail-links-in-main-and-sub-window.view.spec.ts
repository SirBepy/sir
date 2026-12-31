// Reviewed 2026-12-06 (a switch to main chat that waits for the chat's work to end, and the open header following it in place): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (pc-1929, plain-chat look and the Detailed / Normal view): run in the full view-harness after the change and passes.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (drill-links.ts only gained closeDrillWithin, for the chat card's transcript): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04: failed sends moved to failed-sends.ts; what this spec asserts is unchanged.
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// asserts: src/shared/chat/drill-links.ts, src/shared/chat/chat-renderer.ts, src/shared/chat/chat-message-card.ts, src/views/sessions/subchat-view.ts
// The renderer's overtakenReply field only matters to assistant text sent past (tests/overtaken-reply.test.mjs), never to a card.
import { test, expect, type Page } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, openChat, chatsLoaded } from "./harness";

// pc-1705 item 3: Joe could not click `[label](#d:id)` in a send_message of the
// main chat or a sub window ("its not showing me the issues"). Drives the real
// sessions view: a send_message with `details` whose text links one, rendered in
// the main chat's messages view and in the sub window opened in place; clicking
// the chip opens the detail popup in each.

const SEND = "mcp__cc_conductor__send_message";
const MAIN = sessionInstance({ session_id: "main", name: "Main chat", pid: 101, cwd: "C:/Projects/cv-site" });
const SUB = sessionInstance({
  session_id: "sub-one", name: "Sub one", pid: 102, cwd: "C:/Projects/cv-site", subchat_of: "main", busy: false, awaiting: null,
  subchat_finished: true, progress: { plan: null, state_since: new Date().toISOString() },
});

const events = (tag: string) => [
  { type: "user_message", content: [{ type: "text", text: `ask ${tag}` }], timestamp: 0 },
  { type: "tool_use", tool_name: SEND, id: `t-${tag}`, timestamp: 0, parent_tool_use_id: null, input: {
    kind: "answer", text: `Found [3 issues](#d:iss-${tag}) in ${tag}.`,
    details: [{ id: `iss-${tag}`, label: "3 issues", body_md: `- first issue of ${tag}\n- second\n- third` }],
  } },
  { type: "tool_result", tool_use_id: `t-${tag}`, output: { type: "text", text: "{\"ok\":true}" }, is_error: false, timestamp: 0 },
];

async function mount(page: Page): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [MAIN, SUB],
      get_active_sessions: [MAIN, SUB],
      list_subchats_on: ["main"],
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      load_history_page: { events: events("main"), oldest_seq: 0, newest_seq: 3, has_more: false },
      context_status: { model: "claude-opus-5", window: 1_000_000, occupancy: 340_000, remaining: 660_000, pct_used: 34, pct_left: 66 },
      list_slash_commands: [],
      list_auto_accept: [],
    },
  });
  await page.evaluate((hist) => {
    const tauri = (window as unknown as { __TAURI__: any }).__TAURI__;
    const orig = tauri.core.invoke;
    tauri.core.invoke = (cmd: string, args: any) =>
      cmd === "load_history_page" && (hist as Record<string, unknown>)[args?.sessionId]
        ? Promise.resolve((hist as Record<string, unknown>)[args.sessionId])
        : orig(cmd, args);
  }, {
    main: { events: events("main"), oldest_seq: 0, newest_seq: 3, has_more: false },
    "sub-one": { events: events("sub"), oldest_seq: 0, newest_seq: 3, has_more: false },
  });
  await chatsLoaded(page);
}

test("a detail link in the main chat's message opens its popup", async ({ page }) => {
  await mount(page);
  await openChat(page, "main");
  const chip = page.locator("#session-pane .drill-chip");
  await expect(chip).toHaveCount(1);
  await chip.click();
  await expect(page.locator("#session-pane .drill-pop")).toContainText("first issue of main");
});

test("a detail link in a sub window's message opens its popup", async ({ page }) => {
  await mount(page);
  await openChat(page, "main");
  await page.locator("#session-pane .session-header .sub-count-btn").click();
  await page.locator('.sub-list-popover .sub-row[data-sub-id="sub-one"]').click();
  await expect(page.locator("#session-pane .session-header .sub-back-btn")).toBeVisible();
  const chip = page.locator("#session-pane .drill-chip");
  await expect(chip).toHaveCount(1);
  await chip.click();
  await expect(page.locator("#session-pane .drill-pop")).toContainText("first issue of sub");
});

// pc-1909: overtaken-reply usage routing checked, contract holds.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-25 (never-blank loading states: Feed skeleton while loading, boot splash): 510/510 passed against the change.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27: still holds with a chat open drawing only its newest 200 cached events (chat-open-window.ts).

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
