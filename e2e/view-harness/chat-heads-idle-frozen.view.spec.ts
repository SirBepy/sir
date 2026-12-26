// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-11 (the phone's bottom bar is one global navigation bar on the top-level screens only, and the phone has no burger menu): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a sub's do_this, correction and finish your_move/not_done rows reach the Feed, handoff rows leave it): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a group's chat head has no corner badge): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (Recap & dismiss puts merged cards into the Feed, no pop-up): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-07 (the phone's Hidden chats and New chat stand under the stack behind a divider, and the bottom bar is navigation): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-06 (a chat waiting to become a main chat reads as one at once): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-05 (one Plan and Done line per named feature, features-model.ts): this spec names no feature, so nothing it asserts changed, and it passes.
// Reviewed 2026-12-05 (the old Done card, its sub avatars, the Plan card's sub-count foot and their test switch were deleted): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-05 (every put-away asks first, and the phone can reopen a put-away main chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-05 (the Plan card's folded Queued section and a sub's declared wait): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (the chat card's Chat view holds its chat's live feed with the pane, pages its own pictures, and is skipped by the dashboard's row passes): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-04 (a resolved red sub message stays listed in the Feed until dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (a main chat is titled by its project, and Change character is now Change sounds, which a sub does not have): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the open header's type icon follows a rename, and Change character no longer redraws the chat list): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the phone latest-message card and its folded head stack, review fixes included): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-03 (one unanswered send per chat on the phone, src/shared/send-lane.ts): only the phone transport's sends enter that lane; nothing asserted here changed, run after it and passing.
// Reviewed 2026-12-02: a question card that arrives while Joe is typing mounts as its bar (startMinimized) and opens on send, after 10 s of quiet or on a click, and the desktop card covers the composer again; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-12-01 (project groups: a group's main chat draws the stack face and badge in the heads rail and a combined git chip in the statusbar, group-main-chat-face.view.spec.ts): nothing this spec asserts changed, and it passes in the run of every spec that depends on those files.
// Reviewed 2026-11-26 (a missed question is a line of the Plan card, the dashboard draws no question card): the stopped chat's open question is asserted as a Plan card line, and the other tests are unchanged and pass.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-11-24 (main chat Plan card trimmed to the header and the lines, merged card always drawn, Done card always open): nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-11-24: a chat open surfaces a parked question after the transcript mounts on the desktop and before it on the phone; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-12-02 (merged Plan card): a main chat's finished features are the Plan card's Done tab and an answered question can be corrected; what this spec asserts is unchanged and it passes.
// Reviewed 2026-11-23 (merged Plan card): a main chat's Plan card now lists its subs as feature lines and drops the Subchats and Attachments cards, and SubCardItem gained a steps list; nothing this spec asserts changed, and it passes in the run of every dependent spec.
// Reviewed 2026-11-21 (put away, pc-1806 step 5): a project's main chat that the daemon put away (hidden_at) joins the Hidden view with a Paused badge, opens read-only, and its Close reads Put away; nothing this spec asserts changed (its chats carry no hidden_at), and it passes in the run of every spec that depends on those files.
// asserts: src/views/sessions/sessions-helpers.ts, src/views/sessions/chat-heads-model.ts, src/views/sessions/chat-heads.ts, src/views/sessions/active-session.ts, src/views/sessions/active-session-composer.ts, src/shared/chat/dashboard/dashboard-model.ts
import { test, expect, type Page } from "@playwright/test";
import { invokeCalls, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance } from "./harness";

// docs/chat-ram-plan.md step 3b: the daemon stops a chat that waits only on durable question
// cards (idle_frozen). Nobody may be able to tell by looking: the head, the Input Needed segment
// and the dashboard's Waiting card keep the question state, on desktop and on the phone, and
// answering the card right after opening the chat still delivers the answer.

const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 800 };
const MIN = 60_000;
const since = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

type Over = Parameters<typeof sessionInstance>[0];
const chat = (id: string, name: string, pid: number, over: Over = {}) =>
  sessionInstance({ session_id: id, name, pid, cwd: "C:/Projects/claude_usage_in_taskbar", started_at: since((20 - pid % 100) * MIN), ...over });

const IDLE = { frozen: true, auto_frozen: true, idle_frozen: true };

const SESSIONS = [
  chat("s-live", "Live and asking", 101, { awaiting: "question" }),
  chat("s-idle-q", "Stopped and asking", 102, { awaiting: "question", ...IDLE }),
  chat("s-idle-done", "Stopped and done", 103, { awaiting: "done", ...IDLE }),
  chat("s-limit-q", "Limit frozen and asking", 104, { awaiting: "question", frozen: true, auto_frozen: true }),
];

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_instances: SESSIONS, get_active_sessions: SESSIONS,
  list_session_characters: {},
  list_subchats_on: [],
  get_project_icon: null,
  get_project_tech: null,
  unfreeze_session: null,
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
  list_previews: [],
  list_slash_commands: [],
  get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
};

