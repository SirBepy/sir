// asserts: src/shared/chat/dashboard/feed-contract.ts
// asserts: src/shared/chat/dashboard/dashboard-feed.ts
// asserts: src/shared/chat/dashboard/topic-model.ts

// The Feed contract as a property (pc-2006 round 2): whatever stream of events reaches the Feed, whatever Joe does to it and
// whatever his Feed settings say, nothing that needs him is ever invisible. A seeded generator written here builds 3000 streams of
// 1 to 30 steps over all sixteen kinds (several fact variants each), Joe's acts and a random `feed_kinds` map (bad keys, bad
// values, Hidden on locked kinds). Every event's class, topic and coverage is written in THIS file from how the event was built,
// never read back from the code under test; the code is asked only for the final cards.
//
//   I1 Visible   every locked-kind event no act of Joe covers is a member of a live Feed card, under every settings map.
//   I2 Accounted every event placed Feed or History is in the Feed or History; a Hidden one is in neither.
//   I3 Quiet     a History-placed event never heads a live card unless its topic holds an uncovered needs-Joe member.
//   I4 Sticky    after Close at t, a topic is live only if a needs-Joe member or an answer is newer than t.
//   I5 Lifetime  after a day change a seen card with no needs-Joe member is gone from the Feed (History holds it, I2); a seen card
//                with a needs-Joe member never fades and never leaves by time.
//
// A failure prints its seed and the stream shrunk to a minimum, so it replays as one fixture.

import { describe, it, expect } from "vitest";

const { buildTopics } = await import("../src/shared/chat/dashboard/topic-model.ts");
const { classify, applyPlacement, FINISH_CLEAN } = await import("../src/shared/chat/dashboard/feed-contract.ts");
const { asksJoe } = await import("../src/shared/chat/dashboard/topic-model.ts");

// ---- what the contract says, written out again (docs/architecture/chat-dashboard.md "Feed contract") -----------------------

const ALL = ["question", "answer", "do_this", "draft", "reminder", "problem", "release_failed", "app_problem",
  "sub_clean", "finish_notes", "release_shipped", "report", "update", "page", "self_fixed", "voice_filed"];
const LOCKED = new Set(ALL.slice(0, 8));
// Locked kinds that wait for an act of Joe's. An answer and a reminder are locked too but only inform him: a new one never
// reopens a card he closed (Joe, 2026-12-16).
const NEEDS = new Set(["question", "do_this", "draft", "problem", "release_failed", "app_problem"]);
const INFORMS = new Set(["answer", "reminder"]);
// What a muted topic still shows: its questions and its problems, failed releases and app problems included. The rest of the
// locked kinds are the news Joe's mute hides (Joe, 2026-12-11).
const MUTE_HIDES = new Set(["answer", "do_this", "draft", "reminder"]);
// Joe typing after an own message covers these (an own blocker, report, call or do_this); a sub's row is in the sub's chat.
const TYPING_COVERS = new Set(["report", "update", "do_this", "problem"]);
const DEFAULT = {
  sub_clean: "history", finish_notes: "history", release_shipped: "feed", report: "feed", update: "history", page: "feed",
  self_fixed: "history", voice_filed: "history",
};
const CHOICES = { sub_clean: ["history", "hidden"] };
const ANY = ["feed", "history", "hidden"];

function expectedPlacement(kind, map) {
  if (LOCKED.has(kind)) return "feed";
  const has = map && typeof map === "object" && Object.prototype.hasOwnProperty.call(map, kind);
  const v = has ? map[kind] : undefined;
  return (CHOICES[kind] ?? ANY).includes(v) ? v : DEFAULT[kind];
}

// ---- the events: for each kind the fact variants that make it, and the topic card they land on -------------------------------

const OWN = { id: null, name: "this chat", own: true };
const sub = (k) => ({ id: `s${k}`, name: `Sub s${k}`, own: false });
const base = (extra) => ({ tone: "primary", live: false, turn: null, cleared: null, contextKey: null, ...extra });

