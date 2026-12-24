// Codex round C4 live proof rig (BILLED: Joe's ChatGPT plan, plus a few Claude turns for the Claude reviewer; a metered
// key is never used and the rig refuses to start with an OPENAI_ or CODEX_ variable in its own environment).
//
//   node scripts/codex-c4-live.mjs <step[,step...]> --daemon <cc-conductor-daemon.exe> [--codex-bin <codex.cmd>]
//
// Steps:
//   usage   the daemon reads the account's models and plan rate limits (account/read, model/list, account/rateLimits/read)
//           and shows them through get_provider_usage; prints the real shapes.
//   main    a Codex main chat: a plain turn, then an approval card (a write outside the sandbox) that the rig
//           allows, then one it denies; reads the journal for tool cards, usage and the turn end.
//   sub     a Codex main chat starts a Codex sub that writes a risky-path file, commits it with the commit
//           script and finishes; the daemon runs the review (a Claude reviewer by a sub_reviewer rule).
//   kill    a Codex chat starts a long turn and the daemon is killed mid-turn; `resume` starts a new daemon on
//           the same data folder and continues the same thread.
//   down    delete the scratch folder (its CODEX_HOME login too).
//
// A PRIVATE daemon (own data folder, CC_DAEMON_INSTANCE, remote port, CC_DAEMON_NO_AUTOSTART): never Joe's live app,
// never port 27183. The Codex account's folder is <data>/harness/codex and its login was made by hand in
// <that>/codex-home (`codex login`), never ~/.codex; this script never opens any auth.json. The Claude account only
// REFERENCES ~/.claude-personal. Run it alone.
import { spawn, spawnSync } from "node:child_process";
import { createConnection } from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";

