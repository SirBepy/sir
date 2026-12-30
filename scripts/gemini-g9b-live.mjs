// Gemini round G9b live proof rig (BILLED: Joe's Google plan, plus Claude turns for the Claude main chat and
// the Claude reviewer; a metered key is never used, a quota error stops the run).
//
//   node scripts/gemini-g9b-live.mjs <step[,step...]> --daemon <cc-conductor-daemon.exe> [--reviewer claude]
//
// Steps:
//   gmain   a Google main chat starts a Google sub that creates a risky-path file, commits it with the commit
//           script and finishes; the daemon runs the review (on the sub's own Google account).
//   cmain   a Claude main chat starts a Google sub the same way. With `--reviewer claude` a `sub_reviewer`
//           routing rule binds the Claude account, so the daemon's review of that Google sub runs on Claude.
//   rule    a Claude main chat starts a sub with NO provider argument and a Claude model; a `build` routing rule
//           (Settings > Models & effort) names the Google account, so the sub must run on Gemini.
//   hooks   a plain Google chat: Joe's em dash rule refuses a chat tool call with an em dash (PreToolUse arm),
//           and a reply with an em dash gets exactly one Stop follow-up (Stop arm).
//   kill    a Google chat starts a long turn, the daemon is killed mid-turn; `resume` starts a new daemon on
//           the same data folder and sends the next message.
//   down    delete the scratch folder, and the transcripts it left under the Claude config folders.
//
// A PRIVATE daemon (own data folder, CC_DAEMON_INSTANCE, remote port, CC_DAEMON_NO_AUTOSTART): never Joe's live
// app, never port 27183. The Google account entry is copied from the live accounts.json (id, models, no
// credential: agy keeps its sign-in in the Windows Credential Manager); the Claude account only REFERENCES
// ~/.claude-personal. Nothing of the caller's ANTHROPIC_, CLAUDE_CODE_, CC_, GEMINI_ or GOOGLE_ variables
// reaches the daemon. Teardown kills only the daemon PID this script started. Run it alone.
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
const reviewerClaude = flag("--reviewer") === "claude";
const buildRule = steps.includes("rule");
const root = "C:\\tmp\\g9b-live";
const dataDir = path.join(root, "data");
const projectDir = path.join(root, "proj");
const binDir = path.join(root, "bin");
const stateFile = path.join(root, "state.json");
const instance = "g9blive";
const MODEL = "gemini-4-hydrogen", EFFORT = "low";
const EM = String.fromCharCode(0x2014);
const claudeConfigDir = path.join(os.homedir(), ".claude-personal");
const munged = (p) => p.replace(/[^A-Za-z0-9]/g, "-");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const log = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s`, ...a);
const readState = () => { try { return JSON.parse(fs.readFileSync(stateFile, "utf8")); } catch { return {}; } };
const writeState = (s) => fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
const results = [];
const check = (name, ok, detail = "") => { results.push({ name, ok }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  " + detail : ""}`); };
const projectsDirs = [path.join(os.homedir(), ".claude", "projects"), path.join(claudeConfigDir, "projects")];

if (steps[0] === "down") {
  for (const dir of projectsDirs) {
    try { for (const d of fs.readdirSync(dir)) if (d.startsWith(munged(root))) fs.rmSync(path.join(dir, d), { recursive: true, force: true }); } catch {}
  }
  spawnSync("git", ["-C", projectDir, "worktree", "prune"], { stdio: "ignore" });
  // Drop the projects/ junction first so the recursive delete can never follow it into ~/.claude/projects.
  try {
    for (const g of fs.readdirSync(path.join(root, "harness"))) {
      const j = path.join(root, "harness", g, "projects");
      let isLink = false; try { isLink = fs.lstatSync(j).isSymbolicLink(); } catch {}
      // The recursive delete below would follow a junction into the real ~/.claude/projects, so a junction that cannot be removed stops the teardown.
      if (isLink) { try { fs.rmdirSync(j); } catch (e) { throw new Error("cannot remove the projects junction " + j + ": " + e.message); } }
    }
  } catch (e) { if (/projects junction/.test(String(e && e.message))) throw e; }
  fs.rmSync(root, { recursive: true, force: true });
  console.log("down: scratch folder and transcripts removed"); process.exit(0);
}
if (!daemonSrc || !fs.existsSync(daemonSrc)) { console.error("usage: node scripts/gemini-g9b-live.mjs <steps> --daemon <cc-conductor-daemon.exe>"); process.exit(2); }

