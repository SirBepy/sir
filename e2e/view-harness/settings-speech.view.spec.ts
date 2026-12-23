// asserts: src/views/settings/subviews/speech/speech.ts, src/views/settings/subviews/speech/speech.css, src/shared/speech.ts
import { test, expect } from "@playwright/test";
import { capture, fireEvent, invokeCalls, mountView } from "./harness";

// Settings > Spoken asks: nothing is chosen until Joe picks, each voice shows pros and cons and a
// Hear it button, a pick saves `speech.voice` on top of the fresh settings, and a voice whose engine
// is not set up says so and cannot be heard.

const POCKET_PROS = "Runs on this PC, nothing is sent anywhere";
const COST = "About 4 s to render a line and about 1 GB of RAM while it does, then nothing stays loaded";
const voice = (id: string, name: string, verdict: string | null, ready: boolean, sound: string) => ({
  id, name, engine: "pocket", sound, pros: [POCKET_PROS], cons: [COST], verdict, ready,
});
const VOICES = {
  options: [
    voice("pocket:bill_boerst", "Bill Boerst", "suggested", true, "A male voice"),
    voice("pocket:alba", "Alba", "liked", true, "Sounds male to you, despite the name"),
    voice("pocket:george", "George", "liked", true, "A male voice"),
    voice("pocket:marius", "Marius", "not_for_me", true, "Raspy and distant"),
  ],
  sidecar_found: true,
  setup_command: "powershell -ExecutionPolicy Bypass -File tts-sidecar/setup.ps1",
};
const SETTINGS = { theme: "void", poll_interval_secs: 900, speech: {} };
const INVOKE = {
  get_settings: SETTINGS,
  save_settings: null,
  speech_voices: VOICES,
  speech_status: { quiet_until_ms: null, speaking: false },
  speech_preview: null,
  speech_stop: { quiet_until_ms: null, speaking: false },
  speech_quiet: { quiet_until_ms: Date.now() + 30 * 60_000, speaking: false },
};

test.describe("view-harness / Settings Spoken asks", () => {
  test("desktop: nothing chosen by default, pros and cons per voice, a pick saves on top of the fresh settings", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1100 });
    await mountView(page, { view: "settings-speech", invoke: INVOKE });
    await page.locator(".view-settings-speech .sp-voice[data-voice='pocket:alba']").waitFor();

    // No voice is chosen: the banner says so and no row is selected.
    await expect(page.locator(".sp-banner")).toContainText("No voice is chosen");
    await expect(page.locator(".sp-voice-pick[aria-checked='true']")).toHaveCount(0);
    // The Hear it button is a sibling of the radio, never inside it.
    await expect(page.locator("[role='radio'] button")).toHaveCount(0);
    await expect(page.locator("[role='radiogroup'] [role='radio']")).toHaveCount(5);

    const bill = page.locator(".sp-voice[data-voice='pocket:bill_boerst']");
    await expect(bill.locator(".sp-verdict")).toHaveText("Suggested");
    await expect(bill.locator(".sp-pro")).toContainText(POCKET_PROS);
    await expect(bill.locator(".sp-con")).toContainText("1 GB of RAM");
    await expect(page.locator(".sp-voice[data-voice='pocket:marius'] .sp-verdict")).toHaveText("Not for you");
    // A setting key never reaches the page.
    await expect(page.locator(".view-settings-speech")).not.toContainText(/speech\.voice|pocket:|piper:/);
    await capture(page.locator(".view-settings-speech"), "settings-speech-desktop");

    await page.locator(".sp-voice[data-voice='pocket:alba']").click();
    await expect(page.locator(".sp-voice-pick[data-voice='pocket:alba']")).toHaveAttribute("aria-checked", "true");
    await expect(page.locator(".sp-banner")).toHaveCount(0);
    await expect.poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: Record<string, unknown> } | undefined;
      return saved?.updated;
    }).toMatchObject({ poll_interval_secs: 900, speech: { voice: "pocket:alba" } });

    // Chosen silence is a choice too: the banner stays gone and "off" is stored.
    await page.locator(".sp-voice--off").click();
    await expect.poll(async () => {
      const saved = (await invokeCalls(page)).filter((c) => c.cmd === "save_settings").at(-1)?.args as { updated?: { speech?: { voice?: string } } } | undefined;
      return saved?.updated?.speech?.voice;
    }).toBe("off");
  });

  test("Hear it plays that voice, and a voice that needs setup cannot be heard and shows the setup command", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1100 });
    const unready = { ...VOICES, options: VOICES.options.map((o) => (o.id === "pocket:george" ? { ...o, ready: false } : o)) };
    await mountView(page, { view: "settings-speech", invoke: { ...INVOKE, speech_voices: unready } });
    await page.locator(".sp-voice[data-voice='pocket:alba']").waitFor();

    await page.locator(".sp-voice[data-voice='pocket:alba'] .sp-hear").click();
    await expect.poll(async () => (await invokeCalls(page)).filter((c) => c.cmd === "speech_preview").at(-1)?.args).toEqual({ voiceId: "pocket:alba" });

    const george = page.locator(".sp-voice[data-voice='pocket:george']");
    await expect(george.locator(".sp-needs")).toHaveText("Needs setup");
    await expect(george.locator(".sp-hear")).toBeDisabled();
    await expect(page.locator(".sp-setup-cmd code")).toContainText("tts-sidecar/setup.ps1");
    await capture(page.locator(".view-settings-speech"), "settings-speech-needs-setup");
  });

  test("a chosen voice shows no banner, and the page has no Quiet or Stop controls", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1100 });
    await mountView(page, { view: "settings-speech", invoke: { ...INVOKE, get_settings: { ...SETTINGS, speech: { voice: "pocket:bill_boerst" } } } });
    await page.locator(".sp-voice[data-voice='pocket:alba']").waitFor();
    await expect(page.locator(".sp-banner")).toHaveCount(0);
    await expect(page.locator(".sp-voice-pick[data-voice='pocket:bill_boerst']")).toHaveAttribute("aria-checked", "true");

    // Quiet lives in the modes popup and Stop is the Pause key plus a square, so neither is a row here.
    await expect(page.locator("[data-act='quiet'], [data-act='stop'], [data-act='capture']")).toHaveCount(0);
    await expect(page.locator(".view-settings-speech")).not.toContainText(/Stop key|Quiet for/);
    await capture(page.locator(".view-settings-speech"), "settings-speech-chosen");
  });

  test("the stop square shows only while a line is read, and a click stops it", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await mountView(page, { view: "settings-speech", invoke: INVOKE });
    await page.locator(".sp-voice[data-voice='pocket:alba']").waitFor();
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
});