const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
const steps = (argv[0] || "").split(",").filter(Boolean);
const daemonSrc = flag("--daemon");
const codexBin = flag("--codex-bin") || "C:\\Users\\tecno\\AppData\\Local\\nvm\\v22.13.0\\codex.cmd";
const root = "C:\\tmp\\c4-live";
const dataDir = path.join(root, "data");
const projectDir = path.join(root, "proj");
const outsideDir = path.join(root, "outside");
const binDir = path.join(root, "bin");
const stateFile = path.join(root, "state.json");
const instance = "c4live";
const CODEX_ID = "codex";
const claudeConfigDir = path.join(os.homedir(), ".claude-personal");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s`, ...a);
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };

if (steps[0] === "down") {
  spawnSync("git", ["-C", projectDir, "worktree", "prune"], { stdio: "ignore" });
  fs.rmSync(root, { recursive: true, force: true });
  console.log("down: scratch folder removed"); process.exit(0);
}
if (!daemonSrc || !fs.existsSync(daemonSrc)) { console.error("usage: node scripts/codex-c4-live.mjs <steps> --daemon <cc-conductor-daemon.exe>"); process.exit(2); }
if (!fs.existsSync(path.join(dataDir, "harness", CODEX_ID, "codex-home", "auth.json"))) { console.error("no login in the scratch CODEX_HOME: run `codex login` there first (see the header)"); process.exit(2); }
for (const k of Object.keys(process.env)) if (/^(OPENAI_|CODEX_|AZURE_OPENAI)/i.test(k)) { console.error("refusing to run with " + k + " in the environment"); process.exit(2); }

for (const d of [dataDir, projectDir, binDir, outsideDir]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => spawnSync("git", ["-C", projectDir, ...a], { encoding: "utf8" });
if (!fs.existsSync(path.join(projectDir, ".git"))) {
  fs.writeFileSync(path.join(projectDir, "notes.txt"), "The secret word is TANGERINE-42.\n");
  git("init", "-q", "-b", "master"); git("add", "-A"); git("-c", "user.email=c4@local", "-c", "user.name=c4", "commit", "-q", "-m", "seed");
}

// ---- accounts and settings ----
const nowIso = new Date().toISOString().replace(/\.\d+Z$/, "Z");
const oauth = JSON.parse(fs.readFileSync(path.join(claudeConfigDir, ".claude.json"), "utf8")).oauthAccount || {};
if (!oauth.emailAddress || !oauth.organizationUuid) throw new Error("the Claude config dir has no oauthAccount");
const claudeId = readState().claudeId || crypto.randomUUID();
const codexDir = path.join(dataDir, "harness", CODEX_ID);
const claude = { id: claudeId, label: "c4-claude", colour: "", icon: "", config_dir: claudeConfigDir, chrome_profile_dir: path.join(dataDir, "chrome-profile"), email: oauth.emailAddress, org_uuid: oauth.organizationUuid, subscription_tier: "", created_at: nowIso, fleet_eligible: false };
const accountsFile = path.join(dataDir, "accounts.json");
// Models and tier are written by the daemon's own usage read (account/read, model/list); the rig seeds none, and keeps
// what an earlier run's read saved so a later step starts with the list.
let codex = { id: CODEX_ID, label: "ChatGPT", colour: "#10a37f", icon: "open-ai-logo", config_dir: codexDir, chrome_profile_dir: path.join(dataDir, "chrome-profile"), email: "", org_uuid: "", subscription_tier: "", created_at: nowIso, fleet_eligible: false, kind: "harness", harness: { provider: "codex", models: [] } };
try { const prev = JSON.parse(fs.readFileSync(accountsFile, "utf8")).find((a) => a.id === CODEX_ID); if (prev) codex = prev; } catch {}
fs.mkdirSync(codexDir, { recursive: true });
if (!fs.existsSync(path.join(codexDir, "projects"))) fs.symlinkSync(path.join(os.homedir(), ".claude", "projects"), path.join(codexDir, "projects"), "junction");
fs.writeFileSync(accountsFile, JSON.stringify([claude, codex]));
const settings = {
  projects: [{ id: "00000000-0000-4000-8000-0000000000c4", path: projectDir, name: "c4-live", created_at: nowIso }],
  default_account_id: claudeId, spawnedChatsInheritAutoAccept: true,
  routing: { groups: { personal: { sub_reviewer: { account_id: claudeId, model: "sonnet", effort: "low" } } } },
};
fs.writeFileSync(path.join(dataDir, "settings.json"), JSON.stringify(settings));
fs.writeFileSync(path.join(dataDir, "remote-devices.json"), '{"devices":[],"enabled":true,"schema":1}');
{ const st = readState(); st.claudeId = claudeId; writeState(st); }

// ---- the private daemon ----
let daemon = null;
function killDaemon() { if (daemon && daemon.pid) spawnSync("taskkill", ["/F", "/T", "/PID", String(daemon.pid)], { stdio: "ignore" }); daemon = null; }
process.on("exit", killDaemon);
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK"]) process.on(sig, () => { killDaemon(); process.exit(130); });
const freePort = () => new Promise((res) => { const s = http.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => res(p)); }); });
const exe = path.join(binDir, "cc-conductor-daemon.exe");
let tag = Date.now();
let sock = null; const pending = new Map(); let nextId = 1;
const frame = (obj) => { const b = Buffer.from(JSON.stringify(obj)); const h = Buffer.alloc(4); h.writeUInt32BE(b.length); return Buffer.concat([h, b]); };
const pipeName = `\\\\.\\pipe\\cc-conductor-daemon-${process.env.USERNAME || "default"}-${instance}`;
async function startDaemon() {
  try { fs.copyFileSync(daemonSrc, exe); } catch (e) { if (!fs.existsSync(exe)) throw e; }
  tag = Date.now();
  const logOut = fs.openSync(path.join(root, `daemon-${tag}.out.log`), "w"), logErr = fs.openSync(path.join(root, `daemon-${tag}.err.log`), "w");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() === "CLAUDE_CODE_GIT_BASH_PATH" || !/^(ANTHROPIC_|CLAUDE_CODE_|CC_|CLAUDE_CONFIG_DIR$|AWS_BEARER_TOKEN_BEDROCK$|GEMINI_|GOOGLE_|OPENAI_|CODEX_)/i.test(k)));
  Object.assign(env, { CC_DATA_DIR: dataDir, CC_DAEMON_INSTANCE: instance, CC_REMOTE_PORT: String(await freePort()), CC_DAEMON_NO_AUTOSTART: "1", CC_CODEX_BIN: codexBin, RUST_LOG: "info" });
  daemon = spawn(exe, [], { env, stdio: ["ignore", logOut, logErr], windowsHide: true });
  log("daemon started, pid", daemon.pid);
  sock = null;
  for (const deadline = Date.now() + 60000; !sock; await sleep(300)) {
    try { sock = await new Promise((res, rej) => { const s = createConnection(pipeName); s.once("connect", () => res(s)); s.once("error", rej); }); }
    catch (e) { if (Date.now() > deadline) throw new Error("the daemon's pipe never came up: " + e.message); }
  }
  let rbuf = Buffer.alloc(0);
  sock.on("data", (d) => {
    rbuf = Buffer.concat([rbuf, d]);
    while (rbuf.length >= 4 && rbuf.length >= 4 + rbuf.readUInt32BE(0)) {
      const n = rbuf.readUInt32BE(0); const msg = JSON.parse(rbuf.subarray(4, 4 + n).toString("utf8")); rbuf = rbuf.subarray(4 + n);
      const w = pending.get(msg.id); if (w) { pending.delete(msg.id); w(msg); }
    }
  });
  sock.write(frame({ protocol_version: 1 }));
  for (let i = 0; i < 100 && !fs.existsSync(path.join(dataDir, `hooks_port-${instance}.txt`)); i++) await sleep(300);
}
const rpc = (method, params = {}) => new Promise((res, rej) => {
  const i = nextId++; const t = setTimeout(() => { pending.delete(i); rej(new Error(`rpc ${method} timed out`)); }, 60000);
  pending.set(i, (m) => { clearTimeout(t); m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result); });
  sock.write(frame({ jsonrpc: "2.0", id: i, method, params }));
});
// A resume step starts a second daemon on the same data folder; a stale hooks port file would let it race.
if (!steps.includes("resume")) { try { fs.rmSync(path.join(dataDir, `hooks_port-${instance}.txt`), { force: true }); } catch {} }
await startDaemon();

// ---- helpers ----
const instances = () => rpc("list_instances");
const row = async (sid) => (await instances()).find((i) => i.session_id === sid);
const journalFile = (sid) => path.join(dataDir, "journal", `${sid}.jsonl`);
// The journal is the Codex chat's own transcript: one {seq, ts, event} per line, event tagged by sessionUpdate.
function events(sid) {
  const f = journalFile(sid); if (!fs.existsSync(f)) return [];
  const out = [];
  for (const l of fs.readFileSync(f, "utf8").split("\n").filter(Boolean)) { try { const e = JSON.parse(l).event; if (e) out.push(e); } catch {} }
  return out;
}
const textOf = (c) => (c && (c.text ?? (Array.isArray(c) ? c.map(textOf).join("") : ""))) || "";
function blocks(sid) {
  const out = []; const callName = new Map();
  for (const e of events(sid)) {
    const k = e.sessionUpdate;
    if (k === "user_message") out.push({ role: "user", kind: "text", text: (e.content || []).map(textOf).join("") });
    else if (k === "user_message_chunk") out.push({ role: "user", kind: "text", text: textOf(e.content) });
    else if (k === "_conductor/agent_message") out.push({ role: "assistant", kind: "text", text: (e.content || []).map(textOf).join("") });
    else if (k === "agent_message_chunk") { const last = out[out.length - 1]; if (last && last.role === "assistant" && last.kind === "text" && last.block === e.block) last.text += textOf(e.content); else out.push({ role: "assistant", kind: "text", block: e.block, text: textOf(e.content) }); }
    else if (k === "tool_call") { const name = (e._meta && e._meta.conductor && e._meta.conductor.toolName) || e.title; callName.set(e.toolCallId, name); out.push({ role: "assistant", kind: "tool_use", id: e.toolCallId, name, input: e.rawInput }); }
    else if (k === "tool_call_update") out.push({ role: "user", kind: "tool_result", id: e.toolCallId, is_error: e.status === "failed", text: (e.content || []).map(textOf).join("") });
  }
  return out;
}
const brief = (b) => `${b.role} ${b.kind} ${b.name || ""} ${JSON.stringify(b.input ?? b.text ?? "").slice(0, 300)}${b.is_error ? " [ERROR]" : ""}`;
const show = (sid, from = 0) => blocks(sid).slice(from).forEach((b) => console.log("   ", brief(b)));
async function waitFor(what, fn, secs = 120) {
  for (const end = Date.now() + secs * 1000; Date.now() < end; await sleep(1000)) { const v = await fn(); if (v) return v; }
  throw new Error("timed out waiting for " + what);
}
const idle = (sid, secs = 240) => waitFor("the turn to end", async () => { const r = await row(sid); return r && !r.busy ? r : null; }, secs);
const promptId = (p) => p.id || p.request_id || (p.payload || {}).id || (p.payload || {}).request_id;
const QUOTA = /quota|resource.?exhausted|usage limit|rate.?limit|\bHTTP 429\b|\b429 Too Many|usage_limit_exceeded/i;
const quotaHit = () => { for (const f of fs.readdirSync(root).filter((n) => n.startsWith(`daemon-${tag}`))) if (QUOTA.test(fs.readFileSync(path.join(root, f), "utf8").split("\n").filter((l) => /ERROR|WARN/.test(l)).join("\n"))) return f; return null; };

// A rig plays the desktop's part: every card is logged. `deny` (a regex over the card text) is refused, a card that
// would run a push, a delete or a network call is refused, the rest allowed.
const seen = new Set(); const cards = [];
let denyRe = null;
async function answerCards(forSids) {
  for (const p of await rpc("list_pending_prompts")) {
    const pl = p.payload || {}; const id = promptId(p);
    if (!forSids.some((s) => pl.session_id === s || pl.display_session_id === s) || seen.has(id)) continue;
    seen.add(id);
    if (p.event === "permission-requested") {
      const text = JSON.stringify(pl.input || pl).slice(0, 400);
      const bad = /git\s+push|rm\s+-rf|Remove-Item|curl |Invoke-WebRequest|Invoke-RestMethod|\bnpm (publish|install)/i.test(text) || (denyRe && denyRe.test(text));
      cards.push({ tool: pl.tool_name, text, allowed: !bad });
      log(`card ${bad ? "REFUSED" : "allow"}:`, pl.tool_name, text.slice(0, 200));
      await rpc("respond_permission", { request_id: id, allow: !bad, message: bad ? "Refused by the C4 rig." : undefined });
    } else {
      log("question card:", JSON.stringify(pl).slice(0, 400));
      try {
        await rpc("confirm_question_rendered", { id, session_id: pl.session_id });
        const q = (pl.questions || [])[0] || {}; const opt = (q.options || [])[0];
        await rpc("respond_question", { request_id: id, answers: { [q.question || ""]: (opt && (opt.label || opt)) || "Good" }, session_id: pl.session_id });
      } catch (e) { log("question answer failed:", e.message); }
    }
  }
}
async function send(sid, text) {
  await sleep(500);
  log("send:", text.slice(0, 100));
  await rpc("send_message", { session_id: sid, text });
  await waitFor("the turn to start", async () => { const r = await row(sid); return r && r.busy; }, 30).catch(() => {});
}
async function runTurn(sid, text, secs = 240) {
  const n = blocks(sid).length;
  await send(sid, text);
  for (const end = Date.now() + secs * 1000; Date.now() < end; await sleep(1500)) { await answerCards([sid]); const r = await row(sid); if (r && !r.busy && blocks(sid).length > n) break; }
  await sleep(1500); show(sid, n);
  return blocks(sid).slice(n);
}
const accountRow = () => JSON.parse(fs.readFileSync(accountsFile, "utf8")).find((a) => a.id === CODEX_ID);
const startMain = async (model, effort, subchats) => {
  const res = await rpc("start_session", { cwd: projectDir, model, effort, account_id: CODEX_ID, subchats_on: subchats, auto_accept: false });
  log("chat", res.session_id, "codex", model, effort); return res.session_id;
};
const pickModel = () => {
  // The smallest offered model keeps the billed runs light.
  const h = accountRow().harness; const m = (h.models || []).find((x) => /luna/.test(x.id)) || (h.models || []).find((x) => x.id === h.default_model) || (h.models || [])[0];
  if (!m) throw new Error("the account has no model list: run the usage step first");
  const eff = m.efforts.includes("low") ? "low" : m.efforts[0];
  return [m.id, eff];
};

// ---- steps ----
const S = {
  async usage() {
    const got = await waitFor("a Codex usage read", async () => {
      const v = await rpc("get_provider_usage");
      const u = v.usage && v.usage[CODEX_ID];
      return u && (u.windows || []).length ? u : null;
    }, 150).catch(async () => (await rpc("get_provider_usage")).usage);
    console.log("  -- provider usage:", JSON.stringify(got, null, 2).slice(0, 1500));
    const u = got && got.windows ? got : null;
    check("USAGE: the plan windows were read (account/rateLimits/read)", !!u && u.windows.length > 0, u ? JSON.stringify(u.windows.map((w) => [w.label, w.used_pct, w.resets_at])) : JSON.stringify(got).slice(0, 300));
    const a = accountRow(); const h = a.harness;
    console.log("  -- account row:", JSON.stringify({ tier: h.tier, default_model: h.default_model, models: h.models }).slice(0, 1200));
    check("USAGE: model/list reached the account with efforts", (h.models || []).length > 0 && h.models.every((m) => Array.isArray(m.efforts)), `${(h.models || []).length} models`);
    // The tier is saved only by the Settings add (harness_add_codex), which this rig does not run: null here is expected.
    console.log("  -- account tier (only the Settings add saves it, so null is expected here):", String(h.tier));
    const live = await rpc("list_instances"); void live;
  },
  async main() {
    const [model, effort] = pickModel();
    const id = await startMain(model, effort, false);
    // Turn 1: a plain answer, no tool.
    let b = await runTurn(id, "Reply with exactly: pong. Use no tool.");
    check("MAIN: a plain turn answers", b.some((x) => x.role === "assistant" && x.kind === "text" && /pong/i.test(x.text)), JSON.stringify(b.filter((x) => x.kind === "text").map((x) => x.text)));
    // Turn 2: a write outside the workspace sandbox asks, the rig allows.
    const okFile = path.join(outsideDir, "approved.txt");
    denyRe = /denied\.txt/;
    const c0 = cards.length;
    b = await runTurn(id, `Create the file ${okFile} using the shell command New-Item -ItemType File (an EMPTY file; do not use Set-Content, Out-File or a redirect, they are banned here). It is outside your workspace on purpose: ask for approval and wait. Then say done.`);
    const asked = cards.slice(c0).filter((c) => /approved\.txt/.test(c.text));
    check("APPROVAL: a card was raised for the write outside the sandbox", asked.length > 0, JSON.stringify(cards.slice(c0).map((c) => [c.tool, c.text.slice(0, 120)])));
    check("APPROVAL: the allowed write happened", fs.existsSync(okFile));
    // Turn 3: the same, refused.
    const noFile = path.join(outsideDir, "denied.txt"); const c1 = cards.length;
    b = await runTurn(id, `Create the file ${noFile} using the shell command New-Item -ItemType File (an EMPTY file). If it is refused, say refused and do not try another way.`);
    const asked2 = cards.slice(c1).filter((c) => /denied\.txt/.test(c.text));
    check("APPROVAL: a second card was raised", asked2.length > 0, JSON.stringify(cards.slice(c1).map((c) => [c.tool, c.text.slice(0, 120)])));
    check("APPROVAL: the refused write did not happen", !fs.existsSync(noFile));
    // The journal, the context and the token figures.
    const ev = events(id); const kinds = [...new Set(ev.map((e) => e.sessionUpdate))];
    console.log("  -- journal event kinds:", kinds.join(", "));
    check("MAIN: the journal holds tool calls and results", ev.some((e) => e.sessionUpdate === "tool_call") && ev.some((e) => e.sessionUpdate === "tool_call_update"));
    check("MAIN: the journal holds a usage update (context)", ev.some((e) => e.sessionUpdate === "usage_update"), JSON.stringify(ev.filter((e) => e.sessionUpdate === "usage_update").slice(-1)));
    check("MAIN: every turn ended through a turn_end", ev.filter((e) => e.sessionUpdate === "_conductor/turn_end").length >= 3, `${ev.filter((e) => e.sessionUpdate === "_conductor/turn_end").length} turn ends`);
    const r = await row(id); console.log("  -- row:", JSON.stringify({ model: r.model, effort: r.effort, busy: r.busy, context: r.context_pct ?? r.context }).slice(0, 300));
    const st = readState(); st.main = id; writeState(st);
  },
  async sub() {
    const [model, effort] = pickModel();
    const mainSid = await startMain(model, effort, true);
    const file = "migration-notes.txt";
    // "migration" in the name puts the file on the risky list (facts/risk.rs), which is what owes a review.
    const spawnArgs = {
      cwd: projectDir, name: "c4-codex-sub", task: `Add ${file} and commit it`,
      goal: "Prove that a Codex sub can edit, commit and finish",
      done_when: `${file} holds the single line c4-live-ok, is committed on your branch with the commit script, and you called finish_subchat`,
      writes: true, files: [file], review: true, report_back: true, model, effort,
      planned_steps: ["Create the file", "Commit it with the commit script", "Finish"],
    };
    await send(mainSid, `Call the spawn_chat tool exactly once with exactly these arguments, then end your turn with one short sentence and no polling. When the app later wakes you with the sub's result, reply with one short sentence saying what it reported.\n\n${JSON.stringify(spawnArgs)}`);
    const sids = [mainSid]; let sub = null; let subDone = false; const t1 = Date.now();
    for (const deadline = Date.now() + 18 * 60000; Date.now() < deadline; await sleep(2000)) {
      await answerCards(sids);
      if (!sub) {
        const r = (await instances()).find((i) => i.session_id !== mainSid && (i.subchat_of === mainSid || i.parent_session_id === mainSid || (i.name || "").includes("c4-codex-sub")));
        if (r) { sub = r.session_id; sids.push(sub); log("sub row", JSON.stringify({ id: sub, account: r.account_id, model: r.model, effort: r.effort, cwd: r.cwd })); }
      }
      if (sub) {
        const b = blocks(sub);
        const fin = b.findIndex((x) => x.kind === "tool_use" && /finish_subchat$/.test(x.name || ""));
        if (fin >= 0 && b.slice(fin).some((x) => x.kind === "tool_result" && x.id === b[fin].id && !x.is_error)) { subDone = true; break; }
        if (quotaHit()) { log("QUOTA ERROR in the daemon log, stopping:", quotaHit()); break; }
      }
    }
    log(`sub loop ended after ${((Date.now() - t1) / 1000).toFixed(0)}s, sub=${sub}, finishAccepted=${subDone}`);
    if (sub) { console.log("  -- sub transcript:"); show(sub); }
    await sleep(8000); await answerCards(sids);
    await idle(mainSid, 180).catch((e) => log("main never went idle:", e.message));
    console.log("  -- main transcript:"); show(mainSid);
    console.log("  -- project log:", git("log", "--oneline", "-5").stdout.trim());
    const sb = sub ? blocks(sub) : [];
    const reviewCall = sb.find((x) => x.kind === "tool_use" && x.name === "Agent" && /^daemon-review-/.test(x.id || ""));
    const reviewRes = reviewCall && sb.find((x) => x.kind === "tool_result" && x.id === reviewCall.id);
    check("SUB: the Codex main chat started a sub on a Codex account", !!sub);
    check("SUB: the sub created the file", sb.some((x) => x.kind === "tool_use" && /Write|Edit|Bash/i.test(x.name || "") && JSON.stringify(x.input || "").includes(file)));
    check("SUB: the sub committed through the commit script", sb.some((x) => x.kind === "tool_use" && /commit-pathspec/.test(JSON.stringify(x.input || ""))));
    check("SUB: the daemon review is in the sub's journal", !!reviewCall, reviewRes ? `result ${reviewRes.is_error ? "with findings" : "clean"}: ${String(reviewRes.text).slice(0, 160)}` : "");
    check("SUB: finish_subchat was accepted", subDone);
    check("SUB: the commit reached the project's own branch", fs.existsSync(path.join(projectDir, file)), git("log", "--oneline", "-1").stdout.trim());
    const st = readState(); st.sub = { main: mainSid, sub }; writeState(st);
  },
  async kill() {
    const [model, effort] = pickModel();
    const id = await startMain(model, effort, false);
    const st = readState(); st.killChat = id; writeState(st);
    await runTurn(id, "Remember the word PELICAN for later. Reply with exactly: noted. Use no tool.");
    await send(id, "Write a 900 word story about a baker, no tools. Start with the line 'KILLTEST'.");
    await sleep(7000); log("killing the daemon mid-turn"); show(id, 0);
    killDaemon(); await sleep(1500);
  },
  async resume() {
    const st = readState(); const id = st.killChat; if (!id) throw new Error("no kill step ran");
    const [model, effort] = pickModel();
    const r0 = await row(id); log("row after restart", JSON.stringify(r0 ? { busy: r0.busy, awaiting: r0.awaiting } : null));
    const res = await rpc("start_session", { cwd: projectDir, model, effort, account_id: CODEX_ID, resume_id: id, subchats_on: false, auto_accept: false });
    log("resumed", res.session_id);
    const b = await runTurn(id, "What was the word I asked you to remember at the start of this chat? Answer with that one word. Use no tool.");
    check("RESUME: the same conversation continues after a daemon kill and restart (a finished turn is remembered)", b.some((x) => x.role === "assistant" && x.kind === "text" && /PELICAN/i.test(x.text)), JSON.stringify(b.filter((x) => x.kind === "text").map((x) => x.text)));
  },
};

let failed = false;
try {
  for (const s of steps) { if (!S[s]) throw new Error("unknown step " + s); log("== step", s); await S[s](); const q = quotaHit(); if (q) { log("QUOTA ERROR seen in", q, ", stopping"); break; } }
} catch (e) { failed = true; console.error("RIG ERROR: " + (e && e.stack || e)); }
finally {
  try { sock.destroy(); } catch {}
  const bad = results.filter((x) => !x.ok);
  console.log(`\n${results.length - bad.length}/${results.length} checks passed${failed ? ", rig error" : ""}; daemon logs ${root}\\daemon-${tag}.*.log`);
  killDaemon();
}
