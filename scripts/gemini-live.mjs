// Gemini Slice 1 live proof rig (round S1g, BILLED on the signed-in Google login, a few small Hydrogen turns).
//
//   node scripts/gemini-live.mjs <step[,step...]> [--daemon <cc-conductor-daemon.exe>] [--dummy-key] [--keep]
//        [--driver core|shim|default] [--root shim|core]
// (round K8d: `--driver` is the seeded account's driver, `default` writes none; `--root` picks the scratch folder;
// docs/architecture/chat-core.md "K8d" has the results.) Also steps: history reads either transcript kind.
//
// Steps: read, edit, shell, ask, stop, kill (starts a long turn, then kills the daemon mid-turn and exits
// without tearing the data folder down), resume (new daemon, resumes the chat of `kill`), key (shell step that
// prints whether GEMINI_API_KEY reached agy's environment), image (a pasted PNG named by a `<file:...>` mention),
// down (delete the scratch folder and transcripts).
//
// A PRIVATE daemon: its own data folder (C:\tmp\gemini-live-s1g\data, already holding the Google account the
// real add flow saved: `CC_S1G_DATA_DIR=... cargo test --lib ipc::harness::tests::live -- --ignored`), its own
// CC_DAEMON_INSTANCE and remote port, CC_DAEMON_NO_AUTOSTART. It never touches the live app or port 27183.
// Nothing of the caller's ANTHROPIC_, CLAUDE_CODE_ or CC_ variables reaches it. `--dummy-key` sets a dummy
// GEMINI_API_KEY in the daemon's env to prove it never reaches agy (the driver's env allowlist drops it).
// Teardown kills only the daemon PID this script started.
import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import zlib from "node:zlib";