const head = (page: Page, id: string) => page.locator(`#sessions-list li[data-session-id="${id}"]`);

/** The state a head draws: status class, its red number (a head draws no ring). */
async function headState(page: Page, id: string) {
  const li = head(page, id);
  return {
    st: await li.getAttribute("data-st"),
    ring: await li.locator(".avatar-ring").count(),
    red: await li.locator(".chat-head-tag .ht-n.is-red").count(),
  };
}

function expectQuestionKept(live: Awaited<ReturnType<typeof headState>>, idle: Awaited<ReturnType<typeof headState>>): void {
  expect(live.ring).toBe(0);
  expect(live.red).toBe(1);
  expect(idle).toEqual(live);
}

test.describe("view-harness / idle-frozen chat with an open question card", () => {
  test("desktop: the head matches a live asking chat", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mountView(page, { view: "sessions", invoke: INVOKE });
    await head(page, "s-live").waitFor();

    expectQuestionKept(await headState(page, "s-live"), await headState(page, "s-idle-q"));
    // A stopped chat that is done draws no question state: the freeze adds none of its own.
    expect((await headState(page, "s-idle-done")).red).toBe(0);
  });

  test("phone width: the same head state", async ({ page }) => {
    await page.setViewportSize(PHONE);
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await head(page, "s-live").waitFor();

    expectQuestionKept(await headState(page, "s-live"), await headState(page, "s-idle-q"));
  });

  test("the dashboard's Plan card still lists the open question of a stopped chat", async ({ page }) => {
    const idle = SESSIONS[1]!;
    // A question older than a week with no held prompt lapses (question-liveness.ts LAPSED_AFTER_MS), so the
    // fixture's stamp is minutes old, never a fixed date that ages out.
    const at = Math.floor(Date.now() / 1000) - 300;
    const events = [
      { type: "user_message", content: [{ type: "text", text: "pick a store" }], timestamp: at },
      { type: "tool_use", tool_name: "mcp__cc_conductor__ask_user_question", input: { questions: [{ question: "Which storage?", options: [{ label: "Settings" }, { label: "Own file" }] }] }, id: "ask1", timestamp: at, parent_tool_use_id: null },
    ];
    await page.setViewportSize({ width: 1280, height: 860 });
    await mountView(page, {
      view: "sessions",
      chatView: "dashboard",
      invoke: {
        ...INVOKE,
        load_history_page: { events, oldest_seq: 0, newest_seq: events.length, has_more: false },
        list_subchat_cards: [],
      },
    });
    await head(page, idle.session_id).click();
    const line = page.locator("#session-pane .cdash .cdash-plan .pq-host .pf-row");
    await expect(line).toBeVisible();
    await expect(line).toContainText("Which storage?");
  });

  // selectSession fires unfreeze_session without awaiting it (active-session.ts). The open's wake
  // is slow here (10 s) and any later one fast, so this pins that the answer does not wait on the
  // open's wake: it is sent once, while that wake is still pending, and no toast reports a failure.
  // (The mocked row stays frozen, so sendBundle also unfreezes and awaits its own fast wake first;
  // the daemon's unfreeze is idempotent and its spawn_session wakes an idle freeze itself.)
  test("answering the card while the open's wake is still pending delivers the answer", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await mountView(page, { view: "sessions", invoke: { ...INVOKE, respond_question: false, send_message: null } });
    await head(page, "s-idle-q").waitFor();

    await page.evaluate(() => {
      const w = window as unknown as {
        __ccOrder: string[];
        __ccWakeArgs: boolean[];
        __TAURI__: { core: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } };
      };
      w.__ccOrder = [];
      w.__ccWakeArgs = [];
      let wakes = 0;
      const real = w.__TAURI__.core.invoke;
      w.__TAURI__.core.invoke = (cmd, args) => {
        if (cmd === "unfreeze_session") {
          w.__ccWakeArgs.push(args?.skipContinue === true);
          w.__ccOrder.push("unfreeze:start");
          const open = ++wakes === 1;
          return new Promise((resolve) => setTimeout(() => { w.__ccOrder.push(open ? "open-wake:end" : "unfreeze:end"); resolve(null); }, open ? 10_000 : 200));
        }
        if (cmd === "respond_question" || cmd === "send_message") w.__ccOrder.push(cmd);
        return real(cmd, args);
      };
    });

    await head(page, "s-idle-q").click();
    await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
    await page.evaluate(async () => {
      const qm = await import("/views/sessions/permission-modal/index.ts");
      qm.handleQuestionRequested({
        id: "q-idle",
        session_id: "s-idle-q",
        questions: [{ question: "Which storage?", header: "Storage", options: [{ label: "Settings" }, { label: "Own file" }] }],
      });
    });
    const card = page.locator(".prompt-card");
    await expect(card).toBeVisible();
    await page.waitForTimeout(400); // the card slides in; its buttons are not clickable until it settles
    await card.locator('.prompt-opt input[data-label="Settings"]').click();
    // In the real pane the footer button is hidden behind the answer bar, whose send key clicks it.
    await card.locator('[data-act="primary"]').dispatchEvent("click");

    await expect.poll(async () => page.evaluate(() => (window as unknown as { __ccOrder: string[] }).__ccOrder.includes("send_message"))).toBe(true);
    await page.waitForTimeout(500); // a duplicate send or a late failure toast would land in this window
    const order = await page.evaluate(() => (window as unknown as { __ccOrder: string[] }).__ccOrder);
    // The answer is sent once, and before the open's slow wake has ended: it does not depend on it.
    expect(order.filter((c) => c === "send_message")).toHaveLength(1);
    expect(order.filter((c) => c === "respond_question")).toHaveLength(1);
    expect(order).not.toContain("open-wake:end");
    // sendBundle unfreezes the still-frozen row and awaits that fast wake before it sends.
    expect(order.filter((c) => c === "unfreeze:start")).toHaveLength(2); // the open's, then sendBundle's
    expect(order.indexOf("unfreeze:end")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("unfreeze:end")).toBeLessThan(order.indexOf("send_message"));
    // Only the send's wake asks for no "continue" turn ahead of the message.
    expect(await page.evaluate(() => (window as unknown as { __ccWakeArgs: boolean[] }).__ccWakeArgs)).toEqual([false, true]);
    await expect(page.locator(".toast")).toHaveCount(0);
    const sent = (await invokeCalls(page)).filter((c) => c.cmd === "send_message");
    expect(sent).toHaveLength(1);
  });
});
// Reviewed 2026-11-30 against the Feed's context change (a sub row's Joe message, Joe-only fold, list markers): this spec's contract is unchanged.

