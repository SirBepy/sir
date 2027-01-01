// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-26 (an unnamed sub's header keeps its "Subchat of" line: the unnamed rule skips .is-sub-view): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// asserts: src/shared/chat/caret-popup/providers/slash.ts, src/shared/chat/caret-popup/popup.css, src/shared/chat/provider-commands.ts, src/views/sessions/statusbar-chips.ts, src/views/sessions/session-statusbar.css, src/views/sessions/session-header.ts, src/views/sessions/session-header.css, src/shared/service-mark.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Gemini chats read as Gemini chats (Joe's D8 picks, docs/design/gemini-provider-ui/decisions.md): the model chip
// swaps its robot for Google's mark (grey, primary on hover) and the phone header carries the mark beside the
// project name; the "/" popup lists agy's own commands (a Google mark), dims the other provider's built-ins last
// (a Claude mark, "Only for Claude models") and never hides or picks them.

const GOOGLE = {
  id: "acct-google", label: "Google", colour: "#4285f4", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-19T00:00:00Z", fleet_eligible: false, kind: "harness",
  harness: { provider: "google", models: [{ id: "fake-neon-high", label: "Fake Neon", efforts: ["minimal", "deep"] }], default_model: "fake-neon-high" },
};
const CLAUDE = {
  id: "acct-claude", label: "Claude", colour: "#d97757", icon: "user", config_dir: "", chrome_profile_dir: "",
  email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-19T00:00:00Z", fleet_eligible: false,
};
const G_CHAT = sessionInstance({ session_id: "g", name: "Write the migration", pid: 101, model: "fake-neon-high", effort: "deep", cwd: "C:/Projects/zng-app", project_id: "p1", account_id: "acct-google" });
const C_CHAT = sessionInstance({ session_id: "c", name: "Fix the footer", pid: 102, model: "claude-opus-5", effort: "high", cwd: "C:/Projects/zng-app", project_id: "p1", account_id: "acct-claude" });

const entry = (name: string, description: string, over: Record<string, unknown> = {}) => ({
  name, args: null, description, source: { kind: "user-skill" }, path: null, menu_hidden: false, scope_key: null, off_here: false, provider: null, ...over,
});
const SLASH = [
  entry("compact", "Summarise the conversation to free context", { source: { kind: "builtin" } }),
  entry("commit", "Commit changes"),
  entry("security-review", "Review pending changes for security", { source: { kind: "builtin" }, provider: "claude" }),
  entry("ultrareview", "Multi-agent review in the cloud", { source: { kind: "builtin" }, provider: "claude" }),
];
// What agy announced for the Google chat (the shim's available_commands line).
const AGY_BODY = JSON.stringify([
  { name: "boost", description: "Deep reasoning with several agents" },
  { name: "swarm", description: "Run many agents on one task" },
  { name: "commit", description: "agy's own wording of a skill the app already lists" },
]);

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_accounts: [GOOGLE, CLAUDE],
  list_instances: [G_CHAT, C_CHAT], get_active_sessions: [G_CHAT, C_CHAT],
  get_project_icon: null, get_project_tech: null,
  list_slash_commands: SLASH,
  list_subchats_on: [],
  get_settings: { theme: "void" },
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};

async function announce(page: Page, sessionId: string): Promise<void> {
  await page.evaluate(async ([sid, body]: [string, string]) => {
    const m = await import("/shared/chat/provider-commands.ts");
    m.setProviderCommands(sid, m.parseProviderCommands(body));
  }, [sessionId, AGY_BODY] as [string, string]);
}

async function openDesktop(page: Page, id: string): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "sessions", invoke: INVOKE });
  await openChat(page, id);
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
}

const composerBox = (page: Page) => page.locator("#session-pane .session-composer .composer-textarea");
const rows = (page: Page) => page.locator(".caret-popup .row");
const head = (page: Page, name: string) => page.locator(".caret-popup .row", { hasText: `/${name}` });
const names = (page: Page) => rows(page).locator(".head").evaluateAll((els) => els.map((e) => (e.textContent ?? "").trim().split(/\s/)[0]));