// kind -> variants: (k, at) => { cand fields, topic, own }
const VARIANTS = {
  question: [
    (k) => ({ cand: base({ kind: "other", topicKind: "yes_no", asks: true, tiny: { id: `t${k}`, asker: "a" }, writer: OWN }), topic: `tiny:t${k}`, own: true }),
    (k) => ({ cand: base({ kind: "other", asks: true, writer: sub(k) }), topic: `sub:s${k}`, own: false }),
    () => ({ cand: base({ kind: "other", asks: true, writer: OWN }), topic: "own:other", own: true }),
  ],
  answer: [
    () => ({ cand: base({ kind: "answer", writer: OWN }), topic: "own:answer", own: true }),
    (k) => ({ cand: base({ kind: "answer", writer: sub(k) }), topic: `sub:s${k}`, own: false }),
  ],
  do_this: [
    () => ({ cand: base({ kind: "do_this", tone: "warning", writer: OWN }), topic: "own:do_this", own: true }),
    (k) => ({ cand: base({ kind: "do_this", tone: "warning", writer: sub(k) }), topic: `sub:s${k}`, own: false }),
  ],
  draft: [
    (k) => ({ cand: base({ kind: "draft", draftId: `d${k}`, writer: OWN }), topic: `draft:d${k}`, own: true }),
    (k) => ({ cand: base({ kind: "draft", draftId: `d${k}`, writer: sub(k) }), topic: `draft:d${k}`, own: false }),
  ],
  reminder: [
    (k, at) => ({ cand: base({ kind: "other", topicKind: "reminder", reminder: { id: `r${k}`, due: at, done: false }, key: `reminder:r${k}:${at}`, writer: OWN }), topic: `reminder:r${k}:${at}`, own: true }),
  ],
  problem: [
    () => ({ cand: base({ kind: "blocker", tone: "danger", writer: OWN }), topic: "own:blocker", own: true }),
    (k) => ({ cand: base({ kind: "blocker", tone: "danger", writer: sub(k) }), topic: `sub:s${k}`, own: false }),
    () => ({ cand: base({ kind: "report", tone: "success", needsJoe: true, writer: OWN }), topic: "own:report", own: true }),
    (k) => ({ cand: base({ kind: "other", tone: "border", needsJoe: true, writer: sub(k) }), topic: `sub:s${k}`, own: false }),
  ],
  release_failed: [
    (k) => ({ cand: base({ kind: "other", tone: "danger", feedKind: "release_failed", writer: sub(k) }), topic: `sub:s${k}`, own: false }),
  ],
  app_problem: [
    () => ({ cand: base({ kind: "other", tone: "danger", feedKind: "app_problem", writer: OWN }), topic: "own:other", own: true }),
  ],
  sub_clean: [
    (k) => ({ cand: base({ kind: "other", tone: "border", cleared: FINISH_CLEAN, writer: sub(k) }), topic: `sub:s${k}`, own: false }),
  ],
  release_shipped: [
    (k) => ({ cand: base({ kind: "other", tone: "success", feedKind: "release_shipped", writer: sub(k) }), topic: `sub:s${k}`, own: false }),
  ],
  finish_notes: [
    (k) => ({ cand: base({ kind: "other", tone: "border", feedKind: "finish_notes", writer: sub(k) }), topic: `sub:s${k}`, own: false }),
  ],
  report: [
    () => ({ cand: base({ kind: "report", tone: "success", writer: OWN }), topic: "own:report", own: true }),
    (k) => ({ cand: base({ kind: "report", tone: "success", writer: sub(k) }), topic: `sub:s${k}`, own: false }),
  ],
  update: [
    () => ({ cand: base({ kind: "blocker", tone: "border", writer: OWN }), topic: "own:blocker", own: true }),
    () => ({ cand: base({ kind: "other", tone: "border", writer: OWN }), topic: "own:other", own: true }),
  ],
  page: [
    () => ({ cand: base({ kind: "preview", previewSlug: "p", writer: OWN }), topic: "own:preview", own: true }),
  ],
  self_fixed: [
    () => ({ cand: base({ kind: "other", tone: "border", feedKind: "self_fixed", writer: OWN }), topic: "own:other", own: true }),
  ],
  voice_filed: [
    () => ({ cand: base({ kind: "other", feedKind: "voice_filed", writer: OWN }), topic: "own:other", own: true }),
  ],
};

// ---- the generator ----------------------------------------------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ACTS = ["type", "answer", "close", "dayClear", "dayChange", "mute", "see"];
const BAD_VALUES = ["FEED", "", null, 3, {}, "nonsense", "Hidden", ["feed"], true];
const BAD_KEYS = ["nope", "constructor", "__proto__", "Question", "", "toString"];

