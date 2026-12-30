// Phone link incidents: one row per time the phone vanished from the PC, with how
// long, how it ended and the PC's verdict, read from the tracker's
// `<data_dir>/phone-link/pc-watch.jsonl` (`daemon/link_watch/`, docs/architecture/
// phone-link.md). The phone's own `[phone-link]` lines in daemon.log add optional
// columns: whether the page was hidden when it vanished, the phone's network type and
// whether it was in Doze (the last two only once the phone journals them, round R3).
// `--by day` prints counts per verdict per UTC day instead, plus the PC's start, stop
// and sleep marks. It sits beside scripts/phone-link-scoreboard.mjs, which counts the
// phone's side per hour; this one says what failed and why.
//
//   node scripts/phone-link-incidents.mjs [--watch <file>]... [--log <file>]... [--since <ISO>] [--dev <id>] [--by day] [--json]
//
// Default files: %APPDATA%/claude-conductor/phone-link/pc-watch.jsonl.1 and pc-watch.jsonl,
// and daemon.log.1 and daemon.log beside them. Every file is read only.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseJournalLines } from "./phone-link-scoreboard.mjs";

/** The verdicts `link_watch/incident.rs` writes, in its own first-match order. */
export const VERDICTS = ["pc_off", "phone_hidden", "pc_network", "pc_relay", "phone_network", "unknown"];

/** The tracker reads the phone's lines from 2 minutes before the open to 90 s after the return; the columns use the same window. */
const BEFORE_MS = 120_000;
const AFTER_MS = 90_000;

/** The records of the tracker's files, oldest first; a line that is not JSON (a write cut by a power loss) is skipped, a record read twice counts once. */
export function parseWatchLines(lines) {
  const seen = new Set();
  const out = [];
  for (const raw of lines) {
    const l = raw.trim();
    if (!l || seen.has(l)) continue;
    seen.add(l);
    let r;
    try {
      r = JSON.parse(l);
    } catch {
      continue;
    }
    if (r && typeof r.t === "string" && Number.isFinite(r.at)) out.push(r);
  }
  out.sort((a, b) => a.at - b.at);
  return out;
}

/** `https://use1-1.relay.n0.iroh.link./` reads as `use1-1`. */
export function relayName(url) {
  if (typeof url !== "string") return null;
  const host = /^[a-z]+:\/\/([^/:]+)/i.exec(url)?.[1] ?? url;
  return host.split(".")[0] || null;
}

/** `k=v` pairs of a journal line's detail. */
function fields(detail) {
  const out = {};
  for (const part of detail.split(" ")) {
    const eq = part.indexOf("=");
    if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
  }
  return out;
}

// No word boundaries: `doze_mode`, `dozing` and `deviceIdle` are all shapes the phone's lines can take.
const DOZE = /doze|dozing|device[_ -]?idle/i;

/**
 * What the phone's own lines say about one incident: the last page visibility before it
 * vanished, the network type it named (R3's `net ... transport=` lines and `net=` fields),
 * and whether it entered Doze. Null fields mean the phone journaled nothing about it.
 */
export function phoneState(events, from, to, start) {
  let hidden = null;
  let net = null;
  let doze = null;
  const kinds = [];
  for (const e of events) {
    if (e.ms > to) break;
    if (e.src === "p" && (e.kind === "hidden" || e.kind === "visible") && e.ms <= start + 5_000) hidden = e.kind === "hidden";
    if (e.ms < from) continue;
    const f = fields(e.detail);
    if (e.kind === "net" && f.transport) net = f.transport;
    else if (f.net) net = f.net;
    if (DOZE.test(e.kind) || DOZE.test(e.detail)) {
      // `doze on`, `doze enter`, `power doze=true` are a Doze start; anything else an end.
      doze = (doze ?? false) || /\b(on|enter(ed)?|true|start)\b/i.test(`${e.kind} ${e.detail}`);
    }
    if (e.kind === "hidden" || e.kind === "visible" || e.kind === "slept" || e.kind === "offline" || e.kind === "net" || e.kind === "dial_ok" || e.kind === "dial_fail") {
      if (kinds[kinds.length - 1] !== e.kind) kinds.push(e.kind);
    }
  }
  return { hidden, net, doze, kinds };
}

const devMatches = (dev, want) => !want || (typeof dev === "string" && (dev.startsWith(want) || want.startsWith(dev)));

/**
 * One row per incident. A close record gives the verdict; an open with no close is
 * `still_open`, or `pc_off` when a later `pc_on` says the daemon was cut off with it open
 * (a power loss or a kill writes no close).
 */
