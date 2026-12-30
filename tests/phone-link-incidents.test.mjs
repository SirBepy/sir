// The incidents reader turns the PC tracker's pc-watch.jsonl (daemon/link_watch/) and
// the phone's [phone-link] lines into one row per vanish with its verdict, and a count
// per verdict per day: the table a chat reads instead of the raw files
// (docs/architecture/phone-link.md).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseWatchLines, incidents, byDay, relayName, run, formatIncidents, phoneState } from "../scripts/phone-link-incidents.mjs";
import { parseJournalLines } from "../scripts/phone-link-scoreboard.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const WATCH = path.join(here, "fixtures", "phone-link-incidents", "pc-watch.jsonl");
const LOG = path.join(here, "fixtures", "phone-link-incidents", "daemon-log.txt");
const read = (f) => fs.readFileSync(f, "utf8").split(/\r?\n/);
const records = parseWatchLines(read(WATCH));
const phone = parseJournalLines(read(LOG));
const rows = incidents(records, phone);

describe("reading pc-watch.jsonl", () => {
  it("skips a line cut short and counts a record written twice once", () => {
    expect(records.filter((r) => r.t === "sample")).toHaveLength(3);
    expect(records.some((r) => r.t === "incident_cl")).toBe(false);
    expect(records.at(-1).t).toBe("incident_open");
  });

  it("names a relay by its host's first label", () => {
    expect(relayName("https://use1-1.relay.n0.iroh.link./")).toBe("use1-1");
    expect(relayName(undefined)).toBeNull();
  });
});

describe("one row per incident", () => {
  it("takes the verdict, duration and PC state from the close record", () => {
    expect(rows.map((r) => [r.id, r.verdict, r.ended])).toEqual([
      ["1798282800-1", "pc_network", "resumed"],
      ["1798286400-2", "phone_hidden", "fresh"],
      ["1798329000-1", "pc_off", "cut"],
      ["1798362000-1", "still_open", "still_open"],
    ]);
    expect(rows[0]).toMatchObject({ gone_ms: 37000, gw_rtt_p50_ms: 640, gw_loss_pct: 7, relay: "use1-1", backup: ["rclone"], cause: "detached" });
  });

  it("reads an incident open when the next daemon start came as pc_off, and one with no start after it as still open", () => {
    expect(rows[2]).toMatchObject({ gone_ms: Date.parse("2026-12-27T08:00:00Z") - Date.parse("2026-12-26T23:50:00Z"), close_reason: "connection lost" });
    expect(rows[3].gone_ms).toBeNull();
  });

  it("adds the phone's own state: hidden, network type and Doze, when its lines say so", () => {
    expect(rows[0]).toMatchObject({ phone_hidden: false, phone_net: "wifi", phone_doze: null });
    // The tracker did not learn this incident's device; the only phone in the log is read.
    expect(rows[1]).toMatchObject({ phone_hidden: true, phone_net: "cell", phone_doze: true });
    expect(rows[1].phone_events).toEqual(["hidden", "net", "visible"]);
  });

  it("leaves the phone columns empty without phone lines", () => {
    const [r] = incidents(records);
    expect(r).toMatchObject({ phone_hidden: null, phone_net: null, phone_doze: null, phone_events: [] });
  });

  it("reads Doze from any of the shapes a phone line takes", () => {
    const ev = (kind, detail) => [{ ms: 1_000, src: "t", kind, detail }];
    for (const [kind, detail] of [["doze", "on"], ["power", "doze_mode=on"], ["power", "device_idle=true"], ["power", "deviceIdle enter"], ["dozing", "start"]]) {
      expect(phoneState(ev(kind, detail), 0, 2_000, 1_000).doze, `${kind} ${detail}`).toBe(true);
    }
    expect(phoneState(ev("doze", "off"), 0, 2_000, 1_000).doze).toBe(false);
    expect(phoneState(ev("net", "wifi"), 0, 2_000, 1_000).doze).toBeNull();
  });

  it("filters by device, by the 8-character prefix too", () => {
    expect(incidents(records, phone, { dev: "5119c3c7" }).map((r) => r.id)).toEqual(["1798282800-1"]);
  });

  it("prints a table with every incident", () => {
    const out = formatIncidents(rows).split("\n");
    expect(out[0]).toMatch(/^when \(UTC\)\s+dev\s+cause\s+gone s/);
    expect(out[1]).toContain("2026-12-26 11:00:00");
    expect(out[1]).toContain("pc_network");
    expect(out).toHaveLength(5);
  });
});

describe("--by day", () => {
  it("counts verdicts, returns and gone seconds per UTC day, with the PC's start, stop and sleep marks", () => {
    const [d26, d27] = byDay(rows, records);
    expect(d26).toMatchObject({
      day: "2026-12-26",
      incidents: 3,
      pc_network: 1,
      phone_hidden: 1,
      pc_off: 1,
      unknown: 0,
      back: 2,
      not_back: 1,
      gone_s: 37 + 300 + 29400,
      gone_p50_s: 300,
      gone_max_s: 29400,
      pc_starts: 2,
      pc_starts_unclean: 1,
      pc_stops: 1,
      pc_sleeps: 0,
    });
    expect(d27).toMatchObject({ day: "2026-12-27", incidents: 1, still_open: 1, gone_p50_s: null, pc_starts: 1, pc_starts_unclean: 1, pc_stops: 0, pc_sleeps: 1 });
  });
});

describe("the command line", () => {
  it("reads the given files and filters by --since", () => {
    const json = JSON.parse(run(["--watch", WATCH, "--log", LOG, "--since", "2026-12-26T12:00:00Z", "--json"]));
    expect(json.map((r) => r.verdict)).toEqual(["phone_hidden", "pc_off", "still_open"]);
  });

  it("prints the day table", () => {
    const out = run(["--watch", WATCH, "--log", LOG, "--by", "day"]);
    expect(out.split("\n")[0]).toMatch(/^day \(UTC\)\s+incidents\s+pc_off\s+phone_hidden/);
    expect(out).toContain("2026-12-27");
  });

  it("says so when there is no tracker file yet", () => {
    expect(run(["--watch", path.join(here, "fixtures", "phone-link-incidents", "missing.jsonl"), "--log", LOG])).toMatch(/^no incidents in range/);
  });

  it("refuses a bucket other than day", () => {
    expect(() => run(["--by", "hour"])).toThrow(/--by is day/);
  });
});