const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const steps = (argv[0] || "").split(",").filter(Boolean);
const dummyKey = argv.includes("--dummy-key");
const daemonSrc = flag("--daemon");
// `--driver core|shim` (default core) is the account's `harness.driver` the rig seeds (round K8d). Since K9 the
// daemon reads every stored value as core, so `shim` only picks the old scratch root (and its instance label)
// that a shim run left behind; each root keeps its own data folder, so two proofs never share a journal or a port.
const driver = flag("--driver") || "core";
// `default` writes no `driver` key at all, which is what a stored account has: it proves the default driver.
if (!["core", "shim", "default"].includes(driver)) { console.error("--driver is core, shim or default"); process.exit(2); }
// `--root shim|core` picks the scratch root apart from the driver: `--driver core --root shim` starts a core daemon
// on the folder a shim run left behind, which is how a chat made before the flip is resumed on the core.
const rootOf = flag("--root") || driver;
const root = rootOf === "shim" ? "C:\\tmp\\gemini-live-s1g" : "C:\\tmp\\gemini-live-k8d-core";
const dataDir = path.join(root, "data");
const projectDir = path.join(root, "proj");
const binDir = path.join(root, "bin");
const stateFile = path.join(root, "state.json");
const instance = rootOf === "shim" && driver === "shim" ? "s1glive" : "k8dcore";
const MODEL = "gemini-4-hydrogen", EFFORT = "low";
const munged = (p) => p.replace(/[^A-Za-z0-9]/g, "-");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s`, ...a);
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
const results = [];
// A w x h PNG of one colour, built by hand (zlib is the only codec node ships).
function solidPng(w, h, [r, g, b]) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())]);
  const idat = zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => row)));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", Buffer.alloc(0))]);
}
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };

// The rig's own Google account row: the saved Google row of Joe's live accounts.json (models, default model;
// no token is in it, the login is agy's own under ~/.gemini) with a fresh id and an account folder inside the
// rig's scratch root, whose `projects` junction points at the shared transcripts folder like the real add's does.
// The row is rewritten on every start, so `--driver` is always the one asked for.
function seedAccount() {
  const file = path.join(dataDir, "accounts.json");
  let rows = []; try { rows = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
  let acc = rows.find((a) => a.harness);
  if (!acc) {
    const liveDir = process.env.APPDATA ? path.join(process.env.APPDATA, "claude-conductor") : null;
    const live = liveDir && JSON.parse(fs.readFileSync(path.join(liveDir, "accounts.json"), "utf8")).find((a) => a.harness && a.harness.provider !== "codex");
    if (!live) throw new Error("no Google account to copy: add one in the app (Settings > Accounts) or run the live add test");
    const id = crypto.randomUUID();
    acc = { ...live, id, config_dir: path.join(root, "account", id), chrome_profile_dir: path.join(root, "chrome-profile"), created_at: new Date().toISOString() };
  }
  acc.harness = { ...acc.harness };
  if (driver === "default") delete acc.harness.driver; else acc.harness.driver = driver;
  fs.mkdirSync(acc.config_dir, { recursive: true });
  const junction = path.join(acc.config_dir, "projects");
  if (!fs.existsSync(junction)) {
    const target = path.join(os.homedir(), ".claude", "projects");
    fs.mkdirSync(target, { recursive: true });
    fs.symlinkSync(target, junction, "junction");
  }
  fs.writeFileSync(file, JSON.stringify([acc], null, 2));
  return { id: acc.id, configDir: acc.config_dir };
}

if (steps[0] === "down") {
  const projects = path.join(os.homedir(), ".claude", "projects");
  try { for (const d of fs.readdirSync(projects)) if (d.startsWith(munged(root))) fs.rmSync(path.join(projects, d), { recursive: true, force: true }); } catch {}
  // The account folders hold a junction onto the shared transcripts folder: unlink it first (rmdir takes the
  // link, never what it points at) so no recursive delete can walk into ~/.claude/projects.
  const acctRoot = path.join(root, "account");
  try { for (const d of fs.readdirSync(acctRoot)) { try { fs.rmdirSync(path.join(acctRoot, d, "projects")); } catch {} } } catch {}
  fs.rmSync(root, { recursive: true, force: true });
  console.log("down: scratch folder and transcripts removed"); process.exit(0);
}
if (!daemonSrc || !fs.existsSync(daemonSrc)) { console.error("usage: node scripts/gemini-live.mjs <steps> --daemon <cc-conductor-daemon.exe>"); process.exit(2); }

for (const d of [dataDir, projectDir, binDir]) fs.mkdirSync(d, { recursive: true });
if (!fs.existsSync(path.join(projectDir, ".git"))) {
  fs.writeFileSync(path.join(projectDir, "notes.txt"), "The secret word is TANGERINE-42.\n");
  fs.writeFileSync(path.join(projectDir, "todo.txt"), "alpha\nbeta\n");
  const git = (...a) => spawnSync("git", ["-C", projectDir, ...a], { encoding: "utf8" });
  git("init", "-q"); git("add", "-A"); git("-c", "user.email=s1g@local", "-c", "user.name=s1g", "commit", "-q", "-m", "seed");
}
const nowIso = new Date().toISOString().replace(/\.\d+Z$/, "Z");
fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify({ projects: [{ id: "00000000-0000-4000-8000-000000000001", path: projectDir, name: "gemini-live", created_at: nowIso }] }));
fs.writeFileSync(path.join(dataDir, "remote-devices.json"), '{"devices":[],"enabled":true,"schema":1}');
const acct = seedAccount();

let daemon = null;
function killDaemon() { if (daemon && daemon.pid) spawnSync("taskkill", ["/F", "/T", "/PID", String(daemon.pid)], { stdio: "ignore" }); daemon = null; }
process.on("exit", killDaemon);
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(sig, () => { killDaemon(); process.exit(130); });

const freePort = () => new Promise((res) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const exe = path.join(binDir, "cc-conductor-daemon.exe");
fs.copyFileSync(daemonSrc, exe);
const tag = Date.now();
const logOut = fs.openSync(path.join(root, `daemon-${tag}.out.log`), "w"), logErr = fs.openSync(path.join(root, `daemon-${tag}.err.log`), "w");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() === "CLAUDE_CODE_GIT_BASH_PATH" || !/^(ANTHROPIC_|CLAUDE_CODE_|CC_|CLAUDE_CONFIG_DIR$|AWS_BEARER_TOKEN_BEDROCK$|GEMINI_|GOOGLE_)/i.test(k)));
Object.assign(env, { CC_DATA_DIR: dataDir, CC_DAEMON_INSTANCE: instance, CC_REMOTE_PORT: String(await freePort()), CC_DAEMON_NO_AUTOSTART: "1", RUST_LOG: "info" });
if (dummyKey) env.GEMINI_API_KEY = "dummy-s1g-not-a-real-key";
daemon = spawn(exe, [], { env, stdio: ["ignore", logOut, logErr], windowsHide: true });
log("daemon started, pid", daemon.pid, dummyKey ? "(dummy GEMINI_API_KEY in its env)" : "");

const pipeName = `\\\\.\\pipe\\cc-conductor-daemon-${process.env.USERNAME || "default"}-${instance}`;
const frame = (obj) => { const b = Buffer.from(JSON.stringify(obj)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]); };
let sock = null;
for (const deadline = Date.now() + 60000; !sock; await sleep(300)) {
  try { sock = await new Promise((res, rej) => { const s = createConnection(pipeName); s.once("connect", () => res(s)); s.once("error", rej); }); }
  catch (e) { if (Date.now() > deadline) throw new Error("the daemon's pipe never came up: " + e.message); }
}
const pending = new Map(); let nextId = 1; let rbuf = Buffer.alloc(0);
sock.on("data", (d) => {
  rbuf = Buffer.concat([rbuf, d]);
  while (rbuf.length >= 4 && rbuf.length >= 4 + rbuf.readUInt32BE(0)) {
    const n = rbuf.readUInt32BE(0); const msg = JSON.parse(rbuf.subarray(4, 4 + n).toString("utf8")); rbuf = rbuf.subarray(4 + n);
    const w = pending.get(msg.id); if (w) { pending.delete(msg.id); w(msg); }
  }
});
sock.write(frame({ protocol_version: 1 }));
const rpc = (method, params = {}) => new Promise((res, rej) => {
  const i = nextId++; const t = setTimeout(() => { pending.delete(i); rej(new Error(`rpc ${method} timed out`)); }, 60000);
  pending.set(i, (m) => { clearTimeout(t); m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result); });
  sock.write(frame({ jsonrpc: "2.0", id: i, method, params }));
});
for (let i = 0; i < 100 && !fs.existsSync(path.join(dataDir, `hooks_port-${instance}.txt`)); i++) await sleep(300);

// ---- helpers ----
const instRow = async (sid) => (await rpc("list_instances")).find((i) => i.session_id === sid);
const transcriptPath = (sid) => path.join(os.homedir(), ".claude", "projects", munged(projectDir), `${sid}.jsonl`);
const journalPath = (sid) => path.join(dataDir, "journal", `${sid}.jsonl`);
// A core chat's transcript is its journal (`{seq, ts, event}` lines, flushed at each turn end), read into the same
// blocks a Claude-format transcript gives, so every step checks one shape.
function journalBlocks(sid) {
  const out = [];
  let raw = ""; try { raw = fs.readFileSync(journalPath(sid), "utf8"); } catch { return out; }
  const text = (cs) => (cs || []).map((c) => c.text || "").join("");
  const calls = new Map();
  for (const l of raw.split("\n").filter(Boolean)) {
    let e; try { e = JSON.parse(l).event; } catch { continue; }
    if (!e) continue;
    const k = e.sessionUpdate;
    if (k === "_conductor/user_message") out.push({ role: "user", kind: "text", text: text(e.content) });
    else if (k === "_conductor/agent_message") out.push({ role: "assistant", kind: "text", text: text(e.content) });
    // A good turn's closing text rides on its TurnEnd (no agent_message repeats it); a failed turn's is the error.
    else if (k === "_conductor/turn_end" && e.resultText && !e.isError) out.push({ role: "assistant", kind: "text", text: e.resultText });
    else if (k === "tool_call") { const name = e._meta && e._meta.conductor && e._meta.conductor.toolName; calls.set(e.toolCallId, name); out.push({ role: "assistant", kind: "tool_use", name, input: e.rawInput }); }
    else if (k === "tool_call_update") out.push({ role: "user", kind: "tool_result", is_error: e.status === "failed", text: text(e.content) });
  }
  return out;
}
function lines(sid) { try { return fs.readFileSync(transcriptPath(sid), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } }
function blocks(sid) {
  // The chat itself says which transcript it has: a chat made on the shim keeps its Claude-format one after the flip.
  if (fs.existsSync(journalPath(sid))) return journalBlocks(sid);
  const out = [];
  for (const j of lines(sid)) {
    const c = j.message && j.message.content;
    if (typeof c === "string") { out.push({ role: j.type, kind: "text", text: c }); continue; }
    for (const b of c || []) {
      if (b.type === "text") out.push({ role: j.type, kind: "text", text: b.text });
      else if (b.type === "tool_use") out.push({ role: j.type, kind: "tool_use", name: b.name, input: b.input });
      else if (b.type === "tool_result") out.push({ role: j.type, kind: "tool_result", is_error: !!b.is_error, text: typeof b.content === "string" ? b.content : JSON.stringify(b.content) });
    }
  }
  return out;
}
const show = (sid, from = 0) => { blocks(sid).slice(from).forEach((b) => console.log("   ", b.role, b.kind, b.name || "", JSON.stringify(b.input ?? b.text ?? "").slice(0, 260), b.is_error ? "[ERROR]" : "")); };
async function waitFor(what, fn, secs = 120) {
  for (const end = Date.now() + secs * 1000; Date.now() < end; await sleep(700)) { const v = await fn(); if (v) return v; }
  throw new Error("timed out waiting for " + what);
}
// A core chat's row can go idle (the report_turn_status tool says "done") a moment before the journal's turn end is
// flushed, so the core rig also waits for the journal's last line to be a turn end before anything reads it.
// The last line alone is not enough: until this turn is flushed the last line is the PREVIOUS turn's end, so the
// journal must also hold every user message the rig sent (`sentBy`).
const sentBy = new Map();
const journalUserCount = (sid) => { try { return fs.readFileSync(journalPath(sid), "utf8").split("\n").filter((l) => l.includes('"_conductor/user_message"')).length; } catch { return 0; } };
function journalSettled(sid) {
  try {
    // The last EVENT line: an `ai-title` record (no `event`) can follow the turn end.
    const evs = fs.readFileSync(journalPath(sid), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l).event; } catch { return null; } }).filter(Boolean);
    const last = evs[evs.length - 1];
    return !!last && /turn_end|session_ended/.test(last.sessionUpdate) && journalUserCount(sid) >= (sentBy.get(sid) || 0);
  } catch { return false; }
}
const idle = async (sid, secs = 180) => {
  const r = await waitFor("the turn to end", async () => { const r = await instRow(sid); return r && !r.busy ? r : null; }, secs);
  if (fs.existsSync(journalPath(sid))) await waitFor("the journal's turn end", async () => journalSettled(sid), 30).catch(() => log("journal never settled"));
  return r;
};
const prompts = async (sid) => (await rpc("list_pending_prompts")).filter((p) => (p.payload || {}).session_id === sid || (p.payload || {}).display_session_id === sid);
const promptId = (p) => p.id || p.request_id || (p.payload || {}).id || (p.payload || {}).request_id;
async function send(sid, text) {
  await sleep(500); // busy must clear before the next send
  log("send:", text.slice(0, 90));
  sentBy.set(sid, (sentBy.has(sid) ? sentBy.get(sid) : journalUserCount(sid)) + 1);
  try { await rpc("send_message", { session_id: sid, text }); }
  catch (e) {
    // -32004 is what the desktop answers with a resume and one retry (a new daemon holds no child yet).
    if (!/-32004/.test(String(e))) throw e;
    log("no live child, resuming then retrying"); await resumeChat(sid); await rpc("send_message", { session_id: sid, text });
  }
  await waitFor("the turn to start", async () => { const r = await instRow(sid); return r && r.busy; }, 30).catch(() => {});
}
async function startChat() {
  const res = await rpc("start_session", { cwd: projectDir, model: MODEL, effort: EFFORT, account_id: acct.id, subchats_on: false, auto_accept: false });
  const st = readState(); st.sid = res.session_id; writeState(st); log("chat", st.sid); return st.sid;
}
async function resumeChat(sid) {
  const res = await rpc("start_session", { cwd: projectDir, model: MODEL, effort: EFFORT, account_id: acct.id, resume_id: sid, subchats_on: false, auto_accept: false });
  log("resumed", res.session_id); return res.session_id;
}
async function sid() { const s = readState().sid; return s || startChat(); }
// What the model said since `from`: its text lines plus what it sent through the cc_conductor `send_message` tool,
// since a Gemini model often answers through that tool and closes its turn with no text of its own.
const lastAssistantText = (id, from = 0) => blocks(id).slice(from)
  .filter((b) => b.role === "assistant" && (b.kind === "text" || (b.kind === "tool_use" && /send_message$/.test(b.name || ""))))
  .map((b) => (b.kind === "text" ? b.text : (b.input && b.input.text) || "")).join("\n");
async function answerNext(id, decide, secs = 90) {
  const p = await waitFor("a prompt card", async () => (await prompts(id))[0], secs);
  log("card:", p.event, JSON.stringify(p.payload).slice(0, 300));
  await decide(p); return p;
}

// ---- steps ----
const S = {
  async read() {
    const id = await sid(); const n = blocks(id).length;
    await send(id, "Read the file notes.txt in this folder and tell me the secret word it contains, in one short sentence.");
    const r = await idle(id); log("idle", JSON.stringify({ busy: r.busy, awaiting: r.awaiting }));
    show(id, n);
    check("READ: the answer comes from the file", /TANGERINE-42/.test(lastAssistantText(id, n)));
    check("READ: a Read tool line is in the transcript", blocks(id).slice(n).some((b) => b.kind === "tool_use" && b.name === "Read"));
    check("READ: no permission card for a read inside the project", (await prompts(id)).length === 0);
  },
  async edit() {
    // Reseeded: a reused scratch root keeps the last run's edits (stopcard leaves "gamma"), and with no "alpha" left the edit cannot land.
    const id = await sid(); const f = path.join(projectDir, "todo.txt"); fs.writeFileSync(f, "alpha\nbeta\n"); const before = fs.readFileSync(f, "utf8"); let n = blocks(id).length;
    await send(id, "Edit todo.txt: change the line 'alpha' to 'omega'. Use your file edit tool, nothing else.");
    await answerNext(id, (p) => rpc("respond_permission", { request_id: promptId(p), allow: false, message: "Denied by the S1g rig on purpose." }));
    await idle(id); show(id, n);
    check("EDIT deny: the file is unchanged", fs.readFileSync(f, "utf8") === before);
    check("EDIT deny: the tool result is an error", blocks(id).slice(n).some((b) => b.kind === "tool_result" && b.is_error));
    n = blocks(id).length;
    await send(id, "Try that edit again, same change.");
    await answerNext(id, (p) => rpc("respond_permission", { request_id: promptId(p), allow: true }));
    await idle(id); show(id, n);
    check("EDIT allow: the file changed", /omega/.test(fs.readFileSync(f, "utf8")) && !/alpha/.test(fs.readFileSync(f, "utf8")), JSON.stringify(fs.readFileSync(f, "utf8")));
  },
  async shell() {
    const id = await sid(); const n = blocks(id).length;
    await send(id, "Run the shell command: echo s1g-shell-ok   and tell me what it printed.");
    await answerNext(id, (p) => rpc("respond_permission", { request_id: promptId(p), allow: true }));
    await idle(id); show(id, n);
    check("SHELL: a Bash line and its output", blocks(id).slice(n).some((b) => b.kind === "tool_use" && b.name === "Bash") && /s1g-shell-ok/.test(lastAssistantText(id, n) + JSON.stringify(blocks(id).slice(n))));
  },
  async ask() {
    const id = await sid(); const n = blocks(id).length;
    await send(id, "Call the ask_user_question tool of the cc_conductor MCP server with exactly one question 'Pick a colour' and the options Red and Blue. After I answer, tell me which colour I picked.");
    // The desktop app tells the daemon it drew the card (`confirm_question_rendered`); without that the tool
    // answers "acknowledged: false" after 8 s, so the rig plays the client's part.
    let call = null, answered = 0;
    for (let i = 0; i < 6 && !call; i++) {
      await answerNext(id, async (p) => {
        if (p.event === "permission-requested") { await rpc("respond_permission", { request_id: promptId(p), allow: true }); return; }
        await rpc("confirm_question_rendered", { id: promptId(p), session_id: id });
        await sleep(2500); // the card is on screen; Joe answers
        const q = (p.payload.questions || [])[0] || {};
        const res = await rpc("respond_question", { request_id: promptId(p), answers: { [q.question || "Pick a colour"]: "Blue" }, session_id: id });
        log("respond_question ->", JSON.stringify(res)); call = "question"; answered = blocks(id).length;
      }, 90);
    }
    // A durable card's answer is not delivered to a waiter (`delivered: false`): the client then sends the answer
    // to the chat as its next message, which the rig does the same way.
    await idle(id); await send(id, "Pick a colour: Blue");
    await idle(id); show(id, n);
    const after = blocks(id).slice(answered);
    check("ASK: the card was raised, confirmed and answered", call === "question");
    check("ASK: the tool result was acknowledged", blocks(id).slice(n).some((b) => b.kind === "tool_result" && /"acknowledged":true/.test(b.text)));
    check("ASK: the answer reached the model as a turn and it says Blue", after.some((b) => b.role === "user" && /blue/i.test(b.text || "")) && /blue/i.test(lastAssistantText(id, answered)));
  },
  async stop() {
    const id = await sid(); const n = blocks(id).length;
    await send(id, "Write a 700 word story about a lighthouse keeper, no tools, no headings.");
    await waitFor("streamed text", async () => lastAssistantText(id, n).length > 0 || (await instRow(id)).busy === true, 60);
    await sleep(4000);
    log("cancel_turn", JSON.stringify(await rpc("cancel_turn", { session_id: id })));
    const t = Date.now(); const r = await idle(id, 60); log("idle after", Date.now() - t, "ms", JSON.stringify({ busy: r.busy, awaiting: r.awaiting })); show(id, n);
    check("STOP: the turn ended within 20 s of the Stop", Date.now() - t < 20000);
    const n2 = blocks(id).length;
    await send(id, "Say only: still here");
    await idle(id); show(id, n2);
    check("STOP: the chat takes the next message", /still here/i.test(lastAssistantText(id, n2)));
  },
  // Stop pressed while a permission card is open: the card must go, and the next request must raise a fresh one.
  async stopcard() {
    const id = await sid(); const f = path.join(projectDir, "todo.txt"); fs.writeFileSync(f, "alpha\nbeta\n"); let n = blocks(id).length;
    await send(id, "Edit todo.txt: change the line 'alpha' to 'gamma'. Use your file edit tool, nothing else.");
    const p = await waitFor("the permission card", async () => (await prompts(id))[0], 90); log("card open:", p.event, promptId(p));
    log("cancel_turn", JSON.stringify(await rpc("cancel_turn", { session_id: id })));
    const t = Date.now(); await idle(id, 60); log("idle after", Date.now() - t, "ms"); show(id, n);
    const left = await prompts(id); log("cards left after Stop:", left.length);
    check("STOPCARD: the open card is gone after Stop", left.length === 0);
    check("STOPCARD: the file was not edited", /alpha/.test(fs.readFileSync(f, "utf8")));
    n = blocks(id).length;
    await send(id, "Try that edit again.");
    let raised = null;
    try { raised = await answerNext(id, (q) => rpc("respond_permission", { request_id: promptId(q), allow: true }), 45); } catch (e) { log("no new card:", e.message); }
    await idle(id, 90); show(id, n);
    check("STOPCARD: the next request raises a fresh card (not queued behind the old one)", !!raised);
    check("STOPCARD: the allowed edit lands", /gamma/.test(fs.readFileSync(f, "utf8")), JSON.stringify(fs.readFileSync(f, "utf8")));
  },
  // Joe's rules text (his global CLAUDE.md plus the project's, imports expanded) must reach the model.
  async rules() {
    const id = await sid(); const n = blocks(id).length;
    await send(id, "Without reading any file or running any tool: from the rules you were given at the start of this chat, quote the rule about the em dash character in one sentence.");
    await idle(id); show(id, n);
    check("RULES: the model quotes the em dash rule from Joe's CLAUDE.md", /em dash/i.test(lastAssistantText(id, n)) && /never|comma|colon|hyphen/i.test(lastAssistantText(id, n)));
  },
  async history() {
    const id = await sid();
    const page = await rpc("load_history_page", { session_id: id, cwd: projectDir, message_limit: 200 });
    const kinds = {}; for (const m of page.messages || page.events || []) kinds[m.kind || m.type || "?"] = (kinds[m.kind || m.type || "?"] || 0) + 1;
    log("history page keys", Object.keys(page).join(","), JSON.stringify(kinds));
    check("HISTORY: chat::history reads the shim's transcript through the junction", JSON.stringify(page).includes("TANGERINE-42"));
    let ctx = null; try { ctx = await rpc("context_status", { session_id: id, cwd: projectDir }); } catch (e) { log("context_status:", e.message); }
    log("context_status", JSON.stringify(ctx));
    check("HISTORY: context_status resolves the transcript", !!ctx && JSON.stringify(ctx) !== "null");
    if (fs.existsSync(journalPath(id))) {
      // The percent must come from the journal's own last usage line over the account's fixed window.
      let used = null, size = null;
      try { for (const l of fs.readFileSync(journalPath(id), "utf8").split("\n").filter(Boolean)) { const e = JSON.parse(l).event; if (e && e.sessionUpdate === "usage_update") { used = e.used; size = e.size; } } } catch {}
      log("journal last usage_update", JSON.stringify({ used, size }));
      check("HISTORY(core): the journal holds the chat (user, tool and closing lines)", blocks(id).some((b) => b.role === "user" && b.kind === "text") && blocks(id).some((b) => b.kind === "tool_use") && blocks(id).some((b) => b.role === "assistant" && b.kind === "text"));
      const nums = []; (function walk(v) { if (typeof v === "number") nums.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); })(ctx);
      const pct = used != null ? (used / (size || 1048576)) * 100 : null;
      check("HISTORY(core): context_status matches the journal's usage line", pct != null && nums.some((n) => n === used || Math.abs(n - pct) < 1.5 || Math.abs(n - pct / 100) < 0.015), JSON.stringify({ used, size, pct, nums }));
    }
  },
  async kill() {
    const id = await sid(); const n = blocks(id).length;
    await send(id, "Write a 900 word story about a baker, no tools. Start with the line 'KILLTEST'.");
    await sleep(6000); log("killing the daemon mid-turn"); show(id, n);
    const st = readState(); st.killedMidTurn = true; writeState(st);
    killDaemon(); await sleep(1500);
  },
  async resume() {
    const id = await sid(); const n = blocks(id).length;
    const row = await instRow(id); log("row after restart", JSON.stringify(row ? { busy: row.busy, awaiting: row.awaiting } : null));
    await resumeChat(id);
    await send(id, "What was the secret word in notes.txt? Answer from memory, do not read the file again.");
    await idle(id); show(id, n);
    check("RESUME: the same conversation continues after a daemon kill and restart", /TANGERINE-42/.test(lastAssistantText(id, n)));
  },
  // An image the way the desktop sends one: pasted through the daemon (`paste_attachment`, a file under the data
  // folder) and named in the text as a `<file:PATH::NAME>` mention (src/shared/chat/draft-blocks.ts), never an
  // image block. A solid colour the model can only name by opening the file.
  async image() {
    const id = await sid(); const n = blocks(id).length;
    const b64 = solidPng(48, 48, [220, 30, 30]).toString("base64");
    const file = await rpc("paste_attachment", { session_id: id, base64_data: b64, mime: "image/png" });
    log("pasted", file);
    await send(id, `What single colour fills this image? Answer with the colour name only.\n<file:${file}::swatch.png>`);
    // Each read of the attachment (outside the project) asks; the loop stops at the first wait with no card.
    for (let i = 0; i < 4; i++) { try { await answerNext(id, (p) => rpc("respond_permission", { request_id: promptId(p), allow: true }), 60); } catch { break; } }
    await idle(id); show(id, n);
    // A run of backslashes is one separator: JSON.stringify doubles each, and agy may write forward slashes.
    const slash = (s) => String(s).replace(/\\+/g, "/").toLowerCase();
    check("IMAGE: the model opened the pasted file", blocks(id).slice(n).some((b) => b.kind === "tool_use" && slash(JSON.stringify(b.input || "")).includes(slash(file))));
    check("IMAGE: the model names the colour of the attached image", /\bred\b/i.test(lastAssistantText(id, n)), lastAssistantText(id, n).slice(0, 120));
  },
  async key() {
    const id = await sid(); const n = blocks(id).length;
    await send(id, "Run one shell command that prints exactly SET or UNSET depending on whether the environment variable GEMINI_API_KEY is defined, and tell me what it printed. In PowerShell: if ($env:GEMINI_API_KEY) {'SET'} else {'UNSET'}");
    await answerNext(id, (p) => rpc("respond_permission", { request_id: promptId(p), allow: true }));
    await idle(id); show(id, n);
    const txt = lastAssistantText(id, n) + JSON.stringify(blocks(id).slice(n));
    check("KEY: agy's own environment holds no GEMINI_API_KEY", /UNSET/.test(txt) && !/\bSET\b(?!.*UNSET)/.test(lastAssistantText(id, n)), txt.slice(0, 200));
  },
};

let failed = false;
try {
  for (const s of steps) { if (!S[s]) throw new Error("unknown step " + s); log("== step", s); await S[s](); }
} catch (e) { failed = true; console.error("RIG ERROR: " + (e && e.stack || e)); }
finally {
  try { sock.destroy(); } catch {}
  const bad = results.filter((x) => !x.ok);
  console.log(`\n${results.length - bad.length}/${results.length} checks passed${failed ? ", rig error" : ""}; daemon logs ${root}\\daemon-${tag}.*.log`);
  killDaemon();
}
