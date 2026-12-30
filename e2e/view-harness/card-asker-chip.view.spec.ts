// Reviewed 2026-12-21 (a question card with no page tile gets an Open preview button in its header when the chat has a page): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-17 (the fullscreen view re-reads its local pictures on open and exit, retries a refused read, and has a Reload button in the top bar): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-10 (a question card draws a linked page only from that question's own preview_slug, never a card-wide guess, and the reply slide draws none): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-10 (the question card's Next arrow, footer Next and fullscreen Next work on an unanswered question; only the last position stops them): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-09 (question card: the body fades its bottom edge while it scrolls and keeps 20px under the last option; the final-stamp chip strip is switched off): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-09 (a short plain reply sits above question 1 instead of being a slide): this spec's cards carry no reply, what it asserts is unchanged, and it passes.
// Reviewed 2026-12-08 (new card top: type and name left, number right, progress line, pictures first): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-07 (a question card can carry the chat's reply as a first slide, and the Feed keeps it dismissed): what this spec asserts is unchanged, and it passes.
// Reviewed 2026-12-04 (a main chat is titled by its project, and Change character is now Change sounds, which a sub does not have): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (character portraits, initials and the model battery gave way to the chat type icon, and the sub count line left the hover card): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04: the hover card now follows its anchor through a redraw before it opens as well (sub-hover.ts); nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04: the chip is the chat name alone; avatar, ring, model words and the main chat glyph are gone, and hovering the name opens the chat card.
// Reviewed 2026-12-03 (shared message field: every box is one component, Send only sends, attachments sit inside the field): run after the change and it passes.
// Reviewed 2026-12-02: a question card that arrives while Joe is typing mounts as its bar (startMinimized) and opens on send, after 10 s of quiet or on a click, and the desktop card covers the composer again; nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-24: the chip's model and effort are now words (modelEffortTextHtml), not a battery glyph; the lone-sub case asserts the words.
// Reviewed 2026-11-19: a question card pick now carries the card body's scrollTop across its rebuild (question-ui-render.ts); nothing this spec asserts changed, and it passes (run of every dependent spec).
// Reviewed 2026-11-15: the question card gained an `ordered` question type (tap options in sequence to number them); nothing this spec asserts changed, and it passes (full run of the dependent specs).
// asserts: src/views/sessions/permission-modal/question-ui-header.ts, src/views/sessions/permission-modal/question-submit.ts, src/views/sessions/permission-modal/asker-project-face.ts, src/views/sessions/permission-modal/asker-face.ts, src/views/sessions/permission-modal/question-ui-templates.ts, src/views/sessions/permission-modal/question-ui-render.ts, src/views/sessions/permission-modal/permission-card.ts, src/views/sessions/permission-modal/secret-card.ts, src/views/sessions/permission-modal/askers.ts, src/views/sessions/permission-modal/from-hover.ts, src/views/sessions/permission-modal/broker-card.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, fireEvent, mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat as selectChat, chatsLoaded } from "./harness";

// C5 (docs/chat-dashboard-design.md): every card names who asks, by name alone, also when a sub is
// the only asker; hovering the name opens that chat's card. The main chat's own card says
// "Main chat"; a card the daemon raises about a sub names that sub. A plain chat's card names nobody.

const SESSIONS = [
  sessionInstance({ session_id: "main", name: "CV redesign", pid: 101 }),
  sessionInstance({
    session_id: "sub-a", name: "Review session code", pid: 102, subchat_of: "main", model: "claude-sonnet-4-5", effort: "high", busy: true,
    started_at: new Date(Date.now() - 372_000).toISOString(),
    progress: {
      plan: [{ text: "Read the diff", status: "done" }, { text: "Check the token paths", status: "active" }, { text: "Report findings", status: "pending" }],
      state_since: new Date(Date.now() - 372_000).toISOString(),
      last_action: "Reading auth.rs", last_action_at: new Date(Date.now() - 18_000).toISOString(),
    },
  }),
  sessionInstance({ session_id: "sub-b", name: "Fix login test", pid: 103, subchat_of: "main" }),
  sessionInstance({ session_id: "solo", name: "Solo chat", pid: 105 }),
];

