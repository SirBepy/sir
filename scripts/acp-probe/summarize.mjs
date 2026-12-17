// One line per interesting wire message of an acp-probe log, to read what a scenario did without opening the raw jsonl.
// Usage: node scripts/acp-probe/summarize.mjs <log.jsonl> [--full]
// Prints prompts, tool calls (kind, title, status, name), permission requests (options, our answer) and errors.
import { readFileSync } from "node:fs";

const full = process.argv.includes("--full");
const rows = readFileSync(process.argv[2], "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
const cut = (v, n = 220) => { const s = typeof v === "string" ? v : JSON.stringify(v); return full || s.length <= n ? s : s.slice(0, n) + "..."; };
let n = 0;
for (const { dir, msg } of rows) {
  if (dir === "out" && msg.method === "session/prompt") console.log(`\n#${++n} PROMPT`, cut(msg.params.prompt?.[0]?.text, 160));
  else if (dir === "out" && msg.method && msg.method !== "session/prompt") console.log("  OUT", msg.method, cut(msg.params ?? {}, 160));
  else if (dir === "out" && msg.result?.outcome) console.log("  ANSWER to permission id", msg.id, cut(msg.result));
  else if (dir === "in" && msg.method === "session/request_permission") {
    const tc = msg.params.toolCall ?? {};
    console.log("  PERMISSION id", JSON.stringify(msg.id), "tool", tc.toolCallId, tc.kind, cut(tc.title, 100), "options", cut((msg.params.options ?? []).map((o) => `${o.optionId}:${o.kind}`)), msg.params._meta ? "meta " + cut(msg.params._meta, 200) : "");
  } else if (dir === "in" && msg.method === "session/update") {
    const u = msg.params.update ?? {};
    if (u.sessionUpdate === "tool_call") console.log("  TOOL_CALL", u.toolCallId, u.kind, u.status, cut(u.title, 100), "name=" + u.name);
    else if (u.sessionUpdate === "tool_call_update") console.log("  TOOL_UPDATE", u.toolCallId, u.status ?? "", u.kind ?? "", cut(u.title ?? "", 80));
    else if (full && u.sessionUpdate === "agent_message_chunk") console.log("  TEXT", cut(u.content?.text ?? "", 200));
    else if (u.sessionUpdate === "current_mode_update" || u.sessionUpdate === "config_option_update") console.log("  ", u.sessionUpdate, cut(u.currentModeId ?? u.configOptions?.map((o) => o.id + "=" + o.currentValue), 200));
  } else if (dir === "in" && msg.error) console.log("  ERROR", cut(msg.error, 300));
  else if (dir === "in" && msg.result?.stopReason) console.log("  STOP", msg.result.stopReason);
  else if (dir === "exit" || dir === "stdin-error") console.log("  ", dir, cut(msg));
}
