// A readable digest of an acp-probe log: per prompt, the model's text joined (not one line per chunk), each tool call with its
// rawInput and rawOutput, each permission request with its options and our answer, errors, stop reasons and seconds since start.
// Usage: node scripts/acp-probe/digest.mjs <log.jsonl> [maxChars=400]
import { readFileSync } from "node:fs";

const max = Number(process.argv[3] ?? 400);
const rows = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const t0 = rows[0]?.t ?? 0;
const sec = (t) => ((t - t0) / 1000).toFixed(1).padStart(6) + "s";
const cut = (v) => { const s = typeof v === "string" ? v : JSON.stringify(v); return s.length <= max ? s : s.slice(0, max) + `...(${s.length})`; };
let text = "";
const flush = (t) => { if (text) { console.log(`${sec(t)}   TEXT: ${cut(text)}`); text = ""; } };
for (const { t, dir, msg } of rows) {
  if (dir === "out" && msg.method === "session/prompt") { flush(t); console.log(`\n${sec(t)} PROMPT(${msg.id}) ${cut(msg.params.prompt?.map((b) => b.text ?? b.type).join(" | "))}`); }
  else if (dir === "out" && msg.method && msg.method !== "session/prompt") { flush(t); console.log(`${sec(t)}   OUT ${msg.method} ${cut(msg.params ?? {})}`); }
  else if (dir === "out" && msg.result?.outcome) console.log(`${sec(t)}   ANSWER id ${msg.id} ${cut(msg.result)}`);
  else if (dir === "in" && msg.method === "session/request_permission") {
    flush(t);
    const tc = msg.params.toolCall ?? {};
    console.log(`${sec(t)}   PERMISSION id ${JSON.stringify(msg.id)} ${tc.kind} ${cut(tc.title)} options ${(msg.params.options ?? []).map((o) => `${o.optionId}:${o.kind}`).join(",")} ${msg.params._meta ? "meta " + cut(msg.params._meta) : ""}`);
  } else if (dir === "in" && msg.method === "session/update") {
    const u = msg.params.update ?? {};
    const k = u.sessionUpdate;
    if (k === "agent_message_chunk") text += u.content?.text ?? "";
    else if (k === "agent_thought_chunk") { /* thoughts are not part of the digest */ }
    else if (k === "tool_call") { flush(t); console.log(`${sec(t)}   CALL ${u.toolCallId} ${u.kind} ${u.name} ${cut(u.rawInput ?? u.args)}`); }
    else if (k === "tool_call_update") console.log(`${sec(t)}   UPD  ${u.toolCallId} ${u.status ?? ""} ${u.rawOutput !== undefined ? "out " + cut(u.rawOutput) : ""} ${u.content ? "content " + cut(u.content) : ""}`);
    else if (k === "usage_update" || k === "session_info_update" || k === "available_commands_update") { /* noise */ }
    else console.log(`${sec(t)}   ${k} ${cut(u)}`);
  } else if (dir === "in" && msg.error) { flush(t); console.log(`${sec(t)}   ERROR id ${msg.id} ${cut(msg.error)}`); }
  else if (dir === "in" && msg.result?.stopReason) { flush(t); console.log(`${sec(t)}   STOP id ${msg.id} ${msg.result.stopReason} usage ${cut(msg.result.usage ?? {})}`); }
  else if (dir === "in" && msg.id !== undefined && msg.result && !msg.result.stopReason && !msg.result.sessionId && !msg.result.agentInfo) console.log(`${sec(t)}   RESULT id ${msg.id} ${cut(msg.result)}`);
  else if (dir === "exit" || dir === "stdin-error" || dir === "rss" || dir === "shell" || dir === "probe") { flush(t); console.log(`${sec(t)}   ${dir.toUpperCase()} ${cut(msg)}`); }
  else if (dir === "stderr") console.log(`${sec(t)}   STDERR ${cut(String(msg).trim())}`);
}
flush(rows.at(-1)?.t ?? 0);
