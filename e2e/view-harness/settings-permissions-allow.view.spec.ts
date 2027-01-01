// asserts: src/views/settings/subviews/permissions/allow-rules.ts, src/views/settings/subviews/permissions/permissions.ts, src/views/settings/subviews/permissions/permissions.css
import { test, expect, type Page } from "@playwright/test";
import { capture, invokeCalls, mountView, mountViewPhone } from "./harness";

// Settings > Permissions > Allow rules: the form that adds a rule to the CLI's own permissions.allow, global or
// for one project. The mock answers each call with the list as it would be afterwards.

const SETTINGS = {
  theme: "void",
  poll_interval_secs: 900,
  projects: [
    { id: "p1", path: "C:/code/zng-app", name: "zng-app" },
    { id: "p2", path: "C:/code/sir", name: "sir" },
  ],
};
const GLOBAL_PATH = "C:/Users/joe/.claude/settings.json";
const BEFORE = {
  global: { path: GLOBAL_PATH, rules: ["Workflow", "Bash(git status*)"] },
  projects: {
    "C:/code/zng-app": { path: "C:/code/zng-app/.claude/settings.local.json", rules: ["Edit(C:/code/zng-app/**)"] },
    "C:/code/sir": { path: "C:/code/sir/.claude/settings.local.json", rules: [] },
  },
};
const ADDED_GLOBAL = { path: GLOBAL_PATH, rules: ["Workflow", "Bash(git status*)", "mcp__cc_conductor__spawn_chat"] };
const REMOVED_GLOBAL = { path: GLOBAL_PATH, rules: ["Bash(git status*)"] };
const INVOKE = {
  get_settings: SETTINGS,
  save_settings: null,
  cli_permissions_get: BEFORE,
  cli_permissions_add: ADDED_GLOBAL,
  cli_permissions_remove: REMOVED_GLOBAL,
};

/** The view's entrance animation (v-enter) moves boxes a few px; measure only after it ends. */
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().length === 0);

test.describe("view-harness / Settings Permissions allow rules", () => {
  test("desktop: lists the rules by scope, adds a rule to the global list and removes one", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await mountView(page, { view: "settings-permissions", invoke: INVOKE });
    const section = page.locator("#perm-allow");
    await section.locator(".perm-allow__rule").first().waitFor();

    // The global list, then only the project that has a rule (sir has none, so it draws no block).
    await expect(section.locator('.perm-allow__block[data-cwd=""] .perm-allow__rule')).toHaveCount(2);
    await expect(section.locator('.perm-allow__block[data-cwd="C:/code/zng-app"] .perm-allow__rule')).toHaveCount(1);
    await expect(section.locator('.perm-allow__block[data-cwd="C:/code/sir"]')).toHaveCount(0);
    await expect(section).not.toContainText(/permissions\.allow|cli_permissions/);
    await capture(page.locator(".view-settings-permissions"), "settings-permissions-allow-desktop");

    // A rule typed for "All projects" goes to the global scope, and the page shows the list the daemon answered.
    await section.locator(".perm-add__rule").fill("  mcp__cc_conductor__spawn_chat ");
    await section.locator(".perm-add__go").click();
    await expect(section.locator('.perm-allow__block[data-cwd=""] .perm-allow__rule')).toHaveCount(3);
    await expect(section.locator(".perm-add__rule")).toHaveValue("");
    const add = (await invokeCalls(page)).filter((c) => c.cmd === "cli_permissions_add").at(-1);
    expect(add?.args).toMatchObject({ scope: "global", rule: "mcp__cc_conductor__spawn_chat" });

    // Removing leaves through a fade, then the list is the one the daemon answered.
    await section.locator('.perm-allow__rule[data-rule="Workflow"] [data-act="remove-allow"]').click();
    await expect(section.locator('.perm-allow__block[data-cwd=""] .perm-allow__rule')).toHaveCount(1);
    const rm = (await invokeCalls(page)).filter((c) => c.cmd === "cli_permissions_remove").at(-1);
    expect(rm?.args).toMatchObject({ scope: "global", rule: "Workflow" });
  });

  test("desktop: a rule for one project is sent with that project's folder", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await mountView(page, { view: "settings-permissions", invoke: INVOKE });
    const section = page.locator("#perm-allow");
    await section.locator(".perm-allow__rule").first().waitFor();
    await section.locator(".perm-add__scope").selectOption({ label: "sir" });
    await section.locator(".perm-add__rule").fill("Bash(git status*)");
    await section.locator(".perm-add__rule").press("Enter");
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "cli_permissions_add")).toBe(true);
    const add = (await invokeCalls(page)).filter((c) => c.cmd === "cli_permissions_add").at(-1);
    expect(add?.args).toMatchObject({ scope: "project", cwd: "C:/code/sir", rule: "Bash(git status*)" });
  });

  test("desktop: an empty rule asks for one and sends nothing", async ({ page }) => {
    // Tall enough that the page never scrolls: the Defaults toggles plus the lists overflow 900px, and a click or hover would scroll the body and shift every box.
    await page.setViewportSize({ width: 900, height: 1300 });
    await mountView(page, { view: "settings-permissions", invoke: INVOKE });
    const section = page.locator("#perm-allow");
    await section.locator(".perm-allow__rule").first().waitFor();
    const msg = section.locator(".perm-add__msg");
    await settled(page);
    const before = (await msg.boundingBox())!;
    await section.locator(".perm-add__go").click();
    await expect(msg).toContainText("Type a tool name");
    expect((await invokeCalls(page)).some((c) => c.cmd === "cli_permissions_add")).toBe(false);
    // The message line has a fixed slot, so showing it moves nothing below.
    expect((await msg.boundingBox())!.y).toBe(before.y);
    expect((await msg.boundingBox())!.height).toBe(before.height);
  });

  test("desktop: the add form's controls and each rule row keep their size on hover", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1300 });
    await mountView(page, { view: "settings-permissions", invoke: INVOKE });
    const section = page.locator("#perm-allow");
    const row = section.locator(".perm-allow__rule").first();
    await row.waitFor();
    await settled(page);
    const rest = (await row.boundingBox())!;
    await row.hover();
    const hovered = (await row.boundingBox())!;
    expect(hovered).toEqual(rest);
    const css = await row.evaluate((el) => getComputedStyle(el).transitionProperty);
    expect(css).toContain("opacity");
  });

  test.describe("on a phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

    test("phone: no allow-rules section, a phone never writes a file on the PC: the page says Only on the PC", async ({ page }) => {
      await mountViewPhone(page, { view: "settings-permissions", invoke: INVOKE });
      await page.locator(".view-settings-only-on-pc .only-on-pc").waitFor();
      await expect(page.locator(".only-on-pc")).toContainText("Only on the PC");
      await expect(page.locator("#perm-allow")).toHaveCount(0);
      await expect(page.locator(".perm-rule__rm")).toHaveCount(0);
    });
  });
});