export function incidents(records, phoneEvents = [], { dev = null } = {}) {
  const opens = new Map();
  const rows = [];
  for (const r of records) {
    if (r.t === "incident_open") {
      opens.set(r.id, { open: r, closed: false });
    } else if (r.t === "incident_close") {
      const o = opens.get(r.id);
      if (o) o.closed = true;
      rows.push(rowOf(r, o?.open));
    } else if (r.t === "pc_on") {
      for (const [id, o] of opens) {
        if (o.closed) continue;
        o.closed = true;
        rows.push(cutRow(o.open, r));
        opens.delete(id);
      }
    }
  }
  for (const o of opens.values()) if (!o.closed) rows.push(cutRow(o.open, null));
  const byDev = new Map();
  for (const e of phoneEvents) {
    if (!byDev.has(e.dev)) byDev.set(e.dev, []);
    byDev.get(e.dev).push(e);
  }
  return rows
    .filter((r) => devMatches(r.dev, dev))
    .sort((a, b) => a.opened_at - b.opened_at)
    .map((r) => {
      // An incident whose device the tracker did not learn reads the one phone there is, if there is exactly one.
      const list = r.dev ? (byDev.get(r.dev) ?? [...byDev].find(([d]) => devMatches(d, r.dev))?.[1] ?? []) : byDev.size === 1 ? [...byDev.values()][0] : [];
      const end = r.opened_at + (r.gone_ms ?? 0);
      const p = phoneState(list, r.opened_at - BEFORE_MS, end + AFTER_MS, r.opened_at);
      return { ...r, phone_hidden: p.hidden, phone_net: p.net, phone_doze: p.doze, phone_events: p.kinds };
    });
}

function rowOf(c, open) {
  return {
    id: c.id,
    dev: c.dev ?? null,
    session: c.session ?? open?.session ?? null,
    cause: c.cause ?? open?.cause ?? null,
    opened_at: c.opened_at ?? open?.at ?? c.at,
    gone_ms: c.gone_ms ?? null,
    ended: c.ended ?? null,
    resumed: c.resumed ?? null,
    verdict: c.verdict ?? "unknown",
    why: c.why ?? null,
    close_reason: c.close_reason ?? open?.close_reason ?? null,
    gw_rtt_p50_ms: c.gw_rtt_p50_ms ?? null,
    gw_rtt_max_ms: c.gw_rtt_max_ms ?? null,
    gw_loss_pct: c.gw_loss_pct === null || c.gw_loss_pct === undefined ? null : Math.round(c.gw_loss_pct),
    relay: relayName(c.relays?.[0]),
    relay_down_samples: c.relay_down_samples ?? 0,
    relay_samples: c.relay_samples ?? 0,
    samples: c.samples ?? 0,
    max_tx_bps: c.max_tx_bps ?? null,
    backup: c.backup ?? [],
  };
}

function cutRow(open, pcOn) {
  return {
    ...rowOf({ id: open.id, at: open.at }, open),
    gone_ms: pcOn ? pcOn.at - open.at : null,
    ended: pcOn ? "cut" : "still_open",
    verdict: pcOn ? "pc_off" : "still_open",
    why: pcOn ? "daemon cut off with the incident open, next start unclean" : "no close record yet",
  };
}

function median(sorted) {
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
}

/** Per UTC day: incidents per verdict, how long the phone was gone, and the PC's own `pc_on`, `pc_off` and `pc_sleep` marks (named apart from the `pc_off` verdict column). */
export function byDay(rows, records = []) {
  const days = new Map();
  const dayOf = (ms) => {
    const day = new Date(ms).toISOString().slice(0, 10);
    if (!days.has(day)) {
      const verdicts = Object.fromEntries([...VERDICTS, "still_open"].map((v) => [v, 0]));
      days.set(day, { day, incidents: 0, ...verdicts, back: 0, not_back: 0, gone: [], pc_starts: 0, pc_starts_unclean: 0, pc_stops: 0, pc_sleeps: 0 });
    }
    return days.get(day);
  };
  for (const r of rows) {
    const d = dayOf(r.opened_at);
    d.incidents++;
    d[r.verdict in d ? r.verdict : "unknown"]++;
    if (r.ended === "resumed" || r.ended === "fresh") d.back++;
    else d.not_back++;
    if (r.gone_ms !== null) d.gone.push(r.gone_ms / 1000);
  }
  for (const r of records) {
    if (r.t === "pc_on") {
      const d = dayOf(r.at);
      d.pc_starts++;
      // A first start ever has no record before it, so it is not counted as unclean.
      if (r.clean === false && r.last_at !== null && r.last_at !== undefined) d.pc_starts_unclean++;
    } else if (r.t === "pc_off") dayOf(r.at).pc_stops++;
    else if (r.t === "pc_sleep") dayOf(r.at).pc_sleeps++;
  }
  return [...days.values()]
    .sort((a, b) => a.day.localeCompare(b.day))
    .map(({ gone, ...d }) => {
      const s = [...gone].sort((a, b) => a - b);
      return {
        ...d,
        gone_s: Math.round(s.reduce((a, b) => a + b, 0)),
        gone_p50_s: s.length ? Math.round(median(s)) : null,
        gone_max_s: s.length ? Math.round(s[s.length - 1]) : null,
      };
    });
}

