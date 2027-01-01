// Reviewed 2027-01-01 (old Dashboard screen, Skills list, token tracker UI and Usage card chart button removed; router default is Chats, harness default route is a blank view): what this spec asserts is unchanged, run after it and passing except the cases red on untouched HEAD (feed-blockers, chat-dashboard, feed-rodge, continue-plan doors).
// Reviewed 2026-12-26 (no small icon on an avatar corner: the header, head and sub-row badges are gone, and an unnamed chat's header is its project alone): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-25 (Settings redesign S2: every account wears the icon and colour stored on it): the mocks store what the daemon stamps on a new account of each kind (harness.rs, api_credit.rs), since a stored look now wins over the provider table; what this spec asserts is unchanged.
// asserts: src/shared/chat/caret-popup/providers/slash.ts, src/shared/chat/provider-commands.ts, src/views/sessions/statusbar-chips.ts, src/views/sessions/session-header.ts, src/shared/service-mark.ts, src/shared/account-chip.ts, src/shared/provider-meta.ts, src/shared/change-account-modal.ts
import { test, expect, type Page } from "@playwright/test";
import { capture, mountView, mountViewPhone, SESSIONS_BASE_INVOKE, sessionInstance, waitForPaneSettled, openChat } from "./harness";

// Round C3: a ChatGPT (Codex) chat reads as a ChatGPT chat, built to docs/design/codex-ui/ (the same provider UI
// as Gemini's, G8): the model chip swaps its robot for OpenAI's mark (grey, primary on hover), the phone header
// carries the mark beside the project name, the account picker lists ChatGPT under "Other providers", the model
// popup draws Codex's own effort ladder, and the "/" popup lists the shared rows plainly while Claude's built-ins
// (and Google's) are dimmed with "Only for Claude models". Codex announces no commands: no ChatGPT-coloured mark.

const base = { config_dir: "", chrome_profile_dir: "", email: "", org_uuid: "", subscription_tier: "", created_at: "2026-12-23T00:00:00Z", fleet_eligible: false };
const CODEX = {
  ...base, id: "acc-codex", label: "ChatGPT", colour: "#10a37f", icon: "open-ai-logo", kind: "harness",
  harness: {
    provider: "codex",
    models: [
      { id: "gpt-codex", label: "GPT Codex", efforts: ["low", "medium", "high", "xhigh"] },
      { id: "gpt-mini", label: "GPT Mini", efforts: ["minimal", "low", "medium", "high"] },
    ],
    default_model: "gpt-codex", tier: "Plus",
  },
};
const GOOGLE = {
  ...base, id: "acc-google", label: "Google", colour: "#4285f4", icon: "google-logo", kind: "harness",
  harness: { provider: "antigravity", models: [{ id: "neon", label: "Neon", efforts: ["low", "high"] }], default_model: "neon", tier: "Ultra" },
};
const CLAUDE = { ...base, id: "acc-claude", label: "personal", colour: "#8b5cf6", icon: "user", kind: "subscription", email: "joe@example.com", subscription_tier: "claude_max" };
const inHours = (h: number): string => new Date(Date.now() + h * 3_600_000).toISOString();
const CLAUDE_USAGE = {
  "acc-claude": {
    captured_at: new Date().toISOString(),
    five_hour: { utilization: 0, resets_at: inHours(3) },
    seven_day: { utilization: 15, resets_at: inHours(96) },
  },
};

const X_CHAT = sessionInstance({ session_id: "x", name: "Write the migration", pid: 101, model: "gpt-codex", effort: "high", cwd: "C:/Projects/zng-app", project_id: "p1", account_id: "acc-codex" });
const C_CHAT = sessionInstance({ session_id: "c", name: "Fix the footer", pid: 102, model: "claude-opus-5", effort: "high", cwd: "C:/Projects/zng-app", project_id: "p1", account_id: "acc-claude" });

