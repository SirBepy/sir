// asserts: src/views/settings/subviews/speech/speech.ts, src/views/settings/subviews/speech/speech.css, src/shared/speech.ts, src/shared/speech-voices.ts
import fs from "node:fs";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { capture, fireEvent, invokeCalls, mountView, mountViewPhone } from "./harness";
import { ccValue, pickCc } from "./cc-select-pick";

// Settings > Spoken asks: the picker reads ONE hosted list (served here from a local copy through
// page.route), plays a short clip per voice only when its button is pressed, filters dozens of voices,
// sends nothing about Joe, and only the chosen voice gets the engine's one-time local setup.

const LIST_URL = "https://sirbepy.dev/sir-voices/voices.json";
const CLIP_BASE = "https://sirbepy.dev/sir-voices/clips/";
const REAL_DIR = path.resolve(process.cwd(), ".for_bepy/voice-samples/publish/sir-voices");

const NAMES = ["Alba", "Bill Boerst", "George", "Peter Yearsley", "Marius", "Anna", "Charles", "Eve", "Paul", "Stuart Bell"];
function fixtureList(count = 40) {
  const voices = Array.from({ length: count }, (_, i) => {
    const gender: string = i % 4 === 3 ? "female" : "male";
    const kokoro = i % 3 === 2;
    const key = `v${i}`;
    return {
      id: `${kokoro ? "kokoro" : "pocket"}:${key}`,
      name: i < NAMES.length ? NAMES[i] : `Voice ${i}`,
      engine: kokoro ? "kokoro" : "pocket",
      gender,
      accent: kokoro ? "British" : null,
      sound: i % 2 ? "A low voice." : "A mid-range voice.",
      pros: ["Runs on this PC"],
      cons: ["About 3 s to render a line"],
      licence: i % 5 ? "CC0-1.0" : "CC-BY-4.0",
      licence_url: "https://creativecommons.org/",
      credit: i % 5 ? "" : "Some Donor (CC BY 4.0).",
      clip: `clips/${key}.mp3`,
      bytes: 24000,
      seconds: 3,
    };
  });
  // A voice of an engine this app version cannot render: shown, but it cannot be chosen.
  voices.push({ ...voices[0]!, id: "future:one", name: "Future One", engine: "future", clip: "clips/future.mp3" });
  return { version: 1, voices };
}

/** A 3 second silent 8 kHz mono WAV: a real playable clip the page can decode. */
function silentWav(): Buffer {
  const n = 24000;
  const b = Buffer.alloc(44 + n, 0x80);
  b.write("RIFF", 0); b.writeUInt32LE(36 + n, 4); b.write("WAVE", 8); b.write("fmt ", 12);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24);
  b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write("data", 36); b.writeUInt32LE(n, 40);
  return b;
}

interface Seen {
  list: Array<{ url: string; method: string; headers: Record<string, string>; body: string | null }>;
  clips: string[];
  clipHeaders: Array<Record<string, string>>;
}

/** Serves the hosted list and clips from memory and records what the page sent. */
async function serveHosted(page: Page, list: unknown = fixtureList(), opts: { fail?: () => boolean } = {}): Promise<Seen> {
  const seen: Seen = { list: [], clips: [], clipHeaders: [] };
  await page.route(`${LIST_URL}*`, async (route) => {
    const r = route.request();
    seen.list.push({ url: r.url(), method: r.method(), headers: r.headers(), body: r.postData() });
    if (opts.fail?.()) { await route.fulfill({ status: 503, body: "down" }); return; }
    await route.fulfill({ json: list, headers: { "access-control-allow-origin": "*" } });
  });
  await page.route(`${CLIP_BASE}**`, async (route) => {
    seen.clips.push(route.request().url());
    seen.clipHeaders.push(route.request().headers());
    await route.fulfill({ body: silentWav(), contentType: "audio/wav", headers: { "access-control-allow-origin": "*" } });
  });
  return seen;
}

