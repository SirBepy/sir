// asserts: src-tauri/src/lib.rs, src-tauri/src/ipc/rodge.rs, src-tauri/src/ipc/gaming_mode.rs, src-tauri/src/ipc/message_drafts.rs, src/shared/ipc.ts

// On the desktop, `invoke("name")` goes straight to Tauri (`TauriTransport`), so a name with no
// `#[tauri::command]` in `generate_handler!` fails with "Command not found" even when the daemon has a
// method of that name: callers that catch the error show an empty state and nothing says why (2026-12-28,
// "im not getting all the questions on jarvis screen"; the sweep that day found 20 more names, 11 of them
// desktop calls: the mode popup, the rodge drafts and the Feed's Send). This is the one test that lists
// every literal invoke name in src/ against the handler list, so a new desktop call without a command is red.
//
// A name the desktop never calls (the phone's HttpTransport answers it from the daemon directly) goes in
// PHONE_ONLY with the reason, not here by habit: read the call site before adding one.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
// CRLF checkouts: normalise before matching.
const read = (p) => readFileSync(p, "utf8").replace(/\r\n/g, "\n");

const PHONE_ONLY = {
  attachment_upload_chunk: "composer-attachments.ts uploadOnPhone: the desktop pastes the whole file with paste_attachment",
  delivered_sends: "failed-sends.ts: only a phone send can be swallowed in transit, so only lostIds of a phone are asked",
  get_history_meta: "usage-history.ts persistence: only the phone keeps a usage history cache; the desktop reads the database over its pipe",
  new_session_bundle: "new-session-cache.ts remoteRead: behind isRemote(); the desktop reads each entry directly",
  request_live_usage_refresh: "api.ts refreshUsageLive: the isTauri() branch above it calls poll_now instead",
  create_project_folder: "add-project.ts: the isRemote() branch; the desktop uses its native folder picker",
  set_push_show_chat_name: "notifications.ts: the phone's own switch, behind isRemote(); the desktop saves it with settings",
  set_feed_kind: "feed-kind-write.ts: the isRemote() branch; the desktop writes the setting with updateSettings",
  set_setting: "setting-write.ts writeSetting: the isRemote() branch; the desktop writes through updateSettings",
  set_route_rule: "setting-write.ts writeRouteRule: called only from models-providers.ts onPhoneCellChange (opts.remote); the desktop writes the whole rule",
};

function walk(dir, out = []) {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|js|mjs)$/.test(f) && !/\.d\.ts$/.test(f) && !/\.(test|spec)\./.test(f)) out.push(p);
  }
  return out;
}

const INVOKE = /\binvoke\s*(?:<[^()]*?>)?\s*\(\s*["'`]([A-Za-z_0-9]+)["'`]/g;

/** Every literal `invoke("name"...)` in src/, name to the files that call it. */
function invokedNames() {
  const found = new Map();
  for (const file of walk(fileURLToPath(new URL("src", root)))) {
    for (const m of read(file).matchAll(INVOKE)) {
      if (!found.has(m[1])) found.set(m[1], new Set());
      found.get(m[1]).add(file);
    }
  }
  return found;
}

/** The names `generate_handler!` registers, as `ipc::name,` lines. */
function handlerNames() {
  const lib = read(new URL("src-tauri/src/lib.rs", root));
  return new Set([...lib.matchAll(/^\s+(?:[a-z_]+::)+([a-z_0-9]+),\s*$/gm)].map((m) => m[1]));
}

describe("every desktop invoke has a tauri command", () => {
  const found = invokedNames();
  const handlers = handlerNames();

  it("scans a believable number of invokes and handlers", () => {
    expect(found.size).toBeGreaterThan(200);
    expect(handlers.size).toBeGreaterThan(200);
  });

  it("has a generate_handler! entry for every invoke that is not on the phone-only list", () => {
    const missing = [...found.keys()]
      .filter((n) => !handlers.has(n) && !(n in PHONE_ONLY))
      .map((n) => `${n} (${[...found.get(n)].join(", ")})`);
    expect(missing, "invoke names with no #[tauri::command] registered in lib.rs").toEqual([]);
  });

  it("keeps the phone-only list honest: each name is still invoked and still has no command", () => {
    const stale = Object.keys(PHONE_ONLY).filter((n) => !found.has(n) || handlers.has(n));
    expect(stale, "drop these from PHONE_ONLY").toEqual([]);
  });
});