function table(cols, rows) {
  const cell = (v) => (v === null || v === undefined || v === "" ? "-" : String(v));
  const cells = rows.map((r) => cols.map(([k, , f]) => cell(f ? f(r[k], r) : r[k])));
  const widths = cols.map(([, title], i) => Math.max(title.length, ...cells.map((c) => c[i].length)));
  const line = (parts) => parts.map((p, i) => (i === parts.length - 1 ? p : p.padEnd(widths[i]))).join("  ").trimEnd();
  return [line(cols.map(([, t]) => t)), ...cells.map(line)].join("\n");
}

const yesNo = (v) => (v === null ? null : v ? "yes" : "no");

export function formatIncidents(rows) {
  return table(
    [
      ["opened_at", "when (UTC)", (v) => new Date(v).toISOString().slice(0, 19).replace("T", " ")],
      ["dev", "dev", (v) => v?.slice(0, 8)],
      ["cause", "cause"],
      ["gone_ms", "gone s", (v) => (v === null ? null : Math.round(v / 1000))],
      ["ended", "ended"],
      ["verdict", "verdict"],
      ["gw_rtt_p50_ms", "gw p50 ms"],
      ["gw_loss_pct", "gw loss %"],
      ["relay", "relay"],
      ["relay_down_samples", "relay down", (v, r) => (r.relay_samples ? `${v}/${r.relay_samples}` : null)],
      ["backup", "backup", (v) => v.join(",")],
      ["phone_hidden", "hidden", yesNo],
      ["phone_net", "phone net"],
      ["phone_doze", "doze", yesNo],
      ["why", "why"],
    ],
    rows,
  );
}

export function formatDays(days) {
  return table(
    [
      ["day", "day (UTC)"],
      ["incidents", "incidents"],
      ...VERDICTS.map((v) => [v, v]),
      ["still_open", "open"],
      ["back", "back"],
      ["not_back", "not back"],
      ["gone_s", "gone s"],
      ["gone_p50_s", "gone p50 s"],
      ["gone_max_s", "gone max s"],
      ["pc_starts", "pc starts"],
      ["pc_starts_unclean", "unclean starts"],
      ["pc_stops", "pc stops"],
      ["pc_sleeps", "pc slept"],
    ],
    days,
  );
}

function defaultDir() {
  return path.join(process.env.APPDATA ?? path.join(os.homedir(), ".config"), "claude-conductor");
}

function readLines(files, keep = () => true) {
  const out = [];
  for (const f of files) if (fs.existsSync(f)) out.push(...fs.readFileSync(f, "utf8").split(/\r?\n/).filter(keep));
  return out;
}

export function run(argv) {
  const watch = [];
  const logs = [];
  let since = 0;
  let dev = null;
  let by = null;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--watch") watch.push(argv[++i]);
    else if (a === "--log") logs.push(argv[++i]);
    else if (a === "--since") since = Date.parse(argv[++i]);
    else if (a === "--dev") dev = argv[++i];
    else if (a === "--by") by = argv[++i];
    else if (a === "--json") json = true;
    else throw new Error(`unknown argument ${a}`);
  }
  if (!Number.isFinite(since)) throw new Error("--since is not a date");
  if (by !== null && by !== "day") throw new Error("--by is day");
  const dir = defaultDir();
  const watchFiles = watch.length ? watch : [path.join(dir, "phone-link", "pc-watch.jsonl.1"), path.join(dir, "phone-link", "pc-watch.jsonl")];
  const logFiles = logs.length ? logs : [path.join(dir, "daemon.log.1"), path.join(dir, "daemon.log")];
  const records = parseWatchLines(readLines(watchFiles)).filter((r) => r.at >= since);
  const phone = parseJournalLines(readLines(logFiles, (l) => l.includes("[phone-link]")));
  const rows = incidents(records, phone, { dev });
  if (by === "day") {
    const days = byDay(rows, records);
    return json ? JSON.stringify(days, null, 2) : days.length ? formatDays(days) : `no pc-watch records in range (read ${watchFiles.join(", ")})`;
  }
  return json ? JSON.stringify(rows, null, 2) : rows.length ? formatIncidents(rows) : `no incidents in range (read ${watchFiles.join(", ")})`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) console.log(run(process.argv.slice(2)));