const ENGINES = (ready: { pocket: boolean; kokoro: boolean }) => [
  { engine: "pocket", ready: ready.pocket, command: "powershell -ExecutionPolicy Bypass -File tts-sidecar/setup.ps1 -Engine pocket", size: "a few hundred MB" },
  { engine: "kokoro", ready: ready.kokoro, command: "powershell -ExecutionPolicy Bypass -File tts-sidecar/setup.ps1 -Engine kokoro", size: "about 120 MB" },
  { engine: "piper", ready: true, command: "", size: "nothing to download" },
];
const MARKS = [{ id: "pocket:v1", verdict: "suggested" }, { id: "pocket:v0", verdict: "liked" }, { id: "pocket:v4", verdict: "not_for_me" }];
const LOCAL = (ready = { pocket: false, kokoro: false }) => ({ engines: ENGINES(ready), marks: MARKS, sidecar_found: true });
const SETTINGS = { theme: "void", poll_interval_secs: 900, speech: {} };
const INVOKE = (over: Record<string, unknown> = {}) => ({
  get_settings: SETTINGS,
  save_settings: null,
  speech_voices: LOCAL(),
  speech_status: { quiet_until_ms: null, speaking: false },
  speech_preview: null,
  speech_stop: { quiet_until_ms: null, speaking: false },
  ...over,
});

const row = (page: Page, id: string) => page.locator(`.view-settings-speech .sp-voice[data-id='${id}']`);