function genSettings(rnd) {
  const r = rnd();
  if (r < 0.1) return undefined;
  if (r < 0.15) return null;
  const map = {};
  const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
  for (const kind of ALL) {
    const x = rnd();
    if (x < 0.4) continue;
    map[kind] = x < 0.85 ? pick(ANY) : pick(BAD_VALUES);
  }
  if (rnd() < 0.3) Object.defineProperty(map, pick(BAD_KEYS), { value: pick([...ANY, ...BAD_VALUES]), enumerable: true, configurable: true, writable: true });
  return map;
}

function genStream(rnd) {
  const n = 1 + Math.floor(rnd() * 30);
  const steps = [];
  for (let i = 0; i < n; i++) {
    if (rnd() < 0.65) steps.push({ t: "ev", kind: ALL[Math.floor(rnd() * ALL.length)], v: Math.floor(rnd() * 8), k: 1 + Math.floor(rnd() * 3) });
    else steps.push({ t: ACTS[Math.floor(rnd() * ACTS.length)], pick: Math.floor(rnd() * 8) });
  }
  return steps;
}

// ---- the model: what each event is, and whether an act of Joe's covers it ------------------------------------------------

const T0 = 1_700_000_000_000;

let agedCards = 0; // History cards the day rule moved (reason "Seen"), across the run
let heldWaiting = 0; // live needs-Joe cards seen before a day change that stayed

