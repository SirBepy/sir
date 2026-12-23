// The hosted voice list for Settings > Spoken asks (docs/architecture/speech.md, "Hosted sample
// clips"): one JSON file on Joe's site with dozens of licence-cleared voices and a short sample
// clip each, so the picker plays them with no model downloaded. Pure parsing, filtering and a
// one-clip-at-a-time player; the page draws them.

/** The one file the picker fetches. A plain GET: no cookie, no referrer, no id, nothing about Joe. */
export const VOICE_LIST_URL = "https://sirbepy.dev/sir-voices/voices.json";

/** An engine the app knows how to render locally; a hosted voice of another engine cannot be chosen. */
export const LOCAL_ENGINES: readonly string[] = ["pocket", "kokoro"];

export interface HostedVoice {
  /** Stored as the choice: `<engine>:<name>`, the same id the app resolves. */
  id: string;
  name: string;
  engine: string;
  gender: "male" | "female" | "unknown";
  accent: string | null;
  sound: string;
  pros: string[];
  cons: string[];
  licence: string;
  licenceUrl: string;
  credit: string;
  /** An absolute https URL on the list's own host. */
  clipUrl: string;
  bytes: number;
  seconds: number;
}

export interface VoiceFilter {
  query: string;
  gender: "all" | "male" | "female";
}

const str = (v: unknown, max = 400): string => (typeof v === "string" ? v.slice(0, max) : "");
const strList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 300)).slice(0, 8) : [];

/** A clip may only come from the host the list came from, over https: a list file can never point the app at another server. */
export function clipUrlFor(clip: string, listUrl: string): string | null {
  try {
    const base = new URL(listUrl);
    const url = new URL(clip, base);
    if (url.protocol !== "https:" || url.origin !== base.origin) return null;
    return url.href;
  } catch {
    return null;
  }
}

/** The voices of a parsed list file. A row that is not usable is dropped, never guessed at. */
export function parseVoiceList(json: unknown, listUrl: string = VOICE_LIST_URL): HostedVoice[] {
  const rows = (json as { voices?: unknown } | null)?.voices;
  if (!Array.isArray(rows)) return [];
  const out: HostedVoice[] = [];
  const seen = new Set<string>();
  for (const r of rows as Record<string, unknown>[]) {
    const id = str(r?.id, 80);
    const name = str(r?.name, 80);
    const clipUrl = clipUrlFor(str(r?.clip, 300), listUrl);
    // The key length matches what the app resolves (catalog.rs valid_key), so a listed voice is never refused after it was chosen.
    if (!/^[a-z0-9]+:[a-z0-9_]{1,40}$/.test(id) || !name || !clipUrl || seen.has(id)) continue;
    seen.add(id);
    // The engine is the id's own prefix, the part the app resolves; a row's separate engine field cannot disagree with it.
    const engine = id.split(":")[0]!;
    const gender = r.gender === "male" || r.gender === "female" ? r.gender : "unknown";
    out.push({
      id,
      name,
      engine,
      gender,
      accent: str(r.accent, 40) || null,
      sound: str(r.sound),
      pros: strList(r.pros),
      cons: strList(r.cons),
      licence: str(r.licence, 40),
      licenceUrl: str(r.licence_url, 200),
      credit: str(r.credit),
      clipUrl,
      bytes: typeof r.bytes === "number" ? r.bytes : 0,
      seconds: typeof r.seconds === "number" ? r.seconds : 0,
    });
  }
  return out;
}

/** Fetches the list. GET only, nothing about Joe goes with it; a connection that hangs fails after 10 s so the page offers Try again. */
export async function fetchVoiceList(url: string = VOICE_LIST_URL, fetchFn: typeof fetch = fetch): Promise<HostedVoice[]> {
  const res = await fetchFn(url, {
    method: "GET", credentials: "omit", referrerPolicy: "no-referrer", cache: "no-cache", signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`the voice list answered ${res.status}`);
  return parseVoiceList(await res.json(), url);
}

/** Voices whose name, accent or sound contains every word typed, in the picked gender. */
export function filterVoices(voices: readonly HostedVoice[], f: VoiceFilter): HostedVoice[] {
  const words = f.query.toLowerCase().split(/\s+/).filter(Boolean);
  return voices.filter((v) => {
    if (f.gender !== "all" && v.gender !== f.gender) return false;
    const hay = `${v.name} ${v.accent ?? ""} ${v.engine} ${v.sound}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

export type ClipStatus = "loading" | "playing";
export interface ClipState { id: string; status: ClipStatus }

/** One clip plays at a time; pressing another voice's button stops the first. A clip is fetched only when its button is pressed. */
export function createClipPlayer(onChange: (s: ClipState | null) => void, onError: (v: HostedVoice) => void) {
  let audio: HTMLAudioElement | null = null;
  let current: ClipState | null = null;

  const set = (s: ClipState | null) => { current = s; onChange(s); };
  const release = () => {
    if (!audio) return;
    audio.onplaying = audio.onended = audio.onerror = null;
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    audio = null;
  };

  return {
    state: () => current,
    stop() { release(); set(null); },
    /** Plays the voice's clip, or stops it when it is the one already playing. */
    toggle(v: HostedVoice) {
      const same = current?.id === v.id;
      release();
      if (same) { set(null); return; }
      const a = new Audio();
      // An anonymous media request carries no cookie for the host (the list's CORS headers allow it).
      a.crossOrigin = "anonymous";
      audio = a;
      a.preload = "auto";
      a.onplaying = () => { if (audio === a) set({ id: v.id, status: "playing" }); };
      a.onended = () => { if (audio === a) { release(); set(null); } };
      a.onerror = () => { if (audio === a) { release(); set(null); onError(v); } };
      set({ id: v.id, status: "loading" });
      a.src = v.clipUrl;
      void a.play().catch(() => { if (audio === a) { release(); set(null); onError(v); } });
    },
  };
}