test.describe("view-harness / Google provider mark and slash popup, desktop", () => {
  test("a Google chat's model chip wears Google's mark: grey at rest, the chip's colour on hover; a Claude chat keeps the robot", async ({ page }) => {
    await openDesktop(page, "g");
    const chip = page.locator("#session-pane .sb-model-effort-btn");
    await expect(chip.locator(".ph-google-logo")).toHaveCount(1);
    await expect(chip.locator(".ph-robot")).toHaveCount(0);
    const mark = chip.locator(".sb-prov-mark");
    const colour = (loc: typeof mark) => loc.evaluate((e) => getComputedStyle(e).color);
    const chipColour = await chip.evaluate((e) => getComputedStyle(e).color);
    expect(await colour(mark)).not.toBe(chipColour);
    await capture(page.locator("#session-pane .session-statusbar"), "google-mark-rest");
    await chip.hover();
    await expect.poll(() => colour(mark)).toBe(chipColour);
    await capture(page.locator("#session-pane .session-statusbar"), "google-mark-hover");

    await openChat(page, "c");
    await expect(page.locator("#session-pane .sb-model-effort-btn .ph-robot")).toHaveCount(1);
    await expect(page.locator("#session-pane .sb-model-effort-btn .ph-google-logo")).toHaveCount(0);
  });

  test("a Google chat: shared skills plain, agy's own commands marked Google, Claude's built-ins last, dimmed, tooltipped and unpickable", async ({ page }) => {
    await openDesktop(page, "g");
    await announce(page, "g");
    await composerBox(page).fill("/");
    await expect(rows(page).first()).toBeVisible();
    // Usable rows first, the other provider's own commands last; nothing hidden. agy's /commit is the app's own skill.
    expect(await names(page)).toEqual(["/compact", "/commit", "/boost", "/swarm", "/security-review", "/ultrareview"]);
    await expect(head(page, "commit").locator(".prov-mark")).toHaveCount(0);
    await expect(head(page, "boost").locator(".prov-mark .ph-google-logo")).toHaveCount(1);
    await expect(head(page, "security-review").locator(".prov-mark .svc-mark-claude")).toHaveCount(1);
    await expect(head(page, "security-review")).toHaveClass(/foreign/);
    await expect(head(page, "boost")).not.toHaveClass(/foreign/);
    // The mark keeps the provider's colour; the dimmed row's text fades.
    expect(await head(page, "boost").locator(".prov-mark").evaluate((e) => getComputedStyle(e).color)).toBe("rgb(66, 133, 244)");
    expect(await head(page, "security-review").locator(".prov-mark").evaluate((e) => getComputedStyle(e).color)).toBe("rgb(217, 119, 87)");
    expect(Number(await head(page, "security-review").locator(".head").evaluate((e) => getComputedStyle(e).opacity))).toBeLessThan(0.7);

    await head(page, "security-review").hover();
    const tip = await head(page, "security-review").evaluate((e) => getComputedStyle(e, "::after").content);
    expect(tip).toBe('"Only for Claude models"');
    await capture(page.locator("#session-pane"), "slash-google-desktop");

    // A click on the dimmed row inserts nothing and keeps the list open; a usable one picks.
    await head(page, "security-review").locator(".head").click();
    await expect(composerBox(page)).toHaveValue("/");
    await expect(rows(page).first()).toBeVisible();
    await head(page, "boost").locator(".head").click();
    await expect(composerBox(page)).toHaveValue("/boost ");
  });

  test("a Claude chat: Claude's own commands carry the Claude mark and work; Google's are dimmed last and cannot be picked", async ({ page }) => {
    await openDesktop(page, "c");
    await announce(page, "g");
    await composerBox(page).fill("/");
    await expect(rows(page).first()).toBeVisible();
    expect(await names(page)).toEqual(["/compact", "/commit", "/security-review", "/ultrareview", "/boost", "/swarm"]);
    await expect(head(page, "security-review")).not.toHaveClass(/foreign/);
    await expect(head(page, "security-review").locator(".prov-mark .svc-mark-claude")).toHaveCount(1);
    await expect(head(page, "boost")).toHaveClass(/foreign/);
    await head(page, "boost").hover();
    expect(await head(page, "boost").evaluate((e) => getComputedStyle(e, "::after").content)).toBe('"Only for Google models"');
    await capture(page.locator("#session-pane"), "slash-claude-desktop");
    await head(page, "boost").locator(".head").click();
    await expect(composerBox(page)).toHaveValue("/");
  });
});

