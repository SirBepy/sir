// FREE end-to-end check of the chat dashboard, the view a chat window opens in by default
// (Settings > Chat defaults > Chat view). A fake claude (CC_CLAUDE_BIN) hosts the chat and answers a
// message containing DASH_ANSWER with a send_message answer card, so no billed turn runs.
// scripts/wdio-sweep.ps1 sets CC_CLAUDE_BIN for this spec.
//
// The daily flow: send a question, read the answer as a row of the Feed, find the question in the
// chat sheet the status icon opens, open the row, dismiss it, and put it back from the History tab.
// A desktop chat that is not a sub draws no strip under the title (chat-sheet-gate.ts): the
// transcript lives in the shut sheet, still rendering, which is what the other chat specs count rows in.
//
// Run: scripts\wdio-sweep.ps1 -Spec chat-dashboard

import path from "node:path";
import { selectProjectRow } from "../helpers/select-project.js";
import { openNewChatPicker, pickAccountIfAsked } from "../helpers/new-chat.js";

const PROJECT_NAME = path.basename(process.cwd());
const QUESTION = "DASH_ANSWER does the dashboard show this answer?";
const VERDICT = "Dashboard answer verdict";

const text = (sel) => browser.execute((s) => document.querySelector(s)?.textContent ?? null, sel);
// A new chat in a project goes to Jarvis while it runs, and the Jarvis Feed also draws every project's own
// rows, so the answer's row is not the Feed's only (or first) one. A Feed row is found by its verdict, so the
// spec never depends on the row's key or position.
const ANSWER_ROW = `//*[contains(@class,'cdash')]//*[contains(@class,'fd-row')][.//*[contains(@class,'fd-verdict')][normalize-space(.)='${VERDICT}']]`;
const rowCount = () =>
  browser.execute(
    (v) => Array.from(document.querySelectorAll(".cdash .fd-list .fd-row")).filter((r) => r.querySelector(".fd-verdict")?.textContent === v).length,
    VERDICT,
  );

