// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (pc-1929, plain-chat look and the Detailed / Normal view): run in the full view-harness after the change and passes.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (a main chat is titled by its project, and Change character is now Change sounds, which a sub does not have): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the open header's type icon follows a rename, and Change character no longer redraws the chat list): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04: failed sends moved to failed-sends.ts; what this spec asserts is unchanged.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-02 (one shared scrollbar, src/styles/scrollbar.css, replaces the per-surface scrollbar rules): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-24: a chat open surfaces a parked question after the transcript mounts on the desktop and before it on the phone; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// Reviewed 2026-11-17 (chat heads replace the sidemenu, pc-1769): what this spec asserts holds with the heads in place of the chat list (at most it clicks a chat to open it), and it passes in the full view-harness run after the change.
// Reviewed 2026-11-14 (pc-1740, the sidebar project filter rail and the phone Filter by project submenu are removed): nothing this spec asserts changed; run after the change and it passes.
// Reviewed 2026-11-12: the /pickup button now starts its new chat only when the old one closed; nothing this spec asserts changed (not run here).
// Reviewed 2026-11-12 (the /close quick-reply chip and the close-failed state are removed from the sessions list, hover card and chat chrome): nothing this spec asserts changed. It passes.
// Reviewed 2026-11-12 (quotes as reply bubbles): renderMarkdown tags every blockquote .md-quote and lifts a leading **Name:** onto a speaker line, the transcript no longer wraps a quote in a copy card (.card-block is gone), and the draft editor's blockquote rule moved into the shared one; nothing this spec asserts changed, and it passes (chat-message-cards and subchat-passed fail their phone-width overflow tests on pristine HEAD too).
// Reviewed 2026-11-11 (embedded Composer option for the Subchats card's message box, `:is(.composer-shell, .sx-msg)` field rules in sessions.css): a chat's own composer renders and registers exactly as before; nothing this spec asserts changed.
// Reviewed 2026-11-11 (plan-card-lifecycle): the bar gained a hidden .thinking-icon and, in Dashboard view only, says the action instead of the plan step and opens to the turn's calls; this spec runs in Messages view and passes.
// Reviewed 2026-11-10 (dash lane 3): the Subchats card, Pin to sidemenu (replacing Move to sidebar in the chat menu) and the effort battery colours change nothing this spec asserts; it passes.
// Reviewed 2026-11-10: the question card pads the scroller cardPaddedScroller picks (this pane's transcript as before, or the chat dashboard's body while it shows), active-session.ts detaches the chat dashboard on dismount, and a read-only session keeps Messages; nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-10: flushRender fires onFlushed, and the chat dashboard can move the status line into its Plan card in Dashboard view only; the harness pins Messages view and this spec passes.
// Reviewed 2026-11-05: quiet daemon cards (a checkup yields, no dot), the mode-set nudge, the draft header dressing, the statusbar model sync and the sub-aware /close chip touch permission-modal and the sessions chrome; this spec's contract is unchanged and it passes.
// Reviewed 2026-11-02: the line is --control-h-sm tall on desktop and --control-h on a phone (it was 28 / 40px); the asserts below hold.
// Reviewed 2026-11-03: selectSession now returns when the chat was switched away during the statusbar settings read; this spec's contract is unchanged and it passes.
// asserts: src/views/sessions/session-thinking-bar.ts, src/views/sessions/active-session.ts, src/views/sessions/sessions.css, src/shared/chat/chat-dom-renderer.ts, src/shared/chat/tool-meta.ts
import { expect, test, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// The working bar above the composer: no card, the whole command readable,
// Stop on hover (desktop) or inside the opened block (touch, which has no hover).
// Joe, 2026-11-01: "not have its own whole card ... hover it and you can cancel".

const COMMAND = 'cat permission-modal-track.css; sed -n 295,325p permission-modal-track.css; rg -n "prompt-card" src/views/sessions -g "*.css" | head -40';

function openTurn() {
  return {
    events: [
      { type: "user_message", content: [{ type: "text", text: "Check the modal." }], timestamp: 0, remote_echo: false, is_meta: false },
      { type: "tool_use", tool_name: "PowerShell", input: { command: COMMAND }, id: "tu-1", timestamp: 0, parent_tool_use_id: null },
    ],
    oldest_seq: 0,
    newest_seq: 0,
    has_more: false,
  };
}

async function mountBusyChat(page: Page): Promise<void> {
  const sess = sessionInstance({ busy: true, awaiting: null });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [sess],
      get_active_sessions: [sess],
      load_history_page: openTurn(),
      cancel_turn: null,
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").first().waitFor();
  await waitForPaneSettled(page);
  await expect(page.locator("#session-pane .session-thinking")).toBeVisible();
}

const cancelCalls = async (page: Page) => (await invokeCalls(page)).filter((c) => c.cmd === "cancel_turn").length;

test.describe("view-harness / thinking bar (desktop)", () => {
  test.use({ viewport: { width: 1200, height: 820 } });

  test("is one bare line carrying the whole command, not a 60-character cut in a card", async ({ page }) => {
    await mountBusyChat(page);
    const bar = page.locator("#session-pane .session-thinking");
    await expect(bar).toHaveCSS("border-top-width", "0px");
    await expect(bar).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(bar.locator(".thinking-text")).toHaveText(`Running: ${COMMAND}`);
    await expect(bar.locator(".thinking-detail")).toBeHidden();
  });

  test("hover swaps the elapsed time for Stop in the same slot, and Stop ends the turn", async ({ page }) => {
    await mountBusyChat(page);
    const bar = page.locator("#session-pane .session-thinking");
    const stop = bar.locator(".thinking-pause-btn");
    await expect(stop).toHaveCSS("opacity", "0");
    const slotBefore = (await bar.locator(".thinking-slot").boundingBox())!;

    await bar.locator(".thinking-row").hover();
    await expect(stop).toHaveCSS("opacity", "1");
    await expect(bar.locator(".thinking-slot .thinking-elapsed")).toHaveCSS("opacity", "0");
    const slotAfter = (await bar.locator(".thinking-slot").boundingBox())!;
    expect(slotAfter.width).toBe(slotBefore.width);
    expect(slotAfter.x).toBe(slotBefore.x);

    await stop.click();
    await expect.poll(() => cancelCalls(page)).toBe(1);
  });

  test("a click on the line opens the full command with Stop turn, a second click closes it", async ({ page }) => {
    await mountBusyChat(page);
    const bar = page.locator("#session-pane .session-thinking");
    await bar.locator(".thinking-main").click();

    await expect(bar.locator(".thinking-cmd code")).toHaveText(COMMAND);
    await expect(bar.locator(".thinking-meta")).toContainText("PowerShell");
    await expect(bar.locator(".thinking-detail .thinking-elapsed")).toHaveText(/^\d+:\d{2}$/);
    // Above the line, not below it: the line stays put against the composer.
    const detail = (await bar.locator(".thinking-detail").boundingBox())!;
    const row = (await bar.locator(".thinking-row").boundingBox())!;
    expect(detail.y + detail.height).toBeLessThanOrEqual(row.y + 1);
    await capture(page.locator("#session-pane .composer-shell"), "thinking-bar-open-desktop");

    await bar.locator(".thinking-stop-turn").click();
    await expect.poll(() => cancelCalls(page)).toBe(1);

    await bar.locator(".thinking-main").click();
    await expect(bar.locator(".thinking-detail")).toBeHidden();
  });
});

test.describe("view-harness / thinking bar (touch)", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true });

  test("has no hover Stop, so a tap opens the block and Stop lives inside it", async ({ page }) => {
    await mountBusyChat(page);
    const bar = page.locator("#session-pane .session-thinking");
    await expect(bar.locator(".thinking-pause-btn")).toBeHidden();
    await expect(bar.locator(".thinking-caret")).toHaveCSS("opacity", "0.6");
    // A phone tap target, not the desktop 28px hairline.
    expect((await bar.locator(".thinking-row").boundingBox())!.height).toBeGreaterThanOrEqual(40);

    await bar.locator(".thinking-main").tap();
    await expect(bar.locator(".thinking-cmd code")).toHaveText(COMMAND);
    await capture(page.locator("#session-pane .composer-shell"), "thinking-bar-open-phone");

    await bar.locator(".thinking-stop-turn").tap();
    await expect.poll(() => cancelCalls(page)).toBe(1);
  });
});
// Reviewed 2026-12-11 (the chat sheet status icon, behind the off-by-default chatSheet setting; the status line text moved into shared/chat/status-line.ts): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-11 (chat sheet round 3: the status line moves into the open sheet; assertions here unchanged)
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Checked against the reconnecting-marker slot added to the chat view (2026-12-16): contract unchanged.

