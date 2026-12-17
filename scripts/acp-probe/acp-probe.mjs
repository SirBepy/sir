// Drives `agy acp` by hand for the harness-adapter spike (the Gemini plan's first round).
// Usage: node scripts/acp-probe/acp-probe.mjs <scenario.json>
// Scenario keys: cwd, env (extra env), unsetEnv (names removed from the env), args (extra agy args),
// agy (binary), out (jsonl path), steps[]. Every wire message is appended to <out> so the facts in
// docs/architecture/harness-adapter.md can be re-checked.
// Step kinds: {"initialize":{...}} {"authenticate":{methodId}} {"new":{mcp:[names],meta:{...}}}
// {"load":{sessionId,mcp}} {"call":{method,params,withSession}} {"setConfig":{configId,value}}
// {"setMode":{modeId}} {"prompt":"text","permission":"allow|reject|cancel","timeoutMs":n} {"wait":ms} {"kill":true}
import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const scenarioPath = resolve(process.argv[2]);
const scenario = JSON.parse(readFileSync(scenarioPath, "utf8"));
// The default log sits beside the scenario (a gitignored *.jsonl) because it records the account tier.
const out = resolve(dirname(scenarioPath), scenario.out ?? "acp-probe.out.jsonl");
// ACP wants an absolute cwd; resolving once keeps spawn and session/new on the same folder.
const cwd = resolve(scenario.cwd ?? process.cwd());
writeFileSync(out, "");
const log = (dir, msg) => appendFileSync(out, JSON.stringify({ t: Date.now(), dir, msg }) + "\n");

// These env vars switch agy to metered API billing; the probe must never inherit them.
const METERED = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_APPLICATION_CREDENTIALS", "AGY_ACP_CCPA_PROJECT", "AGY_ACP_ENABLE_OAUTH"];
const env = { ...process.env, ...(scenario.env ?? {}) };
for (const k of [...METERED, ...(scenario.unsetEnv ?? [])]) delete env[k];
const child = spawn(scenario.agy ?? "agy", ["acp", ...(scenario.args ?? [])], {
  cwd,
  env,
  stdio: ["pipe", "pipe", "pipe"],
});
child.stdin.on("error", (e) => log("stdin-error", String(e)));
let nextId = 1;
const pending = new Map();
let permissionPolicy = "allow";
const updates = [];
let buf = "";
child.stdout.on("data", (d) => {
  buf += d.toString();
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { log("bad", line); continue; }
    log("in", msg);
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    } else if (msg.method && msg.id !== undefined) {
      serverRequest(msg);
    } else if (msg.method === "session/update") {
      updates.push(msg.params);
    }
  }
});
child.stderr.on("data", (d) => log("stderr", d.toString()));
// A dead agy must end the run, not leave an awaited request hanging forever.
let expectExit = false;
child.on("exit", (code, sig) => {
  log("exit", { code, sig });
  console.log("agy exited", { code, sig }, "log:", out);
  process.exit(expectExit ? 0 : 1);
});

function send(msg) { log("out", msg); child.stdin.write(JSON.stringify(msg) + "\n"); }
function request(method, params, timeoutMs = 120000) {
  const id = nextId++;
  return new Promise((res) => {
    const t = setTimeout(() => { pending.delete(id); res({ error: { code: -1, message: `probe timeout after ${timeoutMs} ms` } }); }, timeoutMs);
    pending.set(id, (m) => { clearTimeout(t); res(m); });
    send({ jsonrpc: "2.0", id, method, params });
  });
}
function serverRequest(msg) {
  if (msg.method === "session/request_permission") {
    const opts = msg.params.options ?? [];
    let outcome;
    if (permissionPolicy === "cancel") outcome = { outcome: "cancelled" };
    else {
      const want = permissionPolicy === "allow" ? /allow/ : /reject/;
      const pick = opts.find((o) => want.test(o.kind)) ?? opts[0];
      outcome = pick ? { outcome: "selected", optionId: pick.optionId } : { outcome: "cancelled" };
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { outcome } });
  } else {
    send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "not supported by probe" } });
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mcpEntry = (name) => ({ name, command: process.execPath, args: [resolve(here, "probe-mcp.mjs")], env: [] });

let sessionId = scenario.sessionId;
for (const step of scenario.steps) {
  if (step.initialize) {
    const r = await request("initialize", { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "conductor-probe", version: "0" }, ...step.initialize });
    console.log("initialize ->", JSON.stringify(r).slice(0, 1500));
  } else if (step.authenticate) {
    const r = await request("authenticate", step.authenticate);
    console.log("authenticate ->", JSON.stringify(r).slice(0, 600));
  } else if (step.new) {
    const mcpServers = (step.new.mcp ?? []).map(mcpEntry);
    const r = await request("session/new", { cwd, mcpServers, ...(step.new.meta ? { _meta: step.new.meta } : {}) });
    sessionId = r.result?.sessionId ?? sessionId;
    console.log("session/new ->", JSON.stringify(r).slice(0, 3000));
  } else if (step.call) {
    const r = await request(step.call.method, { ...(step.call.withSession ? { sessionId } : {}), ...(step.call.params ?? {}) });
    console.log(step.call.method, "->", JSON.stringify(r).slice(0, 2500));
  } else if (step.load) {
    const mcpServers = (step.load.mcp ?? []).map(mcpEntry);
    sessionId = step.load.sessionId ?? sessionId;
    const r = await request("session/load", { sessionId, cwd, mcpServers });
    console.log("session/load ->", JSON.stringify(r).slice(0, 1500));
  } else if (step.setConfig) {
    const r = await request("session/set_config_option", { sessionId, ...step.setConfig });
    console.log("set_config_option ->", JSON.stringify(r).slice(0, 1500));
  } else if (step.setMode) {
    const r = await request("session/set_mode", { sessionId, ...step.setMode });
    console.log("set_mode ->", JSON.stringify(r).slice(0, 600));
  } else if (step.prompt !== undefined) {
    permissionPolicy = step.permission ?? "allow";
    updates.length = 0;
    const timer = setTimeout(() => { send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } }); }, step.timeoutMs ?? 180000);
    const r = await request("session/prompt", { sessionId, prompt: [{ type: "text", text: step.prompt }] }, (step.timeoutMs ?? 180000) + 60000);
    clearTimeout(timer);
    console.log("session/prompt ->", JSON.stringify(r).slice(0, 1500));
    console.log("updates:", updates.map((u) => u.update?.sessionUpdate).join(","));
  } else if (step.wait) {
    await sleep(step.wait);
  } else if (step.kill) {
    expectExit = true;
    child.kill();
  }
}
expectExit = true;
child.stdin.end();
await sleep(500);
child.kill();
console.log("log:", out);
