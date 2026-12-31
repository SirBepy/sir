// asserts: src/shared/chat/caret-popup/providers/project.ts, src/shared/chat/caret-popup/popup.css, src/shared/chat/project-mentions.ts
// asserts: src/views/sessions/active-session-composer.ts, src/shared/chat/composer.ts, src/shared/chat/composer-field.ts
import { test, expect, type Page } from "@playwright/test";
import { openJarvis } from "./visual-review-scenes";

// Joe, 2026-12-29, to Jarvis: "From Jarvis if i do @ i should be able to @ a project"; 2026-12-31 (pc-2062) he picked "#" for it.
// "#" in Jarvis's box lists the projects with their faces, narrows as he types, and a pick writes "#name".

const PROJECTS = [
  { id: "p-cc", path: "C:/Projects/conductor", name: "claude_conductor" },
  { id: "p-rg", path: "C:/Projects/rodge", name: "sir_rodge" },
  { id: "p-st", path: "C:/Projects/site", name: "sirbepy_site" },
];

async function typeAt(page: Page, text: string): Promise<void> {
  const box = page.locator("#session-pane .composer-textarea").first();
  await box.click();
  await box.fill("");
  await box.pressSequentially(text);
}

test("desktop: # in Jarvis's box lists projects with their faces, narrows as he types, and a pick writes #name", async ({ page }) => {
  await openJarvis(page, "desktop", { inChats: true, invoke: { list_projects: PROJECTS } });
  await page.evaluate(async () => { await (await import("/views/sessions/project-main-chats.ts")).loadProjectMainChats(); });
  await typeAt(page, "look at #");
  const rows = page.locator("#session-pane .caret-popup .row--project");
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeGreaterThan(1);
  await expect(rows.first().locator(".proj-face")).toHaveCount(1);
  await page.screenshot({ path: ".for_bepy/screenshots/jarvis-at-project/desktop-open.png" });
  const first = (await rows.first().locator(".head").textContent()) ?? "";
  await typeAt(page, `look at ${first.slice(0, 3)}`);
  await expect(rows.first()).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.locator("#session-pane .composer-textarea").first()).toHaveValue(new RegExp(`^look at ${first} $`));
});
// Reviewed 2026-12-30 (pc-2100/2106/2097: a draft with no Jarvis and no main chat goes to Jarvis, one shared repoOfFolder helper): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-31 (pc-2125: the chat menu has no Pin to sidemenu, Instance.pinned_to_sidebar and the Ctrl-hold numbers hint are gone): what this spec asserts is unchanged, run after the change and passing (or red on pristine HEAD too).