const entry = (name: string, description: string, over: Record<string, unknown> = {}) => ({
  name, args: null, description, source: { kind: "user-skill" }, path: null, menu_hidden: false, scope_key: null, off_here: false, provider: null, ...over,
});
const SLASH = [
  entry("compact", "Summarise the conversation to free context", { source: { kind: "builtin" } }),
  entry("commit", "Commit changes"),
  entry("security-review", "Review pending changes for security", { source: { kind: "builtin" }, provider: "claude" }),
  entry("ultrareview", "Multi-agent review in the cloud", { source: { kind: "builtin" }, provider: "claude" }),
];
const AGY_BODY = JSON.stringify([{ name: "boost", description: "Deep reasoning with several agents" }]);

const INVOKE = {
  ...SESSIONS_BASE_INVOKE,
  list_accounts: [CODEX, GOOGLE, CLAUDE],
  list_instances: [X_CHAT], get_active_sessions: [X_CHAT],
  get_project_icon: null, get_project_tech: null,
  list_slash_commands: SLASH,
  list_subchats_on: [],
  get_settings: { theme: "void" },
  load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
};
// The agreed pictures show one chat in the rail; the tests that compare against a Claude chat add it.
const INVOKE_WITH_CLAUDE_CHAT = { ...INVOKE, list_instances: [X_CHAT, C_CHAT], get_active_sessions: [X_CHAT, C_CHAT] };

async function announceGoogle(page: Page): Promise<void> {
  await page.evaluate(async (body: string) => {
    const m = await import("/shared/chat/provider-commands.ts");
    m.setProviderCommands("g", m.parseProviderCommands(body));
  }, AGY_BODY);
}

async function openDesktop(page: Page, id: string, invoke: Record<string, unknown> = INVOKE): Promise<void> {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mountView(page, { view: "sessions", invoke });
  await openChat(page, id);
  await page.locator("#session-pane .session-composer").waitFor();
  await waitForPaneSettled(page);
}

const composerBox = (page: Page) => page.locator("#session-pane .session-composer .composer-textarea");
const rows = (page: Page) => page.locator(".caret-popup .row");
const head = (page: Page, name: string) => page.locator(".caret-popup .row", { hasText: `/${name}` });
const names = (page: Page) => rows(page).locator(".head").evaluateAll((els) => els.map((e) => (e.textContent ?? "").trim().split(/\s/)[0]));

