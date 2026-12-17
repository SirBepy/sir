// Cuts one tool call's wire messages out of an acp-probe log into a small, scrubbed jsonl fixture.
// Usage: node scripts/acp-probe/extract-fixtures.mjs <log.jsonl> <outDir> <fixture>=<agyToolName>[#n] ...
//   e.g. execute-run_command=run_command  edit-edit_file=edit_file#0
// A fixture holds, one JSON object per line ({"dir":"in"|"out","msg":...}): the `tool_call`, every
// `tool_call_update` for that call, and the `session/request_permission` request with our reply when agy asked.
// Scrubbing: the session id and tool call ids become fixed placeholders, the probe's folders become C:\proj,
// and the script fails when the user's name or home folder is still in the output.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { resolve } from "node:path";

const [log, outDir, ...specs] = process.argv.slice(2);
const rows = readFileSync(log, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const update = (r) => (r.dir === "in" && r.msg.method === "session/update" ? r.msg.params.update : null);
mkdirSync(outDir, { recursive: true });

// The probe scenarios run in C:\tmp\acp-s10\work (and read C:\tmp\acp-s10\outside); every spelling agy uses
// (backslash, forward slash, leading slash, JSON-escaped) maps to the same neutral project path.
const PATHS = [
  [/\/?C:(?:\\\\|\\|\/)tmp(?:\\\\|\\|\/)acp-s10(?:\\\\|\\|\/)work/gi, (m) => m.startsWith("/") ? "/C:/proj" : m.includes("\\\\") ? "C:\\\\proj" : m.includes("\\") ? "C:\\proj" : "C:/proj"],
  [/\/?C:(?:\\\\|\\|\/)tmp(?:\\\\|\\|\/)acp-s10(?:\\\\|\\|\/)outside/gi, (m) => m.startsWith("/") ? "/C:/other" : m.includes("\\\\") ? "C:\\\\other" : m.includes("\\") ? "C:\\other" : "C:/other"],
  [/\/?C:(?:\\\\|\\|\/)tmp(?:\\\\|\\|\/)acp-s10/gi, (m) => m.startsWith("/") ? "/C:/proj-parent" : m.includes("\\\\") ? "C:\\\\proj-parent" : m.includes("\\") ? "C:\\proj-parent" : "C:/proj-parent"],
];
const scrub = (obj, ids) => {
  let s = JSON.stringify(obj);
  for (const [from, to] of ids) s = s.split(from).join(to);
  for (const [re, fn] of PATHS) s = s.replace(re, fn);
  return JSON.parse(s);
};

for (const spec of specs) {
  const [fixture, want] = spec.split("=");
  const [name, nth = "0"] = want.split("#");
  const calls = rows.filter((r) => update(r)?.sessionUpdate === "tool_call" && update(r).name === name);
  const first = calls[Number(nth)];
  if (!first) throw new Error(`no tool_call named ${name} #${nth} in ${log}`);
  const callId = update(first).toolCallId;
  const out = [];
  let permId;
  for (const r of rows) {
    const u = update(r);
    if (u && u.toolCallId === callId) out.push(r);
    else if (r.dir === "in" && r.msg.method === "session/request_permission" && r.msg.params.toolCall?.toolCallId === callId) { out.push(r); permId = r.msg.id; }
  }
  if (permId !== undefined) {
    const reply = rows.find((r) => r.dir === "out" && r.msg.id === permId && r.msg.result);
    if (reply) out.push(reply);
  }
  const sessionId = update(first) && rows.find((r) => r.dir === "in" && r.msg.params?.sessionId)?.msg.params.sessionId;
  const text = out.map((r) => JSON.stringify(scrub({ dir: r.dir, msg: r.msg }, [[sessionId, "SESSION-ID"], [callId, "call_1"]]))).join("\n") + "\n";
  for (const secret of [userInfo().username, homedir().replace(/\\/g, "\\\\"), homedir().replace(/\\/g, "/")]) {
    if (secret && text.toLowerCase().includes(secret.toLowerCase())) throw new Error(`${fixture}: still contains ${secret.length > 12 ? "the home folder" : "the user name"}`);
  }
  writeFileSync(resolve(outDir, `${fixture}.jsonl`), text);
  console.log(fixture, out.length, "lines");
}