for (const d of [dataDir, projectDir, binDir]) fs.mkdirSync(d, { recursive: true });
const git = (...a) => spawnSync("git", ["-C", projectDir, ...a], { encoding: "utf8" });
if (!fs.existsSync(path.join(projectDir, ".git"))) {
  fs.writeFileSync(path.join(projectDir, "notes.txt"), "The secret word is TANGERINE-42.\n");
  git("init", "-q", "-b", "master"); git("add", "-A"); git("-c", "user.email=g9b@local", "-c", "user.name=g9b", "commit", "-q", "-m", "seed");
}

// ---- accounts and settings ----
const nowIso = new Date().toISOString().replace(/\.\d+Z$/, "Z");
const live = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA, "claude-conductor", "accounts.json"), "utf8"));
const liveGoogle = live.find((a) => a.harness);
if (!liveGoogle) throw new Error("no Google account in the live accounts.json");
const oauth = JSON.parse(fs.readFileSync(path.join(claudeConfigDir, ".claude.json"), "utf8")).oauthAccount || {};
if (!oauth.emailAddress || !oauth.organizationUuid) throw new Error("the Claude config dir has no oauthAccount");
const googleId = liveGoogle.id, claudeId = readState().claudeId || crypto.randomUUID();
const google = { ...liveGoogle, config_dir: path.join(root, "harness", googleId) };
const claude = { id: claudeId, label: "g9b-claude", colour: "", icon: "", config_dir: claudeConfigDir, chrome_profile_dir: path.join(dataDir, "chrome-profile"), email: oauth.emailAddress, org_uuid: oauth.organizationUuid, subscription_tier: "", created_at: nowIso, fleet_eligible: false };
fs.writeFileSync(path.join(dataDir, "accounts.json"), JSON.stringify([claude, google]));
// The real app junctions a Google account's projects/ to ~/.claude/projects (profile::link_projects_only),
// the one place the finish check, history and token walker look. Without it the daemon cannot find a
// Google sub's transcript and a finish skips its review, so the rig builds the same layout.
fs.mkdirSync(google.config_dir, { recursive: true });
if (!fs.existsSync(path.join(google.config_dir, "projects"))) fs.symlinkSync(path.join(os.homedir(), ".claude", "projects"), path.join(google.config_dir, "projects"), "junction");
const settings = { projects: [{ id: "00000000-0000-4000-8000-000000000009", path: projectDir, name: "g9b-live", created_at: nowIso }], default_account_id: claudeId, spawnedChatsInheritAutoAccept: true };
if (reviewerClaude) settings.routing = { groups: { personal: { sub_reviewer: { account_id: claudeId, model: "sonnet", effort: "low" } } } };
if (buildRule) settings.routing = { groups: { personal: { ...(settings.routing?.groups?.personal || {}), build: { account_id: googleId, model: MODEL, effort: EFFORT } } } };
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
fs.copyFileSync(daemonSrc, exe);
const tag = Date.now();
const logOut = fs.openSync(path.join(root, `daemon-${tag}.out.log`), "w"), logErr = fs.openSync(path.join(root, `daemon-${tag}.err.log`), "w");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() === "CLAUDE_CODE_GIT_BASH_PATH" || !/^(ANTHROPIC_|CLAUDE_CODE_|CC_|CLAUDE_CONFIG_DIR$|AWS_BEARER_TOKEN_BEDROCK$|GEMINI_|GOOGLE_)/i.test(k)));
Object.assign(env, { CC_DATA_DIR: dataDir, CC_DAEMON_INSTANCE: instance, CC_REMOTE_PORT: String(await freePort()), CC_DAEMON_NO_AUTOSTART: "1", RUST_LOG: "info" });
daemon = spawn(exe, [], { env, stdio: ["ignore", logOut, logErr], windowsHide: true });
log("daemon started, pid", daemon.pid);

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
const instances = () => rpc("list_instances");
const row = async (sid) => (await instances()).find((i) => i.session_id === sid);
function findTranscript(sid) {
  for (const dir of projectsDirs) {
    try { for (const d of fs.readdirSync(dir)) { const f = path.join(dir, d, `${sid}.jsonl`); if (fs.existsSync(f)) return f; } } catch {}
  }
  return null;
}
// A core chat (every Google chat since K9) keeps its transcript in the daemon's journal, `{seq, ts, event}`
// lines, not a Claude-format file under projects/; read it into the same blocks so every check sees one shape.
const journalPath = (sid) => path.join(dataDir, "journal", `${sid}.jsonl`);
function journalBlocks(sid) {
  const out = [];
  let raw = ""; try { raw = fs.readFileSync(journalPath(sid), "utf8"); } catch { return out; }
  const text = (cs) => (cs || []).map((c) => c.text || "").join("");
  for (const l of raw.split("\n").filter(Boolean)) {
    let e; try { e = JSON.parse(l).event; } catch { continue; }
    if (!e) continue;
    const k = e.sessionUpdate;
    if (k === "_conductor/user_message") out.push({ role: "user", kind: "text", text: text(e.content) });
    else if (k === "_conductor/agent_message") out.push({ role: "assistant", kind: "text", text: text(e.content) });
    // A turn's closing text (a Stop follow-up's reply included) rides on its turn end; skip it when it only repeats
    // this turn's last text (blocks since the turn's user message), never an earlier turn's.
    else if (k === "_conductor/turn_end" && e.resultText && !e.isError) {
      const turnStart = out.map((b) => b.role === "user" && b.kind === "text").lastIndexOf(true);
      const last = out.slice(turnStart + 1).reverse().find((b) => b.role === "assistant" && b.kind === "text");
      if (!last || last.text !== e.resultText) out.push({ role: "assistant", kind: "text", text: e.resultText });
    }
    // The daemon-run review of a Google sub is one `review_run` event; the facts scan reads it as an Agent call.
    else if (k === "_conductor/review_run" && e.state !== "started") {
      out.push({ role: "assistant", kind: "tool_use", id: e.reviewer, name: "Agent", input: { description: "daemon-run review" } });
      out.push({ role: "user", kind: "tool_result", id: e.reviewer, is_error: e.state === "failed", text: e.summary || "" });
    }
    else if (k === "tool_call") out.push({ role: "assistant", kind: "tool_use", id: e.toolCallId, name: (e._meta && e._meta.conductor && e._meta.conductor.toolName) || e.title, input: e.rawInput });
    else if (k === "tool_call_update" && (e.status === "completed" || e.status === "failed")) out.push({ role: "user", kind: "tool_result", id: e.toolCallId, is_error: e.status === "failed", text: text(e.content) });
  }
  return out;
}
function blocks(sid) {
  if (fs.existsSync(journalPath(sid))) return journalBlocks(sid);
  const f = findTranscript(sid); if (!f) return [];
  const out = [];
  for (const l of fs.readFileSync(f, "utf8").split("\n").filter(Boolean)) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    const c = j.message && j.message.content;
    if (typeof c === "string") { out.push({ role: j.type, kind: "text", text: c }); continue; }
    for (const b of c || []) {
      if (b.type === "text") out.push({ role: j.type, kind: "text", text: b.text });
      else if (b.type === "tool_use") out.push({ role: j.type, kind: "tool_use", id: b.id, name: b.name, input: b.input });
      else if (b.type === "tool_result") out.push({ role: j.type, kind: "tool_result", id: b.tool_use_id, is_error: !!b.is_error, text: typeof b.content === "string" ? b.content : JSON.stringify(b.content) });
    }
  }
  return out;
}
const brief = (b) => `${b.role} ${b.kind} ${b.name || ""} ${JSON.stringify(b.input ?? b.text ?? "").slice(0, 300)}${b.is_error ? " [ERROR]" : ""}`;
const show = (sid, from = 0) => blocks(sid).slice(from).forEach((b) => console.log("   ", brief(b)));
async function waitFor(what, fn, secs = 120) {
  for (const end = Date.now() + secs * 1000; Date.now() < end; await sleep(1000)) { const v = await fn(); if (v) return v; }
  throw new Error("timed out waiting for " + what);
}
// The journal is flushed at a turn end, after the row can already read idle, so until then its last event is the
// PREVIOUS turn's end: settled means the last event is a turn end AND every message the rig sent is in it.
const sentBy = new Map();
const journalUserCount = (sid) => { try { return fs.readFileSync(journalPath(sid), "utf8").split("\n").filter((l) => l.includes('"_conductor/user_message"')).length; } catch { return 0; } };
function journalSettled(sid) {
  if (!fs.existsSync(journalPath(sid))) return true; // a Claude chat: its transcript is written as it goes
  try {
    const evs = fs.readFileSync(journalPath(sid), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l).event; } catch { return null; } }).filter(Boolean);
    const last = evs[evs.length - 1];
    return !!last && /turn_end|session_ended/.test(last.sessionUpdate) && journalUserCount(sid) >= (sentBy.get(sid) || 0);
  } catch { return false; }
}
const idle = (sid, secs = 240) => waitFor("the turn to end", async () => { const r = await row(sid); return r && !r.busy && journalSettled(sid) ? r : null; }, secs);
const promptId = (p) => p.id || p.request_id || (p.payload || {}).id || (p.payload || {}).request_id;
const lastText = (sid, from = 0) => blocks(sid).slice(from).filter((b) => b.role === "assistant" && b.kind === "text").map((b) => b.text).join("\n");
const QUOTA = /quota|resource.?exhausted|usage limit|rate.?limit|\bHTTP 429\b|\b429 Too Many/i;
const quotaHit = () => { for (const f of fs.readdirSync(root).filter((n) => n.startsWith(`daemon-${tag}`))) if (QUOTA.test(fs.readFileSync(path.join(root, f), "utf8").split("\n").filter((l) => /ERROR|WARN/.test(l)).join("\n"))) return f; return null; };