/** Runs one stream through the Feed's pure layers and returns the first broken invariant as words, or null. */
function violation(steps, settings) {
  const events = [];
  const topics = [];
  const typed = [];
  const closed = {}; // topic -> time of Joe's latest Close, answer or day Clear of it
  const muted = {};
  const seen = {};
  let dayStart; // the latest day change: the local midnight the Feed was last drawn after
  const dismissed = new Set();
  steps.forEach((s, i) => {
    const at = T0 + i * 1000;
    if (s.t === "ev") {
      const variants = VARIANTS[s.kind];
      const made = variants[s.v % variants.length](s.k, at);
      const key = made.cand.key ?? `e${i}`;
      events.push({ ...made, key, kind: s.kind, at, i, cand: { ...made.cand, key, verdict: s.kind, text: `${s.kind} ${i}`, at, order: i } });
      if (!topics.includes(made.topic)) topics.push(made.topic);
      return;
    }
    if (s.t === "type") { typed.push(at); return; }
    if (s.t === "dayChange") { dayStart = at; return; }
    if (topics.length === 0) return;
    const topic = topics[s.pick % topics.length];
    const hit = s.t === "dayClear" ? [topic, topics[(s.pick + 1) % topics.length]] : [topic];
    if (s.t === "close" || s.t === "answer" || s.t === "dayClear") {
      for (const t of hit) {
        closed[t] = at;
        for (const e of events) if (e.topic === t) dismissed.add(e.key);
      }
    } else if (s.t === "mute") muted[topic] = at;
    else if (s.t === "see") seen[topic] = at;
  });

  const covered = (e) => {
    if (e.own && TYPING_COVERS.has(e.kind) && typed.some((t) => t > e.at)) return true;
    if (closed[e.topic] !== undefined && (closed[e.topic] > e.at || INFORMS.has(e.kind))) return true;
    // An answer or a reminder only informs: Joe saw its card, and the next day change put it in History (R5).
    if (INFORMS.has(e.kind) && dayStart !== undefined && seen[e.topic] !== undefined && seen[e.topic] >= e.at && seen[e.topic] < dayStart) return true;
    return muted[e.topic] !== undefined && MUTE_HIDES.has(e.kind);
  };
  const byKey = new Map(events.map((e) => [e.key, e]));

  // the class of every event, told by the code, against the one it was built as
  for (const e of events) {
    if (classify(e.cand) !== e.kind) return `${e.key} was built as ${e.kind} but classify says ${classify(e.cand)}`;
    if (asksJoe(e.cand) !== NEEDS.has(e.kind)) return `${e.key} (${e.kind}) asksJoe is ${asksJoe(e.cand)}, the contract says ${NEEDS.has(e.kind)}`;
  }

  const cands = events.map((e) => ({
    ...e.cand,
    cleared: e.cand.cleared ?? (e.own && TYPING_COVERS.has(e.kind) && typed.some((t) => t > e.at) ? "You replied" : null),
  }));
  const marks = {
    dismissed, restored: new Set(),
    gone: Object.fromEntries(Object.entries(closed).map(([t, at]) => [t, { reason: "dismissed", at, batch: null }])),
    muted, seen, ...(dayStart === undefined ? {} : { dayStart }),
  };
  const state = buildTopics(applyPlacement(cands, settings), marks);

  for (const h of state.history) if (h.reason === "Seen") agedCards++;
  if (dayStart !== undefined) for (const c of state.feed) if (c.members.some((m) => NEEDS.has(byKey.get(m.key).kind)) && seen[c.key] !== undefined && seen[c.key] < dayStart) heldWaiting++;
  const liveKeys = new Set(state.feed.flatMap((c) => c.members.map((m) => m.key)));
  const anyKeys = new Set([...state.feed, ...state.history].flatMap((c) => c.rows.map((r) => r.key)));
  // A blocker waiting on a sub or ticket is an `update` that stays in the Feed until Joe picks a place for updates.
  const where = (key) => {
    const e = byKey.get(key);
    const picked = settings && Object.prototype.hasOwnProperty.call(settings, e.kind) && (CHOICES[e.kind] ?? ANY).includes(settings[e.kind]);
    return e.cand.kind === "blocker" && e.kind === "update" && !picked ? "feed" : expectedPlacement(e.kind, settings);
  };

  for (const e of events) {
    // I1
    if (LOCKED.has(e.kind) && !covered(e) && !liveKeys.has(e.key)) return `I1 Visible: ${e.key} (${e.kind}, topic ${e.topic}) needs Joe, no act of his covers it, and it is in no live card`;
    // I2
    const p = where(e.key);
    if (p !== "hidden" && !anyKeys.has(e.key)) return `I2 Accounted: ${e.key} (${e.kind}) is placed ${p} but is in neither the Feed nor History`;
    if (p === "hidden" && anyKeys.has(e.key)) return `I2 Accounted: ${e.key} (${e.kind}) is placed hidden but a card still holds it`;
  }
  for (const card of state.feed) {
    // I3
    if (!card.members.some((m) => where(m.key) === "feed")) return `I3 Quiet: live card ${card.key} holds only members placed away from the Feed`;
    if (where(card.head.key) !== "feed" && !card.members.some((m) => NEEDS.has(byKey.get(m.key).kind) && !covered(byKey.get(m.key)))) {
      return `I3 Quiet: ${card.head.key} (${byKey.get(card.head.key).kind}) is placed ${where(card.head.key)} yet heads live card ${card.key} with no uncovered needs-Joe member`;
    }
    // I4
    const tc = closed[card.key];
    // A newer answer reopens too: a chat's answers share one topic and each replies to a new thing Joe asked (2026-12-17).
    if (tc !== undefined && !card.members.some((m) => byKey.get(m.key).at > tc && (NEEDS.has(byKey.get(m.key).kind) || byKey.get(m.key).kind === "answer"))) {
      return `I4 Sticky close: topic ${card.key} was closed at step ${(tc - T0) / 1000} and is live with no needs-Joe member or answer newer than that`;
    }
    // I5
    const waits = card.members.some((m) => NEEDS.has(byKey.get(m.key).kind));
    if (card.members.some((m) => NEEDS.has(byKey.get(m.key).kind) && !covered(byKey.get(m.key))) && card.fade) return `I5 Lifetime: card ${card.key} waits on Joe and is drawn faded`;
    const newestAt = Math.max(...card.members.map((m) => byKey.get(m.key).at));
    if (!waits && dayStart !== undefined && seen[card.key] !== undefined && seen[card.key] >= newestAt && seen[card.key] < dayStart) {
      return `I5 Lifetime: card ${card.key} was seen at step ${(seen[card.key] - T0) / 1000}, nothing on it needs Joe, and it is still live after the day change at step ${(dayStart - T0) / 1000}`;
    }
  }
  return null;
}

// ---- running, shrinking, reporting --------------------------------------------------------------------------------------

function safeViolation(steps, settings) {
  try { return violation(steps, settings); } catch (err) { return `threw ${err instanceof Error ? err.message : String(err)}`; }
}