// Reviewed 2026-12-16 (status icon hover lights the circle, the tip is two fixed rows, snapshot gained fields): the contract this spec asserts still holds; run green.
// Rechecked 2026-12-17: touch sizing now needs (pointer: coarse) too, and this spec's contract still holds.
// Reviewed 2026-12-21 (G7: a Google account gets tray dials, dashboard cards, phone header dials and a Settings line beside Claude's): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-26 (pc-1986: mountStatusbar moved, unchanged, into active-session-statusbar.ts; this spec's contract is unchanged and it passes).
// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 (Jarvis home R6: a Usage card above Projects on desktop Jarvis, the phone's header dial row moved into Jarvis's header, one shared usage source): passes unchanged.
// Reviewed 2026-12-27 (Jarvis home R4: the desktop has no top bar, the rail is Jarvis / Schedule / Settings with the when-done countdown at its foot, the phone bar is recorder / Jarvis / Settings and stands over Jarvis, go-home opens Jarvis): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 (Jarvis home R8): sessions.css gives the phone header dial placeholders a base darker than the header; this spec does not draw them.
// Reviewed 2026-12-28 (the Jarvis chat's desktop dashboard is parked, not disposed, while another chat or a project page is open, and its transcript is pinned in the pane cache; any other chat's dashboard still goes with its pane): what this spec asserts is unchanged, run after it and passing (or red on pristine HEAD too).
// Reviewed 2026-12-30 (pc-2071: the chat heads' order RPC, the unused sidebar row-exit helpers and the hover card's row-fed state are gone; the open chat's header status class and a chat's card read one shared chat-status-class): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
// Reviewed 2026-12-31 (the characters feature is gone: no character pick, portrait or sounds item, Characters page or phone sounds toggle): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