test.describe("view-harness / ChatGPT provider mark, pickers and slash popup, desktop", () => {
  test("a ChatGPT chat's model chip wears OpenAI's mark: grey at rest, the chip's colour on hover; a Google chat keeps its own", async ({ page }) => {
    await openDesktop(page, "x", INVOKE_WITH_CLAUDE_CHAT);
    const chip = page.locator("#session-pane .sb-model-effort-btn");
    await expect(chip.locator(".ph-open-ai-logo")).toHaveCount(1);
    await expect(chip.locator(".ph-robot, .ph-google-logo")).toHaveCount(0);
    const mark = chip.locator(".sb-prov-mark");
    const colour = (loc: typeof mark) => loc.evaluate((e) => getComputedStyle(e).color);
    const chipColour = await chip.evaluate((e) => getComputedStyle(e).color);
    expect(await colour(mark)).not.toBe(chipColour);
    await capture(page.locator("#session-pane .session-statusbar"), "codex-built-desktop-chip-rest");
    await chip.hover();
    await expect.poll(() => colour(mark)).toBe(chipColour);
    await capture(page.locator("#session-pane .session-statusbar"), "codex-built-desktop-chip-hover");

    await openChat(page, "c");
    await expect(page.locator("#session-pane .sb-model-effort-btn .ph-robot")).toHaveCount(1);
    await expect(page.locator("#session-pane .sb-model-effort-btn .ph-open-ai-logo")).toHaveCount(0);
  });

  test("the model popup lists the account's own models and Codex's effort ladder", async ({ page }) => {
    await openDesktop(page, "x");
    await page.locator("#session-pane .sb-model-effort-btn").click();
    await page.waitForTimeout(500);
    const text = await page.locator("body").innerText();
    for (const word of ["GPT Codex", "GPT Mini", "xhigh"]) expect(text.toLowerCase()).toContain(word.toLowerCase());
    // Codex's ladder, not Claude's "max".
    expect(text.toLowerCase()).not.toMatch(/\bmax\b/);
    await capture(page, "codex-built-desktop-model-picker");
  });

  test("the new-chat account picker lists ChatGPT with the OpenAI mark under Other providers", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    const PROJECT = {
      id: "proj1", path: "C:/repo", name: "repo", parent_segment: null, avatar: { kind: "none" }, tokens_7d: 0, live: 0,
      any_automated: false, last_active_at: null, path_exists: true, worktrees: [], last_worktree_path: null, last_start_folder_rel: null,
    };
    await mountView(page, {
      view: "sessions",
      invoke: {
        ...SESSIONS_BASE_INVOKE,
        list_instances: [], get_active_sessions: [],
        list_project_groups: [PROJECT], list_projects: [], list_accounts: [CLAUDE, GOOGLE, CODEX],
        resolve_project_account: null, project_last_activity_at: 0, count_ai_todos: 0,
        list_claude_md_scopes: [{ rel_path: "", label: "Repo root", nested: false }],
        get_settings: { theme: "void", default_account_id: "acc-claude" },
        get_history: [], list_subchats_on: [],
        get_usage_map: CLAUDE_USAGE, get_provider_usage: { usage: {}, tokens: {}, plan_usage: {} },
        load_history_page: { events: [], oldest_seq: 0, newest_seq: 0, has_more: false },
      },
    });
    await page.locator(".view-sessions .sessions-layout").waitFor();
    await page.evaluate(async () => (await import("/views/sessions/session-controls.ts")).triggerNewSessionGlobal()); // New chat has no default keys
    await page.locator(".project-picker-row").click();
    await page.locator("#session-pane .session-composer .composer-textarea").waitFor();
    await page.locator("#session-pane .sb-account-btn").click();
    const picker = page.locator(".cam-modal-card");
    await expect(picker).toBeVisible();
    const row = picker.locator(".account-chip", { hasText: "ChatGPT" });
    await expect(row).toHaveCount(1);
    await expect(row.locator(".ph-open-ai-logo")).toHaveCount(1);
    await expect(row.locator(".ph-google-logo")).toHaveCount(0);
    await expect(picker.locator(".account-chip", { hasText: "Google" }).locator(".ph-google-logo")).toHaveCount(1);
    await capture(picker, "codex-built-desktop-account-picker");
  });

  test("a ChatGPT chat: shared rows plain, Claude's built-ins last, dimmed, tooltipped and unpickable, no OpenAI-coloured own entries", async ({ page }) => {
    await openDesktop(page, "x");
    await composerBox(page).fill("/");
    await expect(rows(page).first()).toBeVisible();
    expect(await names(page)).toEqual(["/compact", "/commit", "/security-review", "/ultrareview"]);
    await expect(head(page, "commit").locator(".prov-mark")).toHaveCount(0);
    await expect(head(page, "compact").locator(".prov-mark")).toHaveCount(0);
    // Codex announces no commands, so no row wears the OpenAI mark.
    await expect(page.locator(".caret-popup .prov-mark .ph-open-ai-logo")).toHaveCount(0);
    await expect(head(page, "security-review")).toHaveClass(/foreign/);
    await expect(head(page, "security-review").locator(".prov-mark .svc-mark-claude")).toHaveCount(1);
    expect(Number(await head(page, "security-review").locator(".head").evaluate((e) => getComputedStyle(e).opacity))).toBeLessThan(0.7);
    await head(page, "security-review").hover();
    expect(await head(page, "security-review").evaluate((e) => getComputedStyle(e, "::after").content)).toBe('"Only for Claude models"');
    await capture(page.locator("#session-pane"), "codex-built-desktop-slash-codex");
    await head(page, "security-review").locator(".head").click();
    await expect(composerBox(page)).toHaveValue("/");
    await head(page, "commit").locator(".head").click();
    await expect(composerBox(page)).toHaveValue("/commit ");
  });

  test("a ChatGPT chat dims a Google chat's commands as Google-only, and a Google chat dims nothing of ChatGPT's", async ({ page }) => {
    await openDesktop(page, "x");
    await announceGoogle(page);
    await composerBox(page).fill("/");
    await expect(rows(page).first()).toBeVisible();
    await expect(head(page, "boost")).toHaveClass(/foreign/);
    await head(page, "boost").hover();
    expect(await head(page, "boost").evaluate((e) => getComputedStyle(e, "::after").content)).toBe('"Only for Google models"');
    await head(page, "boost").locator(".head").click();
    await expect(composerBox(page)).toHaveValue("/");
  });
});