test.describe("view-harness / Google provider mark and slash popup, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  async function openPhone(page: Page, id: string): Promise<void> {
    await mountViewPhone(page, { view: "sessions", invoke: INVOKE });
    await openChat(page, id);
    await page.locator("#session-pane .session-composer textarea").waitFor();
    await waitForPaneSettled(page);
  }

  test("a Google chat's header carries the mark beside the project name; a Claude chat's does not", async ({ page }) => {
    await openPhone(page, "g");
    const prov = page.locator("#session-pane .session-header .meta-prov");
    await expect(prov).toBeVisible();
    const proj = await page.locator("#session-pane .session-header .meta-proj").boundingBox();
    const mark = (await prov.boundingBox())!;
    expect(mark.x).toBeGreaterThan(proj!.x + proj!.width - 1);
    await capture(page.locator("#session-pane .session-header"), "google-mark-phone-header");
  });

  test("a Claude chat's header has no mark", async ({ page }) => {
    await openPhone(page, "c");
    await expect(page.locator("#session-pane .session-header .meta-proj")).toBeVisible();
    await expect(page.locator("#session-pane .session-header .meta-prov")).toBeHidden();
  });

  test("a Google chat's popup on a phone: marks, dimmed Claude rows with no tooltip, and a tap on one does nothing", async ({ page }) => {
    await openPhone(page, "g");
    await announce(page, "g");
    await composerBox(page).fill("/");
    await expect(rows(page).first()).toBeVisible();
    expect((await names(page)).sort()).toEqual(["/boost", "/commit", "/compact", "/security-review", "/swarm", "/ultrareview"]);
    await expect(head(page, "security-review").locator(".prov-mark")).toBeVisible();
    // No hover on a phone: the mark and the dimming carry the message.
    expect(await head(page, "security-review").evaluate((e) => getComputedStyle(e, "::after").content)).toBe("none");
    await capture(page.locator("#session-pane"), "slash-google-phone");
    await head(page, "security-review").tap();
    await expect(composerBox(page)).toHaveValue("/");
    await head(page, "boost").tap();
    await expect(composerBox(page)).toHaveValue("/boost ");
  });

  test("a Claude chat's popup on a phone lists Google's commands dimmed", async ({ page }) => {
    await openPhone(page, "c");
    await announce(page, "g");
    await composerBox(page).fill("/");
    await expect(rows(page).first()).toBeVisible();
    await expect(head(page, "boost")).toHaveClass(/foreign/);
    await capture(page.locator("#session-pane"), "slash-claude-phone");
    await head(page, "boost").tap();
    await expect(composerBox(page)).toHaveValue("/");
  });
});
// Reviewed 2026-12-23 (an available_commands notification is no transcript row; Google slash rows in the popup): what this spec asserts is unchanged, run after it and passing.
// Round C3 (Codex UI): the provider split of harness accounts was re-run against this spec, contract unchanged.

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 for round R4 (on the desktop Jarvis has no bars across the top: its header shows only the detached window's menu button and its chips sit under the message box; a project's and a sub's chat keep both bars; Ctrl+Shift+D opens the project page in place): passes unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).

// Reviewed for the phone's three tabs and no bottom bar or header dials (2026-12-31): contract holds.