describe("Chat dashboard (default view)", () => {
  it("shows the answer as a Feed row and Joe's question in the chat sheet; the row opens, dismisses and comes back from History", async () => {
    await browser.execute(() => window.showView("sessions"));

    await openNewChatPicker();
    await selectProjectRow(PROJECT_NAME);

    const ta = await $(".session-composer .composer-textarea");
    await ta.waitForExist({ timeout: 20000 });
    // The chat keeps the draft's default (Use subchats on), so it spawns with the long main-chat
    // system prompt: the fake claude.exe takes it, where claude.cmd would refuse it at cmd.exe's
    // 8191-character line limit.
    await ta.setValue(QUESTION);
    await (await $(".session-composer .composer-send")).click();
    await pickAccountIfAsked();

    // The dashboard is what a chat opens in, with no setting touched.
    await browser.waitUntil(async () => (await $(".session-pane[data-chat-view='dashboard'] .cdash")).isExisting(), {
      timeout: 30000,
      timeoutMsg: "the chat did not open as a dashboard",
    });
    // A main chat on the desktop draws the chat sheet: a status icon in the message box, no strip.
    await browser.waitUntil(async () => (await $(".session-pane[data-chat-sheet] .composer-shell .cs-ib")).isExisting(), {
      timeout: 30000,
      timeoutMsg: "the chat drew no chat sheet status icon",
    });
    // The answer lands in the Feed as a closed row led by its verdict.
    await browser.waitUntil(async () => (await rowCount()) === 1, {
      timeout: 60000,
      interval: 500,
      timeoutMsg: "the answer card never showed as a Feed row",
    });
    const strip = await browser.execute(() => {
      const el = document.querySelector(".session-pane[data-chat-view='dashboard'] .cdash-strip");
      return el ? { hidden: el.hidden, msg: !!el.querySelector(".cdash-strip-msg") } : null;
    });
    if (strip && (!strip.hidden || strip.msg)) throw new Error(`a main chat should draw no strip, got ${JSON.stringify(strip)}`);
    // The transcript still builds, inside the shut sheet, so row counts elsewhere hold.
    const shut = await browser.execute(() => {
      const panel = document.querySelector(".session-pane[data-chat-view='dashboard'] .cs-panel");
      return panel ? { messages: !!panel.querySelector(":scope > .session-messages"), visibility: getComputedStyle(panel).visibility } : null;
    });
    if (!shut?.messages || shut.visibility !== "hidden") throw new Error(`the transcript should sit in the shut sheet, got ${JSON.stringify(shut)}`);

    // The status icon opens the sheet, and Joe's message is the chat's last user row in it.
    const icon = await $(".session-pane[data-chat-sheet] .cs-ib");
    await icon.click();
    await browser.waitUntil(
      async () => ((await browser.execute(() => {
        const rows = document.querySelectorAll(".session-pane[data-sheet-open] .cs-panel .msg.user");
        return rows.length ? rows[rows.length - 1].textContent : null;
      })) ?? "").includes("does the dashboard show this answer"),
      { timeout: 10000, timeoutMsg: "Joe's message never showed in the open chat sheet" },
    );
    await icon.click();
    await browser.waitUntil(async () => !(await $(".session-pane[data-sheet-open]").isExisting()), {
      timeout: 10000,
      timeoutMsg: "a second click on the status icon never shut the sheet",
    });
    // The panel turns hidden only after its exit transition, and the Feed row underneath must be clickable.
    await browser.waitUntil(
      async () => (await browser.execute(() => {
        const panel = document.querySelector(".session-pane .cs-panel");
        return panel ? getComputedStyle(panel).visibility : null;
      })) === "hidden",
      { timeout: 5000, timeoutMsg: "the shut sheet never hid its panel" },
    );

    // A click opens the row and shows the whole message.
    const row = await $(ANSWER_ROW);
    await row.click();
    await browser.waitUntil(async () => ((await $(ANSWER_ROW).$(".fd-text").getText().catch(() => "")) ?? "").includes("Dashboard answer body."), {
      timeout: 10000,
      timeoutMsg: "opening the row never showed the answer's text",
    });

    // x dismisses it: the row leaves the Feed.
    await (await $(ANSWER_ROW).$(".fd-x")).click();
    await browser.waitUntil(async () => (await rowCount()) === 0, {
      timeout: 10000,
      timeoutMsg: "Dismiss never took the row off the Feed",
    });

    // The History tab holds the dismissed topic as one line, titled by its verdict.
    await (await $(".cdash .fd-tab[data-tab='history']")).click();
    const line = () =>
      browser.execute(
        (v) => Array.from(document.querySelectorAll(".cdash .fd-hist .fd-hl")).find((l) => l.querySelector(".fd-hl-t")?.textContent === v)?.getAttribute("data-hl") ?? null,
        VERDICT,
      );
    await browser.waitUntil(async () => (await line()) !== null, {
      timeout: 10000,
      timeoutMsg: "History never showed a line for the dismissed answer",
    });

    // A tap reads the line open; its button puts the topic back in the Feed.
    const key = await line();
    await (await $(`.cdash .fd-hist .fd-hl[data-hl="${key}"]`)).click();
    const back = await $(`.cdash .fd-hist .fd-hl[data-hl="${key}"].is-open .fd-hl-back`);
    await back.waitForDisplayed({ timeout: 10000, timeoutMsg: "opening the History line never offered the way back" });
    await back.click();
    await browser.waitUntil(async () => (await line()) === null, {
      timeout: 10000,
      timeoutMsg: "putting the line back never took it off History",
    });
    await (await $(".cdash .fd-tab[data-tab='feed']")).click();
    await browser.waitUntil(async () => (await rowCount()) === 1, {
      timeout: 10000,
      timeoutMsg: "the restored answer never came back as a Feed row",
    });
  });
});