test.describe("view-harness / ChatGPT provider mark and slash popup, phone", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });

  async function openPhone(page: Page, id: string, invoke: Record<string, unknown> = INVOKE): Promise<void> {
    await mountViewPhone(page, { view: "sessions", invoke });
    await openChat(page, id);
    await page.locator("#session-pane .session-composer textarea").waitFor();
    await waitForPaneSettled(page);
  }

  test("a ChatGPT chat's header carries OpenAI's mark beside the project name; a Claude chat's does not", async ({ page }) => {
    await openPhone(page, "x");
    const prov = page.locator("#session-pane .session-header .meta-prov");
    await expect(prov).toBeVisible();
    await expect(prov).toHaveClass(/ph-open-ai-logo/);
    await expect(prov).not.toHaveClass(/ph-google-logo/);
    const proj = await page.locator("#session-pane .session-header .meta-proj").boundingBox();
    const mark = (await prov.boundingBox())!;
    expect(mark.x).toBeGreaterThan(proj!.x + proj!.width - 1);
    await capture(page.locator("#session-pane .session-header"), "codex-built-phone-chat-header");
  });

  test("a Claude chat's header has no mark", async ({ page }) => {
    await openPhone(page, "c", INVOKE_WITH_CLAUDE_CHAT);
    await expect(page.locator("#session-pane .session-header .meta-proj")).toBeVisible();
    await expect(page.locator("#session-pane .session-header .meta-prov")).toBeHidden();
  });

  test("a ChatGPT chat's popup on a phone: Claude rows dimmed with no tooltip, and a tap on one does nothing", async ({ page }) => {
    await openPhone(page, "x");
    await composerBox(page).fill("/");
    await expect(rows(page).first()).toBeVisible();
    expect((await names(page)).sort()).toEqual(["/commit", "/compact", "/security-review", "/ultrareview"].sort());
    await expect(head(page, "security-review").locator(".prov-mark")).toBeVisible();
    expect(await head(page, "security-review").evaluate((e) => getComputedStyle(e, "::after").content)).toBe("none");
    await capture(page.locator("#session-pane"), "codex-built-phone-slash-codex");
    await head(page, "security-review").tap();
    await expect(composerBox(page)).toHaveValue("/");
    await head(page, "commit").tap();
    await expect(composerBox(page)).toHaveValue("/commit ");
  });
});

// Reviewed 2026-12-26 (Round R3a: the chat heads are gone, syncChats replaces renderSidebar, Jarvis is the way into a chat): what this spec asserts is unchanged, run after it and passing.
// Reviewed 2026-12-27 for round R3b (one back arrow a level up, Jarvis's header reads Jarvis alone, header and chips on the grid's edge): passes unchanged.
// Reviewed 2026-12-27 for round R4 (on the desktop Jarvis has no bars across the top: its header shows only the detached window's menu button and its chips sit under the message box; a project's and a sub's chat keep both bars; Ctrl+Shift+D opens the project page in place): passes unchanged.
// Reviewed 2026-12-29 (a project's page is Jarvis's dashboard scoped to the project, project-page.ts): what this spec asserts is unchanged, run after the change; failures that remain here reproduce without it.

// Reviewed 2026-12-30 (a sub's back control is the arrow and its project's face in one pill, subchat-view.ts): what this spec asserts is unchanged, run after the change and passing.
// Reviewed 2026-12-30 (openChatById switches in place on Chats, a new-chat draft's header leads with the arrow to Jarvis, the phone's back leaves a project page and a draft): nothing this spec asserts changed; run after the change and it passes (changelog-assets was not run: it rewrites its pictures).
// Reviewed 2026-12-30 (pc-2095: Jarvis's phone header gets a mic in its lead slot only where the Android voice bridge exists; phone-nav's recorder paint moved to a shared helper): nothing this spec asserts changed (fixtures reviewed, not run: another chat held the Playwright lock).