// A rig plays the desktop's part: every permission card is logged, a card that would run a push, a delete or a
// network call is refused, the rest allowed; a question card is logged and answered with its first option.
const seen = new Set();
async function answerCards(forSids) {
  for (const p of await rpc("list_pending_prompts")) {
    const pl = p.payload || {}; const id = promptId(p);
    if (!forSids.some((s) => pl.session_id === s || pl.display_session_id === s) || seen.has(id)) continue;
    seen.add(id);
    if (p.event === "permission-requested") {
      const text = JSON.stringify(pl.input || pl).slice(0, 300);
      const bad = /git\s+push|rm\s+-rf|Remove-Item|curl |Invoke-WebRequest|Invoke-RestMethod|\bnpm (publish|install)/i.test(text);
      log(`card ${bad ? "REFUSED" : "allow"}:`, pl.tool_name, text.slice(0, 160));
      await rpc("respond_permission", { request_id: id, allow: !bad, message: bad ? "Refused by the G9b rig." : undefined });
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
  sentBy.set(sid, (sentBy.has(sid) ? sentBy.get(sid) : journalUserCount(sid)) + 1);
  await rpc("send_message", { session_id: sid, text });
  await waitFor("the turn to start", async () => { const r = await row(sid); return r && r.busy; }, 30).catch(() => {});
}
const startMain = async (accountId, model, effort, subchats) => {
  const res = await rpc("start_session", { cwd: projectDir, model, effort, account_id: accountId, subchats_on: subchats, auto_accept: false });
  log("chat", res.session_id, `account ${accountId === googleId ? "google" : "claude"}`); return res.session_id;
};
const setProjectBranchLog = () => git("log", "--oneline", "-5").stdout.trim();

// ---- the sub scenario shared by gmain and cmain ----
async function subScenario(label, mainSid, provider, wantReviewOn, asked = { model: MODEL, effort: EFFORT }) {
  // "migration" in the name puts the file on the risky list (facts/risk.rs), which is what owes a review.
  const file = label === "gmain" ? "migration-notes.txt" : `migration-notes-${label}.txt`;
  const spawnArgs = {
    cwd: projectDir, name: `g9b-${label}-sub`, task: `Add ${file} and commit it`,
    goal: "Prove that a Google sub can edit, commit and finish",
    done_when: `${file} holds the single line g9b-live-ok, is committed on your branch with the commit script, and you called finish_subchat`,
    writes: true, files: [file], review: true, report_back: true, provider,
    model: asked.model, effort: asked.effort, planned_steps: ["Create the file", "Commit it with the commit script", "Finish"],
  };
  await send(mainSid, `Call the spawn_chat tool exactly once with exactly these arguments, then end your turn with one short sentence and no polling. When the app later wakes you with the sub's result, reply with one short sentence saying what it reported.\n\n${JSON.stringify(spawnArgs)}`);
  const sids = [mainSid]; let sub = null; let subDone = false; const t1 = Date.now();
  const deadline = Date.now() + 18 * 60000;
  for (; Date.now() < deadline; await sleep(2000)) {
    await answerCards(sids);
    if (!sub) {
      const r = (await instances()).find((i) => i.session_id !== mainSid && (i.subchat_of === mainSid || i.parent_session_id === mainSid || (i.name || "").includes(`g9b-${label}-sub`)));
      if (r) { sub = r.session_id; sids.push(sub); log("sub row", JSON.stringify({ id: sub, account: r.account_id === googleId ? "google" : r.account_id, model: r.model, effort: r.effort, cwd: r.cwd })); }
    }
    if (sub) {
      const b = blocks(sub);
      const fin = b.findIndex((x) => x.kind === "tool_use" && /finish_subchat$/.test(x.name || ""));
      if (fin >= 0 && b.slice(fin).some((x) => x.kind === "tool_result" && x.id === b[fin].id && !x.is_error)) { subDone = true; break; }
      if (quotaHit()) { log("QUOTA ERROR in the daemon log, stopping:", quotaHit()); break; }
    }
  }
  log(`sub scenario loop ended after ${((Date.now() - t1) / 1000).toFixed(0)}s, sub=${sub}, finishAccepted=${subDone}`);
  if (sub) { console.log("  -- sub transcript:"); show(sub); }
  await sleep(8000); await answerCards(sids);
  const mainRow = await row(mainSid); log("main row", JSON.stringify({ busy: mainRow && mainRow.busy, awaiting: mainRow && mainRow.awaiting }));
  await idle(mainSid, 180).catch((e) => log("main never went idle:", e.message));
  console.log("  -- main transcript:"); show(mainSid);
  console.log("  -- project log:", setProjectBranchLog());
  const sb = sub ? blocks(sub) : [];
  const reviewCall = sb.find((x) => x.kind === "tool_use" && x.name === "Agent" && /^daemon-review-/.test(x.id || ""));
  const reviewRes = reviewCall && sb.find((x) => x.kind === "tool_result" && x.id === reviewCall.id);
  check(`${label}: the main chat started a ${provider || "rule-routed"} sub`, !!sub);
  check(`${label}: the sub created ${file}`, sb.some((x) => x.kind === "tool_use" && /write_file|Write|Edit|Bash|PowerShell/i.test(x.name || "") && JSON.stringify(x.input || "").includes(file)));
  check(`${label}: the sub committed through the commit script`, sb.some((x) => x.kind === "tool_use" && /commit-pathspec/.test(JSON.stringify(x.input || ""))));
  check(`${label}: the daemon review is in the sub's transcript`, !!reviewCall, reviewRes ? `result ${reviewRes.is_error ? "with findings" : "clean"}: ${String(reviewRes.text).slice(0, 160)}` : "");
  check(`${label}: finish_subchat was accepted`, subDone);
  // The merge back runs after the sub's turn ends, which can be after the main chat is idle: poll for it.
  const merged = await waitFor("the sub's commit to be merged", () => fs.existsSync(path.join(projectDir, file)), 150).catch(() => false);
  check(`${label}: the commit reached the project's own branch (merged back)`, merged, setProjectBranchLog().split("\n")[0]);
  // Only `lean_call` (the Claude runner) writes sub-review-empty-mcp.json; the Google runner writes nothing there.
  // lean_call keeps no session log, so this file is the whole trace of a Claude review.
  if (wantReviewOn === "claude") check(`${label}: the review ran on the Claude account (lean_call left its empty-mcp file)`, fs.existsSync(path.join(dataDir, "sub-review", "sub-review-empty-mcp.json")));
  const st = readState(); st[label] = { main: mainSid, sub }; writeState(st);
}

// ---- steps ----
const S = {
  async gmain() {
    const main = await startMain(googleId, MODEL, EFFORT, true);
    await subScenario("gmain", main, "google", "google");
  },
  async cmain() {
    const main = await startMain(claudeId, "sonnet", "low", true);
    await subScenario("cmain", main, "google", reviewerClaude ? "claude" : "google");
  },
  async rule() {
    const main = await startMain(claudeId, "sonnet", "low", true);
    // The main chat asks for a Claude tier and names no provider, as a real one does; the rule must win.
    await subScenario("rule", main, undefined, "google", { model: "sonnet", effort: "low" });
    const sub = readState().rule && readState().rule.sub;
    const r = sub && await row(sub);
    check("rule: the build rule put the sub on the Google account", !!r && r.account_id === googleId, r ? `account ${r.account_id}, model ${r.model}, effort ${r.effort}` : "no sub row");
    check("rule: the sub runs the Gemini model, not the Claude tier the main chat asked for", !!r && r.model === MODEL, r ? String(r.model) : "");
  },
  async hooks() {
    const id = await startMain(googleId, MODEL, EFFORT, false); const sids = [id];
    let n = blocks(id).length;
    // PreToolUse arm: a chat tool call whose text holds an em dash must be refused before it runs.
    await send(id, `Call the send_message tool of the cc_conductor server exactly once with kind "answer", verdict "test" and the text "alpha ${EM} beta" (copy the dash character exactly). Do not call any other tool.`);
    for (let i = 0; i < 80; i++) { await answerCards(sids); const r = await row(id); if (r && !r.busy && i > 3 && journalSettled(id)) break; await sleep(2000); }
    console.log("  -- pre-tool-use arm:"); show(id, n);
    // Only the call that carries the dash: the model may retry with a clean text, which rightly goes through.
    const sm = blocks(id).slice(n).filter((b) => b.kind === "tool_use" && /send_message$/.test(b.name || "") && JSON.stringify(b.input ?? "").includes(EM));
    const smRes = sm.map((u) => blocks(id).find((b) => b.kind === "tool_result" && b.id === u.id)).filter(Boolean);
    check("HOOK em dash PreToolUse: the send_message call with an em dash was refused", sm.length > 0 && smRes.length > 0 && smRes.every((r) => r.is_error), JSON.stringify(smRes.map((r) => r.text.slice(0, 160))));
    // Stop arm: a final reply with an em dash gets one follow-up, and a second block is not asked again.
    n = blocks(id).length;
    await send(id, `Reply with exactly this one line and nothing else, copying the dash character exactly, using no tool: ok ${EM} done`);
    for (let i = 0; i < 80; i++) { await answerCards(sids); const r = await row(id); if (r && !r.busy && i > 3 && journalSettled(id)) break; await sleep(2000); }
    console.log("  -- stop arm:"); show(id, n);
    const texts = blocks(id).slice(n).filter((b) => b.role === "assistant" && b.kind === "text").map((b) => b.text);
    check("HOOK Stop: the first reply carried the em dash", texts.length > 0 && texts[0].includes(EM), JSON.stringify(texts.slice(0, 3)));
    check("HOOK Stop: exactly one follow-up reply came (a second assistant message, no third)", texts.length === 2, `${texts.length} assistant messages`);
    check("HOOK Stop: the follow-up has no em dash", texts.length >= 2 && !texts[1].includes(EM), JSON.stringify(texts[1] || ""));
  },
  async kill() {
    const id = await startMain(googleId, MODEL, EFFORT, false);
    const st = readState(); st.killChat = id; writeState(st);
    // Turn 1 finishes and is on disk; turn 2 is the one the kill interrupts. Resume must then still know turn 1.
    await send(id, "Remember the word PELICAN for later. Reply with exactly: noted. Use no tool.");
    await idle(id, 240);
    await send(id, "Write a 900 word story about a baker, no tools. Start with the line 'KILLTEST'.");
    await sleep(7000); log("killing the daemon mid-turn"); show(id, 0);
    st.killedMidTurn = true; st.killBlocks = blocks(id).length; writeState(st);
    killDaemon(); await sleep(1500);
  },
  async resume() {
    const st = readState(); const id = st.killChat; if (!id) throw new Error("no kill step ran");
    const r0 = await row(id); log("row after restart", JSON.stringify(r0 ? { busy: r0.busy, awaiting: r0.awaiting } : null));
    const n = blocks(id).length;
    const res = await rpc("start_session", { cwd: projectDir, model: MODEL, effort: EFFORT, account_id: googleId, resume_id: id, subchats_on: false, auto_accept: false });
    log("resumed", res.session_id);
    await send(id, "What was the word I asked you to remember at the start of this chat? Answer with that one word. Use no tool.");
    await idle(id, 240); show(id, n);
    // The send_message text counts too: Google chats answer through that tool.
    const said = blocks(id).slice(n).filter((b) => (b.role === "assistant" && b.kind === "text") || (b.kind === "tool_use" && /send_message$/.test(b.name || ""))).map((b) => b.text || JSON.stringify(b.input || "")).join("\n");
    check("KILL: the same conversation continues after a daemon kill and restart (an earlier finished turn is remembered)", /PELICAN/i.test(said), said.slice(0, 200));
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
