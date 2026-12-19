// Gemini Slice 1 live proof rig (round S1g, BILLED on the signed-in Google login, a few small Hydrogen turns).
//
//   node scripts/gemini-live.mjs <step[,step...]> [--daemon <cc-conductor-daemon.exe>] [--dummy-key] [--keep]
//
// Steps: read, edit, shell, ask, stop, kill (starts a long turn, then kills the daemon mid-turn and exits
// without tearing the data folder down), resume (new daemon, resumes the chat of `kill`), key (shell step that
// prints whether GEMINI_API_KEY reached agy's environment), down (delete the scratch folder and transcripts).
//
// A PRIVATE daemon: its own data folder (C:\tmp\gemini-live-s1g\data, already holding the Google account the
// real add flow saved: `CC_S1G_DATA_DIR=... cargo test --lib ipc::harness::tests::live -- --ignored`), its own
// CC_DAEMON_INSTANCE and remote port, CC_DAEMON_NO_AUTOSTART. It never touches the live app or port 27183.
// Nothing of the caller's ANTHROPIC_, CLAUDE_CODE_ or CC_ variables reaches it. `--dummy-key` sets a dummy
// GEMINI_API_KEY in the daemon's env to prove it never reaches agy (the shim drops it, the guard allowlists).
// Teardown kills only the daemon PID this script started.
import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const steps = (argv[0] || "").split(",").filter(Boolean);
const dummyKey = argv.includes("--dummy-key");
const daemonSrc = flag("--daemon");
const root = "C:\\tmp\\gemini-live-s1g";
const dataDir = path.join(root, "data");
const projectDir = path.join(root, "proj");
const binDir = path.join(root, "bin");
const stateFile = path.join(root, "state.json");
const instance = "s1glive";
const MODEL = "gemini-4-hydrogen", EFFORT = "low";
const munged = (p) => p.replace(/[^A-Za-z0-9]/g, "-");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s`, ...a);
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };

function accountId() {
  const acc = JSON.parse(fs.readFileSync(path.join(dataDir, "accounts.json"), "utf8")).find((a) => a.harness);
  if (!acc) throw new Error("no Google account in the rig's accounts.json: run the live add first");
  return { id: acc.id, configDir: acc.config_dir };
}

if (steps[0] === "down") {
  const projects = path.join(os.homedir(), ".claude", "projects");
  try { for (const d of fs.readdirSync(projects)) if (d.startsWith(munged(root))) fs.rmSync(path.join(projects, d), { recursive: true, force: true }); } catch {}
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
const acct = accountId();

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
function lines(sid) { try { return fs.readFileSync(transcriptPath(sid), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } }
function blocks(sid) {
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
const idle = (sid, secs = 180) => waitFor("the turn to end", async () => { const r = await instRow(sid); return r && !r.busy ? r : null; }, secs);
const prompts = async (sid) => (await rpc("list_pending_prompts")).filter((p) => (p.payload || {}).session_id === sid || (p.payload || {}).display_session_id === sid);
const promptId = (p) => p.id || p.request_id || (p.payload || {}).id || (p.payload || {}).request_id;
async function send(sid, text) {
  await sleep(500); // busy must clear before the next send
  log("send:", text.slice(0, 90));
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
const lastAssistantText = (id, from = 0) => blocks(id).slice(from).filter((b) => b.role === "assistant" && b.kind === "text").map((b) => b.text).join("\n");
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
    const id = await sid(); const f = path.join(projectDir, "todo.txt"); const before = fs.readFileSync(f, "utf8"); let n = blocks(id).length;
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
    check("ASK: the answer reached the model as a turn and it says Blue", after.some((b) => b.role === "user" && /blue/i.test(b.text || "")) && /blue/i.test(after.filter((b) => b.role === "assistant" && b.kind === "text").map((b) => b.text).join(" ")));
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