const questions = [{ question: "Which one?", header: "Pick", options: [{ label: "Yes" }, { label: "No" }] }];
let seq = 0;
const subPrompt = (sub: string) => ({
  id: `prompt-${sub}`, session_id: sub, display_session_id: "main", seq: ++seq,
  sub_name: SESSIONS.find((s) => s.session_id === sub)!.name, questions,
});
const ownPrompt = (session: string) => ({ id: `prompt-${session}`, session_id: session, seq: ++seq, questions });
/** What `cards::raise_card` stamps: shown in the main chat's window, about a sub. */
const daemonCard = (over: Record<string, unknown> = {}) => ({
  id: "card-stuck", session_id: "main", display_session_id: "main", daemon_card: true, card_kind: "subchat_stuck",
  sub_id: "sub-a", sub_name: "Review session code", seq: ++seq, questions, ...over,
});

async function mount(page: Page, sessions = SESSIONS, mains = ["main"]): Promise<void> {
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: sessions,
      get_active_sessions: sessions,
      // "main" has Use subchats on: that is what makes it a main chat.
      list_subchats_on: mains,
      // No icon file: the chip's face falls to its project's monogram, as on a project without one.
      get_project_icon: null,
      get_session_drafts: { composer: null, auq: null, held: [], held_updated_at: null },
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      respond_question: false,
      respond_permission: null,
      send_message: null,
      confirm_question_rendered: null,
      list_auto_accept: [],
      set_auto_accept: null,
    },
  });
  await chatsLoaded(page);
}

async function openChat(page: Page, id: string): Promise<void> {
  await selectChat(page, id);
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
}

const card = (page: Page) => page.locator(".prompt-card");
const header = (page: Page) => card(page).locator(".prompt-card__header");