/** Drops steps and settings keys one at a time while the stream still breaks the same invariant family. */
function shrink(steps, settings, check = safeViolation) {
  const family = (v) => v?.slice(0, 2) ?? v;
  const first = check(steps, settings);
  const still = (s, m) => { const v = check(s, m); return v !== null && family(v) === family(first); };
  let cur = steps;
  let map = settings;
  for (let changed = true; changed;) {
    changed = false;
    for (let i = cur.length - 1; i >= 0; i--) {
      const next = cur.filter((_, j) => j !== i);
      if (next.length > 0 && still(next, map)) { cur = next; changed = true; }
    }
    if (map && typeof map === "object") {
      for (const k of Object.keys(map)) {
        const { [k]: _gone, ...rest } = map;
        if (still(cur, rest)) { map = rest; changed = true; }
      }
    }
    if (map !== undefined && still(cur, undefined)) { map = undefined; changed = true; }
  }
  return { steps: cur, settings: map, why: check(cur, map) };
}

const BASE_SEED = 20261216;
const STREAMS = 3000;

/** The first failing stream of a seed range, shrunk, as the message a failing test prints; null when every stream holds. */
function firstFailure(from, count) {
  for (let seed = from; seed < from + count; seed++) {
    const rnd = mulberry32(seed);
    const settings = genSettings(rnd);
    const steps = genStream(rnd);
    if (safeViolation(steps, settings) === null) continue;
    const small = shrink(steps, settings);
    const named = small.steps.map((s, i) => `  ${i}: ${JSON.stringify(s)}`).join("\n");
    return `${small.why}\nseed ${seed} (of ${from}..${from + count - 1}), shrunk to ${small.steps.length} steps:\n${named}\nfeed_kinds: ${JSON.stringify(small.settings)}`;
  }
  return null;
}

describe("the Feed contract property", () => {
  it(`holds I1 to I5 for ${STREAMS} seeded streams over all sixteen kinds, Joe's acts and random feed_kinds maps`, () => {
    const failure = firstFailure(BASE_SEED, STREAMS);
    expect(failure, failure ?? "").toBeNull();
  });

  it("generates every kind, every act and every settings shape (the property is not vacuous)", () => {
    const kinds = new Set();
    const acts = new Set();
    const shapes = new Set();
    for (let seed = BASE_SEED; seed < BASE_SEED + STREAMS; seed++) {
      const rnd = mulberry32(seed);
      const settings = genSettings(rnd);
      shapes.add(settings === undefined ? "undefined" : settings === null ? "null" : "map");
      if (settings && Object.values(settings).includes("hidden")) shapes.add("hidden");
      if (settings && Object.entries(settings).some(([k, v]) => LOCKED.has(k) && v !== "feed")) shapes.add("locked-moved");
      if (settings && Object.values(settings).some((v) => !ANY.includes(v))) shapes.add("bad-value");
      for (const s of genStream(rnd)) (s.t === "ev" ? kinds.add(s.kind) : acts.add(s.t));
    }
    expect([...kinds].sort()).toEqual([...ALL].sort());
    expect([...acts].sort()).toEqual([...ACTS].sort());
    expect([...shapes].sort()).toEqual(["bad-value", "hidden", "locked-moved", "map", "null", "undefined"]);
  });

  it("shrinks a failing stream to the few steps that break it", () => {
    const steps = [
      { t: "ev", kind: "update", v: 0, k: 1 }, { t: "ev", kind: "app_problem", v: 0, k: 1 }, { t: "see", pick: 0 },
      { t: "ev", kind: "page", v: 0, k: 2 }, { t: "type", pick: 0 }, { t: "ev", kind: "question", v: 0, k: 1 },
    ];
    const fake = (st) => (st.some((s) => s.kind === "question") && st.some((s) => s.t === "type") ? "I1 fake" : null);
    const small = shrink(steps, { question: "feed", page: "hidden" }, fake);
    expect(small.steps).toEqual([{ t: "type", pick: 0 }, { t: "ev", kind: "question", v: 0, k: 1 }]);
    expect(small.settings).toBeUndefined();
    expect(small.why).toBe("I1 fake");
  });

  it("I5 is exercised: streams of the run aged a seen quiet card into History, and held every needs-Joe card in the Feed", () => {
    // The first test above ran the 3000 streams; `agedCards` counts the History cards the day rule moved there.
    expect(agedCards).toBeGreaterThan(20);
    expect(heldWaiting).toBeGreaterThan(20);
  });
});