test.describe("view-harness / Settings Spoken asks", () => {
  test("desktop: dozens of voices scroll in their own box, nothing is chosen, a clip is fetched only when pressed, a pick saves", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1100 });
    const seen = await serveHosted(page);
    await mountView(page, { view: "settings-speech", invoke: INVOKE() });
    await row(page, "kokoro:v2").waitFor();

    await expect(page.locator(".sp-banner")).toContainText("No voice is chosen");
    await expect(page.locator(".sp-count")).toHaveText("41 of 41");
    // 41 hosted rows plus the pinned "No spoken asks": the list scrolls inside its own box.
    await expect(page.locator("[role='radiogroup'] [role='radio']")).toHaveCount(42);
    const box = await page.locator(".sp-list").evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, overflowY: getComputedStyle(el).overflowY }));
    expect(box.overflowY).toBe("auto");
    expect(box.scroll).toBeGreaterThan(box.client);
    // A Hear it button is a sibling of the radio, never inside it.
    await expect(page.locator("[role='radio'] button")).toHaveCount(0);

    // What the page itself knows about Joe stays local: his marks are drawn over the hosted list.
    await expect(row(page, "pocket:v1").locator(".sp-verdict")).toHaveText("Suggested");
    await expect(row(page, "pocket:v0").locator(".sp-verdict")).toHaveText("You liked it");
    await expect(row(page, "pocket:v4").locator(".sp-verdict")).toHaveText("Not for you");
    await expect(row(page, "pocket:v0").locator(".sp-pro")).toContainText("Runs on this PC");
    await expect(row(page, "pocket:v0").locator(".sp-con")).toContainText("About 3 s");
    await expect(row(page, "pocket:v0").locator(".sp-credit")).toContainText("CC BY 4.0");
    await expect(page.locator(".view-settings-speech")).not.toContainText(/speech\.voice|clips\//);

    // The list was fetched once as a bare GET: no body, no query, no cookie, no referrer, no id of Joe's.
    expect(seen.list).toHaveLength(1);
    const req = seen.list[0]!;
    expect(req.method).toBe("GET");
    expect(req.url).toBe(LIST_URL);
    expect(req.body).toBeNull();
    expect(req.headers["cookie"]).toBeUndefined();
    expect(req.headers["referer"]).toBeUndefined();
    expect(req.headers["authorization"]).toBeUndefined();
    // No model, no clip, no local call before anything is pressed.
    expect(seen.clips).toHaveLength(0);
    expect((await invokeCalls(page)).filter((c) => c.cmd === "speech_preview")).toHaveLength(0);
    await capture(page.locator(".view-settings-speech"), "settings-speech-desktop-list");

    // Pressing Hear it fetches that one clip, and a second press stops it.
    await row(page, "kokoro:v2").locator(".sp-hear").click();
    await expect.poll(() => seen.clips).toEqual([`${CLIP_BASE}v2.mp3`]);
    // The clip is an anonymous media request: no cookie, no login header.
    expect(seen.clipHeaders[0]?.["cookie"]).toBeUndefined();
    expect(seen.clipHeaders[0]?.["authorization"]).toBeUndefined();
    await expect(row(page, "kokoro:v2").locator(".sp-hear")).toContainText(/Loading|Stop/);
    await row(page, "kokoro:v2").locator(".sp-hear").click();
    await expect(row(page, "kokoro:v2").locator(".sp-hear")).toContainText("Hear it");
    expect((await invokeCalls(page)).filter((c) => c.cmd === "speech_preview")).toHaveLength(0);

    await row(page, "pocket:v0").click();
    await expect(page.locator(".sp-voice-pick[data-voice='pocket:v0']")).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".sp-banner")).toHaveCount(0);
    await expect.poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: Record<string, unknown> } | undefined;
      return saved?.updated;
    }).toMatchObject({ poll_interval_secs: 900, speech: { voice: "pocket:v0" } });

    await page.locator(".sp-voice--off").click();
    await expect.poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: { speech?: { voice?: string } } } | undefined;
      return saved?.updated?.speech?.voice;
    }).toBe("off");
  });

  test("search and the gender filter narrow the list, and an empty result says so", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1100 });
    await serveHosted(page);
    await mountView(page, { view: "settings-speech", invoke: INVOKE() });
    await row(page, "kokoro:v2").waitFor();

    await page.locator(".sp-search").fill("alba");
    await expect(page.locator(".sp-list .sp-voice")).toHaveCount(1);
    await expect(page.locator(".sp-count")).toHaveText("1 of 41");
    await page.locator(".sp-search").fill("kokoro british");
    await expect(page.locator(".sp-list .sp-voice").first()).toContainText("Kokoro");
    await page.locator(".sp-search").fill("");

    await pickCc(page.locator(".sp-gender"), "female");
    await expect.poll(() => ccValue(page.locator(".sp-gender"))).toBe("female");
    const female = await page.locator(".sp-list .sp-voice").count();
    expect(female).toBeGreaterThan(0);
    expect(female).toBeLessThan(20);
    await expect(page.locator(".sp-list .sp-voice .sp-tag", { hasText: /^Male$/ })).toHaveCount(0);

    await page.locator(".sp-search").fill("zzzzzz");
    await expect(page.locator(".sp-list")).toContainText("No voice matches that.");
    await expect(page.locator(".sp-search")).toBeFocused();
  });

  test("a voice of an engine this app cannot render is shown but cannot be chosen", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1100 });
    await serveHosted(page);
    await mountView(page, { view: "settings-speech", invoke: INVOKE() });
    const future = row(page, "future:one");
    await future.waitFor();
    await expect(future.locator(".sp-needs")).toHaveText("Needs a newer app");
    await future.locator(".sp-voice-pick").click({ force: true });
    await expect(page.locator(".sp-banner")).toHaveCount(1);
    // The app saves its own defaults at boot; what must never be saved is that voice as the choice.
    const saves = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings") as Array<{ args?: { updated?: { speech?: { voice?: string } } } }>;
    expect(saves.some((c) => c.args?.updated?.speech?.voice)).toBe(false);
    // It still has a sample to hear: hearing needs no engine.
    await expect(future.locator(".sp-hear")).toBeEnabled();
  });

  test("only the chosen voice gets setup: a command to copy until its engine is ready, then a test button", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1100 });
    await serveHosted(page);
    await mountView(page, { view: "settings-speech", invoke: INVOKE({ get_settings: { ...SETTINGS, speech: { voice: "kokoro:v2" } } }) });
    await row(page, "kokoro:v2").waitFor();
    await expect(page.locator(".sp-banner")).toHaveCount(0);
    await expect(page.locator(".sp-setup-cmd code")).toContainText("setup.ps1 -Engine kokoro");
    await expect(page.locator(".sp-setup")).toContainText("about 120 MB");
    await capture(page.locator(".view-settings-speech"), "settings-speech-needs-setup");

    // Ready: the block says so and offers the one local render.
    const p2 = await page.context().newPage();
    await p2.setViewportSize({ width: 900, height: 900 });
    await serveHosted(p2);
    await mountView(p2, { view: "settings-speech", invoke: INVOKE({ speech_voices: LOCAL({ pocket: true, kokoro: true }), get_settings: { ...SETTINGS, speech: { voice: "pocket:v0" } } }) });
    await p2.locator(".sp-setup--ready").waitFor();
    await expect(p2.locator(".sp-setup--ready")).toContainText("is set up on this PC");
    await p2.locator("[data-act='test']").click();
    await expect.poll(async () => (await invokeCalls(p2)).filter((c) => c.cmd === "speech_preview").at(-1)?.args).toEqual({ voiceId: "pocket:v0" });
    await p2.close();
  });

  test("a list that cannot be fetched says so and offers Try again", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    let down = true;
    const seen = await serveHosted(page, fixtureList(), { fail: () => down });
    await mountView(page, { view: "settings-speech", invoke: INVOKE() });
    await page.locator("[data-act='retry']").waitFor();
    await expect(page.locator(".sp-list")).toContainText("Could not reach the voice list");
    // The pinned "No spoken asks" choice still works with the list down.
    await expect(page.locator(".sp-voice--off")).toBeVisible();
    down = false;
    await page.locator("[data-act='retry']").click();
    await row(page, "kokoro:v2").waitFor();
    expect(seen.list).toHaveLength(2);
    await expect(page.locator("[data-act='retry']")).toHaveCount(0);
  });

  test("the page has no Quiet or Stop controls", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 900 });
    await serveHosted(page);
    await mountView(page, { view: "settings-speech", invoke: INVOKE({ get_settings: { ...SETTINGS, speech: { voice: "pocket:v0" } } }) });
    await row(page, "pocket:v0").waitFor();
    await expect(page.locator("[data-act='quiet'], [data-act='stop'], [data-act='capture']")).toHaveCount(0);
    await expect(page.locator(".view-settings-speech")).not.toContainText(/Stop key|Quiet for/);
  });

  test("phone: the list scrolls in its box and a clip plays from the phone page", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const seen = await serveHosted(page);
    await mountViewPhone(page, { view: "settings-speech", invoke: INVOKE() });
    await row(page, "kokoro:v2").waitFor();
    const box = await page.locator(".sp-list").evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
    expect(box.scroll).toBeGreaterThan(box.client);
    const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflowX).toBeLessThanOrEqual(0);
    await row(page, "kokoro:v2").locator(".sp-hear").click();
    await expect.poll(() => seen.clips).toEqual([`${CLIP_BASE}v2.mp3`]);
    await capture(page, "settings-speech-phone-list");
  });

  test("the stop square shows only while a line is read, and a click stops it", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await serveHosted(page);
    await mountView(page, { view: "settings-speech", invoke: INVOKE() });
    await row(page, "kokoro:v2").waitFor();
    await expect(page.locator("#speech-stop-square")).toHaveCount(0);
    await fireEvent(page, "speech-speaking", [{ on: true }]);
    const square = page.locator("#speech-stop-square");
    await expect(square).toBeVisible();
    await expect.poll(async () => Number(await square.evaluate((el) => getComputedStyle(el).opacity))).toBe(1);
    await capture(page, "settings-speech-stop-square");
    await square.click();
    await expect.poll(async () => (await invokeCalls(page)).some((c) => c.cmd === "speech_stop")).toBe(true);
    await fireEvent(page, "speech-speaking", [{ on: false }]);
    await expect(square).toHaveCount(0);
  });

  // The real list, once the clips are rendered (a git-ignored folder, so this runs on the machine
  // that rendered them): every row parses and the picture of the page on the real 32 voices is taken.
  test("the real rendered list loads in the picker", async ({ page }) => {
    test.skip(!fs.existsSync(path.join(REAL_DIR, "voices.json")), "the rendered clips live in .for_bepy and exist only where they were rendered");
    await page.setViewportSize({ width: 900, height: 1000 });
    const real = JSON.parse(fs.readFileSync(path.join(REAL_DIR, "voices.json"), "utf8")) as { voices: Array<{ id: string; clip: string }> };
    await page.route(`${LIST_URL}*`, (route) => route.fulfill({ json: real, headers: { "access-control-allow-origin": "*" } }));
    const served: string[] = [];
    await page.route(`${CLIP_BASE}**`, async (route) => {
      const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
      served.push(name);
      await route.fulfill({ body: fs.readFileSync(path.join(REAL_DIR, "clips", name)), contentType: "audio/mpeg", headers: { "access-control-allow-origin": "*" } });
    });
    const marks = [
      { id: "pocket:bill_boerst", verdict: "suggested" }, { id: "pocket:alba", verdict: "liked" }, { id: "pocket:george", verdict: "liked" },
      { id: "pocket:peter_yearsley", verdict: "liked" }, { id: "pocket:charles", verdict: "not_for_me" }, { id: "pocket:marius", verdict: "not_for_me" },
    ];
    await mountView(page, { view: "settings-speech", invoke: INVOKE({ speech_voices: { ...LOCAL(), marks } }) });
    await page.locator(".sp-list .sp-voice").first().waitFor();
    await expect(page.locator(".sp-list .sp-voice")).toHaveCount(real.voices.length);
    await expect(page.locator(".sp-count")).toHaveText(`${real.voices.length} of ${real.voices.length}`);
    await page.locator(".sp-list .sp-voice .sp-hear").first().click();
    await expect.poll(() => served.length).toBe(1);
    await capture(page, "settings-speech-real-list");
  });
});