test.describe("view-harness / who a card says it comes from", () => {
  test("a sub that is the only asker shows its type icon and name, and hovering it opens its chat card", async ({ page }) => {
    await mount(page);
    await openChat(page, "main");
    await fireEvent(page, "question-requested", [subPrompt("sub-a")]);
    const chip = header(page).locator(".prompt-from--sub");
    await expect(chip).toHaveCount(1);
    // The name, not the chip: the face's monogram letters are chip text too.
    await expect(chip.locator(".prompt-from__name")).toHaveText("Review session code");
    // The head is the chat's project icon drawn big, with the chat's type on its corner (Joe, 2026-12-28).
    await expect(chip.locator(".prompt-avatar > .proj-face")).toHaveCount(1);
    await expect(chip.locator(".prompt-avatar__kind i.chat-kind-glyph")).toHaveCount(1);
    await expect(chip.locator("svg, img, .session-model-text")).toHaveCount(0);
    await page.waitForTimeout(700); // the card rises in; a shot mid-animation is washed out
    await capture(card(page), "card-asker-chip-lone-sub");

    const before = await chip.boundingBox();
    await chip.hover();
    const hover = page.locator(".sx-hover-card");
    await expect(hover).toBeVisible();
    // Above a prompt card, which is at 1000 when no pane is mounted.
    await expect(hover).toHaveCSS("z-index", "2100");
    await expect(hover.locator(".hc-title")).toHaveText("Review session code");
    await expect(hover.locator(".hc-sub")).toHaveText("Sonnet high");
    await expect(hover).toContainText("Check the token paths");
    expect(await chip.boundingBox()).toEqual(before);
    const box = (await hover.boundingBox())!;
    const view = page.viewportSize()!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(view.width);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(view.height);
    await capture(page, "card-asker-chip-lone-sub-hover");

    await page.mouse.move(0, 0);
    await expect(hover).toBeHidden();
  });

  test("the main chat's own question says Main chat, and hovering it opens that chat's card", async ({ page }) => {
    await mount(page);
    await openChat(page, "main");
    await fireEvent(page, "question-requested", [ownPrompt("main")]);
    const chip = header(page).locator(".prompt-from--main");
    await expect(chip).toHaveCount(1);
    await expect(chip.locator(".prompt-from__name")).toHaveText("Main chat");
    await expect(chip.locator(".prompt-avatar > .proj-face")).toHaveCount(1);
    await expect(chip.locator(".prompt-avatar__kind .ph-chat-circle-text")).toHaveCount(1);
    await expect(header(page).locator(".prompt-from--sub")).toHaveCount(0);
    await page.waitForTimeout(700);
    await capture(card(page), "card-asker-chip-main-chat");
    await chip.hover();
    const hover = page.locator(".sx-hover-card");
    await expect(hover).toBeVisible();
    await expect(hover.locator(".hc-title")).toHaveText("alpha");
    await expect(hover).toContainText("Review session code");
    await capture(page, "card-asker-chip-main-chat-hover");
  });

  test("a plain chat's card names nobody", async ({ page }) => {
    await mount(page);
    await openChat(page, "solo");
    await fireEvent(page, "question-requested", [ownPrompt("solo")]);
    await expect(card(page)).toHaveCount(1);
    await expect(card(page).locator(".prompt-from")).toHaveCount(0);
  });

  test("the main chat's permission prompt says Main chat, and a sub's shows its name", async ({ page }) => {
    await mount(page);
    await openChat(page, "main");
    await fireEvent(page, "permission-requested", [
      { id: "perm-main", tool_name: "Bash", input: { command: "ls" }, session_id: "main" },
    ]);
    await expect(header(page).locator(".prompt-from--main .prompt-from__name")).toHaveText("Main chat");
    await page.locator('[data-act="deny"]').click();

    await fireEvent(page, "permission-requested", [
      { id: "perm-sub", tool_name: "Bash", input: { command: "ls" }, session_id: "sub-b", display_session_id: "main", sub_name: "Fix login test" },
    ]);
    await expect(header(page).locator(".prompt-from--sub .prompt-from__name")).toHaveText("Fix login test");
  });

  test("the secret card shows a sub's name, and Main chat on the main chat's own", async ({ page }) => {
    await mount(page);
    await openChat(page, "main");
    await page.evaluate(async () => {
      const mod = await import("/views/sessions/permission-modal/secret-card.ts");
      mod.showSecretCard({
        id: "secret-sub", session_id: "sub-a", display_session_id: "main", sub_name: "Review session code",
        label: "x", file: "C:\\repo\\.env", key: "API_KEY",
      });
    });
    await expect(header(page).locator(".secret-card__from")).toContainText("Review session code");
    await page.evaluate(async () => {
      const mod = await import("/views/sessions/permission-modal/secret-card.ts");
      mod.dismissSecretCard("secret-sub");
      mod.showSecretCard({ id: "secret-main", session_id: "main", label: "x", file: "C:\\repo\\.env", key: "API_KEY" });
    });
    await expect(header(page).locator(".prompt-from--main .prompt-from__name")).toHaveText("Main chat");
  });

  test("a card the daemon raises about a sub names that sub, and says nothing when it is about no sub", async ({ page }) => {
    await mount(page);
    await openChat(page, "main");
    await fireEvent(page, "question-requested", [daemonCard()]);
    const chip = header(page).locator(".prompt-from--sub");
    await expect(chip).toHaveCount(1);
    await expect(chip.locator(".prompt-from__name")).toHaveText("Review session code");
    await expect(header(page).locator(".prompt-from--main")).toHaveCount(0);
    await page.waitForTimeout(700);
    await capture(card(page), "card-asker-chip-daemon-card");

    // Without a daemon-sent name the sub's own row supplies it.
    await fireEvent(page, "prompt-resolved", [{ id: "card-stuck", durable: true }]);
    await fireEvent(page, "question-requested", [daemonCard({ id: "card-row", sub_name: undefined, sub_id: "sub-b" })]);
    await expect(header(page).locator(".prompt-from--sub .prompt-from__name")).toHaveText("Fix login test");

    // A close approval is about the main chat's window, not one sub: no chip.
    await fireEvent(page, "prompt-resolved", [{ id: "card-row", durable: true }]);
    await fireEvent(page, "question-requested", [daemonCard({ id: "card-close", sub_id: undefined, sub_name: undefined, card_kind: "close_approval" })]);
    await expect(card(page)).toHaveCount(1);
    await expect(card(page).locator(".prompt-from")).toHaveCount(0);
  });

  // Jarvis sits in its own home folder and starts subs in every project: the chip shows the project the sub works in and its
  // name without the repo prefix that icon already says (Joe, 2026-12-28: "prefix the question card with the project icon").
  test("a Jarvis sub's chip leads with the project it works in and drops the repo from its name", async ({ page }) => {
    const repo = "C:\\Users\\joe\\Projects\\claude_conductor";
    const jarvis = [
      sessionInstance({ session_id: "jarvis", name: "Jarvis", pid: 201, cwd: "C:\\Users\\joe\\AppData\\Roaming\\claude-conductor\\jarvis-home" }),
      sessionInstance({ session_id: "j-sub", name: "claude_conductor-mic-mode-placement-variants", pid: 202, subchat_of: "jarvis", cwd: `${repo}\\.claude\\worktrees\\j-sub\\tree` }),
    ];
    await mount(page, jarvis, ["jarvis"]);
    await openChat(page, "jarvis");
    await fireEvent(page, "question-requested", [{ id: "prompt-j", session_id: "j-sub", display_session_id: "jarvis", seq: ++seq, sub_name: "claude_conductor-mic-mode-placement-variants", questions }]);
    const chip = header(page).locator(".prompt-from--sub");
    await expect(chip.locator(".prompt-from__name")).toHaveText("mic-mode-placement-variants");
    await expect(chip.locator(".proj-face")).toHaveAttribute("data-proj-face", repo);
    await page.waitForTimeout(700);
    await capture(card(page), "card-asker-chip-jarvis-sub");

    // A card's title stands in for the sub's name (Joe, 2026-12-28: "better than subchat name would be a overal title").
    await fireEvent(page, "prompt-resolved", [{ id: "prompt-j", durable: true }]);
    await fireEvent(page, "question-requested", [{ id: "prompt-jt", session_id: "j-sub", display_session_id: "jarvis", seq: ++seq, sub_name: "claude_conductor-mic-mode-placement-variants", title: "Mic button placement", questions }]);
    await expect(header(page).locator(".prompt-from--sub .prompt-from__name")).toHaveText("Mic button placement");
    await page.waitForTimeout(700);
    await capture(card(page), "card-asker-chip-titled");
  });

  test("with two askers the picker names them, the main chat's chip reading Main chat, and the head stays", async ({ page }) => {
    await mount(page);
    await openChat(page, "main");
    await fireEvent(page, "question-requested", [ownPrompt("main"), subPrompt("sub-a")]);
    await expect(card(page).locator(".prompt-askers .prompt-asker")).toHaveCount(2);
    await expect(card(page).locator(".prompt-asker__name").filter({ hasText: "Main chat" })).toHaveCount(1);
    await expect(header(page).locator(".prompt-from--head")).toHaveCount(1);
  });
});
// Reviewed 2026-12-15 (message box: removed chips narrow away, the box height follows its content, a live dictation is held across a card redraw): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-21 (clarify column on the question card, header control and sheet): run after the change and it passes.
// Reviewed 2026-12-22 (a question can carry the `current` domain and badge, pc-2016): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-22 (option badges show on the picture stage's name line and filmstrip thumbnails, and badge-chips.ts now builds the chips): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-24 (a question can carry a copy block and an option a sound play chip, pc-2027 and pc-2010): nothing this spec asserts changed, and it passes.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-30 (pc-2100/2106/2097: a draft with no Jarvis and no main chat goes to Jarvis, one shared repoOfFolder helper): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (pc-2071: the chat heads' order RPC, the unused sidebar row-exit helpers and the hover card's row-fed state are gone; the open chat's header status class and a chat's card read one shared chat-status-class): what this spec asserts is unchanged, run after it and passing.
