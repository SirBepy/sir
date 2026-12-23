// asserts: src/shared/speech-voices.ts
// @vitest-environment jsdom
// The hosted voice list of Settings > Spoken asks: what a list file may carry, where a clip may
// come from, that the fetch sends nothing about Joe, how search and the gender filter narrow it,
// and that one clip plays at a time.

import { describe, it, expect, vi } from "vitest";
import {
  VOICE_LIST_URL, clipUrlFor, createClipPlayer, fetchVoiceList, filterVoices, parseVoiceList,
} from "../src/shared/speech-voices.ts";

const row = (over = {}) => ({
  id: "pocket:alba", name: "Alba", engine: "pocket", gender: "male", accent: null, sound: "A mid-range voice.",
  pros: ["Runs on this PC"], cons: ["About 3 s to render"], licence: "CC-BY-4.0",
  licence_url: "https://creativecommons.org/licenses/by/4.0/", credit: "Alba MacKenna (CC BY 4.0).",
  clip: "clips/pocket-alba.mp3", bytes: 24141, seconds: 3.5, ...over,
});

describe("clipUrlFor", () => {
  it("resolves a relative clip against the list's own folder", () => {
    expect(clipUrlFor("clips/a.mp3", VOICE_LIST_URL)).toBe("https://sirbepy.dev/sir-voices/clips/a.mp3");
  });
  it("refuses another host, a plain http link and a script link", () => {
    expect(clipUrlFor("https://evil.example/a.mp3", VOICE_LIST_URL)).toBeNull();
    expect(clipUrlFor("//evil.example/a.mp3", VOICE_LIST_URL)).toBeNull();
    expect(clipUrlFor("http://sirbepy.dev/sir-voices/a.mp3", VOICE_LIST_URL)).toBeNull();
    expect(clipUrlFor("javascript:alert(1)", VOICE_LIST_URL)).toBeNull();
  });
});

describe("parseVoiceList", () => {
  it("keeps a good row and reads its fields", () => {
    const [v] = parseVoiceList({ voices: [row()] });
    expect(v).toMatchObject({ id: "pocket:alba", name: "Alba", gender: "male", licence: "CC-BY-4.0", seconds: 3.5 });
    expect(v.clipUrl).toBe("https://sirbepy.dev/sir-voices/clips/pocket-alba.mp3");
  });
  it("drops a row with a bad id, no name, a foreign clip or a repeated id", () => {
    const out = parseVoiceList({
      voices: [
        row(), row({ id: "pocket:alba" }), row({ id: "Bad Id" }), row({ id: "pocket:x", name: "" }),
        row({ id: "pocket:y", clip: "https://evil.example/y.mp3" }), row({ id: "kokoro:am_adam", name: "Adam" }),
      ],
    });
    expect(out.map((v) => v.id)).toEqual(["pocket:alba", "kokoro:am_adam"]);
  });
  it("takes the engine from the id's prefix and drops a key longer than the app resolves", () => {
    const out = parseVoiceList({
      voices: [
        row({ id: "future:x", engine: "pocket" }), row({ id: "pocket:y", engine: "future" }),
        row({ id: `pocket:${"a".repeat(41)}` }), row({ id: `pocket:${"a".repeat(40)}` }),
      ],
    });
    expect(out.map((v) => [v.id.slice(0, 9), v.engine])).toEqual([["future:x", "future"], ["pocket:y", "pocket"], ["pocket:aa", "pocket"]]);
  });
  it("treats anything that is not a list as empty and an unknown gender as unknown", () => {
    expect(parseVoiceList(null)).toEqual([]);
    expect(parseVoiceList({ voices: "x" })).toEqual([]);
    expect(parseVoiceList({ voices: [row({ gender: "robot" })] })[0].gender).toBe("unknown");
  });
});