// Rechecked 2026-12-11 for the topic model round (feedCandidates and splitFeed extracted from deriveFeed and buildFeed, behaviour unchanged).

// Reviewed 2026-12-11 (a Feed row is one topic card with a kind mark, an empty visual slot and an N updates fold, drawn from the topic model): what this spec asserts is unchanged, run after it and passing.

// pc-1953: dashboard-model do_this rule rechecked, contract holds.
// Reviewed 2026-12-12: Feed round 8 (a checklist on a card, clearing with its reason, the answered-by-reply mark) leaves this spec's contract as it is.
// Reviewed 2026-12-12 (topic cards round 10, Drafts panel removed): the contract this spec asserts still holds.
// Reviewed 2026-12-12 (topic cards round 12, tiny yes/no): the contract this spec asserts still holds.
// Reviewed for round 14 (visual slot on the Feed card): the contract here still holds, run green 2026-12-13.
// Reviewed 2026-12-14 (a question for the open chat folds the phone's fanned stack): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-14 (round 13 reminders): the contract still holds; run green with the reminder card added.
// Re-run unchanged after the Feed and dashboard model were split into sibling files (pc-1983).

// Reviewed 2026-12-15 (sub hover card gains job type and model words, Feed sub icons hover too): what this spec asserts is unchanged, run after it and passing.
// Checked against the reconnecting-marker slot added to the chat view (2026-12-16): contract unchanged.
// Reviewed 2026-12-18 (a sub's Plan card line now comes from its row's plan_line): what this spec asserts is unchanged; run after the change, passing except the cases that already fail on HEAD (queued-section cases of sub-states and chat-dashboard-subs).
// Re-run green after the Plan line state change (a stopped sub that finished and did not go idle later with a finish on record reads done; a line says what its chats do on hover): this spec asserts nothing that change moves.
// Reviewed 2026-12-18 (a Plan card line opens its sub as a float window or one box under the line, Settings > Chat defaults > Open a sub as; the list is 324px): what this spec asserts is unchanged; run alone after the change, passing.
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// reviewed for the Jarvis screen zones (S4): the contract asserted here is unchanged
// Reviewed 2026-12-25 (an open sub's own held auto-flush asks the PC what it already sent before sending; held queues are saved across a daemon restart): nothing this spec asserts changed.
// Reviewed 2026-12-26 (a turn with no report_turn_status ends where the next turn starts or once the chat is idle, dashboard-rows.ts turnEnded/reportClosed; only a chat that reports at all is affected): this spec's fixtures end each turn with a status call or never report, so its contract holds.
// Reviewed 2026-12-26 (Jarvis home R5a: every project's asks are Feed cards on the Jarvis chat only, sorted above the news; its Needs you, tiles and Plan card are gone): nothing this spec asserts changed for a chat that is not Jarvis.
// Reviewed 2026-12-26 (phone idle reads: one pending-prompt read, phone read marks once a minute, nothing while hidden): what this spec asserts is unchanged, run after it.
// Reviewed 2026-12-26 (pc-1988: the held list keeps the page's order over a re-push, and its busy check reads the chat the pane was mounted for, not the selection): nothing this spec asserts changed, run after it and passing.
// Reviewed 2026-12-26 (pc-1986: mountStatusbar moved, unchanged, into active-session-statusbar.ts; this spec's contract is unchanged and it passes).
