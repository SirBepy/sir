// A hook command for the G0b-rest check "does agy acp run hooks.json": it appends one line per call to HOOK_LOG
// (default C:/tmp/acp-g0b/hooklog/hooks.jsonl) with the event name, the payload keys, the tool name and the cwd, and answers
// the way a policy hook would: deny for an ask_question call when the command line carries the argument `deny-ask`, else `{}`.
// Usage in hooks.json: "command": "node <this file> [deny-ask]"
import { appendFileSync, readFileSync } from "node:fs";

const logPath = process.env.HOOK_LOG ?? "C:/tmp/acp-g0b/hooklog/hooks.jsonl";
const denyAsk = process.argv.includes("deny-ask");
let payload = {};
try { payload = JSON.parse(readFileSync(0, "utf8")); } catch (e) { payload = { parseError: String(e) }; }
const tool = payload.toolCall?.name;
appendFileSync(logPath, JSON.stringify({
  t: Date.now(),
  event: payload.hookEventName,
  tool,
  args: payload.toolCall?.args,
  keys: Object.keys(payload),
  cwd: payload.cwd,
  conversationId: payload.conversationId,
  lastUserInput: (payload.lastUserInput ?? "").slice(0, 80),
  hookProcessCwd: process.cwd(),
  continuationActive: payload.continuationActive,
}) + "\n");
if (denyAsk && payload.hookEventName === "PreToolUse" && tool === "ask_question") {
  console.log(JSON.stringify({ decision: "deny", reason: "ask_question is disabled here, use the cc_conductor ask_user_question tool" }));
} else {
  console.log("{}");
}