describe("fetchVoiceList", () => {
  it("is a plain GET with no cookie and no referrer, and nothing else", async () => {
    const f = vi.fn(async () => ({ ok: true, json: async () => ({ voices: [row()] }) }));
    const out = await fetchVoiceList(VOICE_LIST_URL, f);
    expect(out).toHaveLength(1);
    expect(f).toHaveBeenCalledTimes(1);
    const [url, init] = f.mock.calls[0];
    expect(url).toBe(VOICE_LIST_URL);
    expect(init).toEqual({ method: "GET", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-cache", signal: expect.any(AbortSignal) });
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
  });
  it("throws on a bad status so the page can offer a retry", async () => {
    await expect(fetchVoiceList(VOICE_LIST_URL, async () => ({ ok: false, status: 503 }))).rejects.toThrow(/503/);
  });
});

describe("filterVoices", () => {
  const voices = parseVoiceList({
    voices: [
      row(),
      row({ id: "pocket:anna", name: "Anna", gender: "female", sound: "A fairly high voice." }),
      row({ id: "kokoro:bm_george", name: "George", engine: "kokoro", accent: "British", sound: "A mid-range voice, British English." }),
    ],
  });
  it("narrows by every word typed, over name, accent, engine and sound", () => {
    expect(filterVoices(voices, { query: "", gender: "all" })).toHaveLength(3);
    expect(filterVoices(voices, { query: "brit", gender: "all" }).map((v) => v.name)).toEqual(["George"]);
    expect(filterVoices(voices, { query: "kokoro mid", gender: "all" }).map((v) => v.name)).toEqual(["George"]);
    expect(filterVoices(voices, { query: "ANNA", gender: "all" }).map((v) => v.name)).toEqual(["Anna"]);
    expect(filterVoices(voices, { query: "zzz", gender: "all" })).toEqual([]);
  });
  it("narrows by gender, and a voice of unknown gender shows only under All", () => {
    expect(filterVoices(voices, { query: "", gender: "female" }).map((v) => v.name)).toEqual(["Anna"]);
    expect(filterVoices(voices, { query: "", gender: "male" })).toHaveLength(2);
    const odd = parseVoiceList({ voices: [row({ gender: "unknown" })] });
    expect(filterVoices(odd, { query: "", gender: "male" })).toEqual([]);
    expect(filterVoices(odd, { query: "", gender: "all" })).toHaveLength(1);
  });
});

describe("createClipPlayer", () => {
  const voices = parseVoiceList({ voices: [row(), row({ id: "pocket:anna", name: "Anna", clip: "clips/pocket-anna.mp3" })] });
  const made = [];
  class FakeAudio {
    constructor() { this.paused = false; made.push(this); }
    play() { return Promise.resolve(); }
    pause() { this.paused = true; }
    load() {}
    removeAttribute() { this.src = ""; }
  }

  it("plays one clip at a time, fetches only on press, and a second press of the same voice stops it", () => {
    vi.stubGlobal("Audio", FakeAudio);
    const seen = [];
    const p = createClipPlayer((s) => seen.push(s), () => {});
    expect(made).toHaveLength(0);
    p.toggle(voices[0]);
    expect(made).toHaveLength(1);
    expect(made[0].src).toBe(voices[0].clipUrl);
    expect(made[0].crossOrigin).toBe("anonymous");
    expect(p.state()).toEqual({ id: "pocket:alba", status: "loading" });
    made[0].onplaying();
    expect(p.state()).toEqual({ id: "pocket:alba", status: "playing" });
    p.toggle(voices[1]);
    expect(made[0].paused).toBe(true);
    expect(p.state()).toEqual({ id: "pocket:anna", status: "loading" });
    p.toggle(voices[1]);
    expect(p.state()).toBeNull();
    vi.unstubAllGlobals();
  });

  it("reports a clip that cannot load, once, and goes idle", () => {
    vi.stubGlobal("Audio", FakeAudio);
    made.length = 0;
    const onError = vi.fn();
    const p = createClipPlayer(() => {}, onError);
    p.toggle(voices[0]);
    const first = made[0];
    first.onerror();
    first.onerror?.();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(voices[0]);
    expect(p.state()).toBeNull();
    vi.unstubAllGlobals();
  });

  it("a clip that ends goes idle without an error", () => {
    vi.stubGlobal("Audio", FakeAudio);
    made.length = 0;
    const onError = vi.fn();
    const p = createClipPlayer(() => {}, onError);
    p.toggle(voices[0]);
    made[0].onplaying();
    made[0].onended();
    expect(p.state()).toBeNull();
    expect(onError).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
