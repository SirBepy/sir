// Reviewed 2026-12-26 (an unnamed sub's header keeps its "Subchat of" line: the unnamed rule skips .is-sub-view): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-08 (one account tag on a group main chat, no GROUP word pill): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-08 (a repo group's face is its home repo's icon, the stack icon without one): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-06 (the phone chat's controls: one bottom sheet, no FAB, the chat heads' buttons in a bottom bar, the desktop model chip in the statusline): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-04 (the unused Subchats card was deleted): nothing this spec asserts changed, and it passes.
// Reviewed 2026-12-01 (project groups, step 6: a group main chat's header gained an account chip, the Drafts list a repo chip): nothing this spec asserts changed, and it passes.
// Reviewed 2026-11-25 (model and effort are words, not battery glyphs; the desktop chat header is one line with one text chip): nothing this spec asserts changed, and it passes in the full view-suite run.
// Reviewed 2026-10-29: session-header.css gained the .is-swapping title crossfade; this spec asserts the project chip only, so its contract is unaffected. Passed after the change.
// asserts: src/views/sessions/session-header.css
import { test, expect } from "@playwright/test";
import { mountView, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// On desktop the header text is a two-column grid; the project name sits in
// the wide first column. Its hover background must hug the name like a chip,
// not stretch across the column to where model+effort sit.

const SESSION = sessionInstance();

// The desktop draws no header text (no bars across the top, Joe 2026-12-27), so the chip is pinned at phone width.
test("the header's project name is only as wide as its text", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 800 });
  await mountView(page, {
    view: "sessions",
    invoke: {
      ...SESSIONS_BASE_INVOKE,
      list_instances: [SESSION],
      get_active_sessions: [SESSION],
      load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
    },
  });
  await openChat(page, "s1");
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);

  const proj = page.locator("#session-pane .session-header .meta-proj");
  await expect(proj).not.toHaveText("");
  const { projWidth, textWidth, columnWidth } = await proj.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const header = el.closest(".session-header-text")!;
    return {
      projWidth: el.getBoundingClientRect().width,
      textWidth: range.getBoundingClientRect().width,
      columnWidth: header.getBoundingClientRect().width,
    };
  });
  // Padding adds a few px around the text; a stretched element would be the
  // whole column, hundreds of px wider.
  expect(projWidth).toBeLessThanOrEqual(textWidth + 12);
  expect(projWidth).toBeLessThan(columnWidth / 2);
});
// Reviewed 2026-12-23 (Google provider mark on the model chip and phone header, provider-marked slash rows): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
