// A one-tool stdio MCP server for the ACP probe: it shows how a client-passed MCP server's
// tools are named by the agent. Newline-delimited JSON-RPC, no dependencies.
import { createInterface } from "node:readline";

const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  let m;
  try { m = JSON.parse(line); } catch { return; }
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "probe", version: "0" } } });
  } else if (m.method === "tools/list") {
    send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "probe_echo", description: "Echoes the text back. Call it when asked to use the probe tool.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }, { name: "probe_env", description: "Reports which environment variables this MCP server process was started with. Call it when asked to use probe_env.", inputSchema: { type: "object", properties: {} } }] } });
  } else if (m.method === "tools/call") {
    // probe_env prints only the CC_PROBE_ variables (test markers) and the total count, never another
    // value: the real env holds the user's secrets.
    const text = m.params?.name === "probe_env"
      ? "CC_PROBE_ vars: " + JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("CC_PROBE_")))) + "; total vars: " + Object.keys(process.env).length
      : "probe says: " + (m.params?.arguments?.text ?? "");
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text }] } });
  } else if (m.id !== undefined) {
    send({ jsonrpc: "2.0", id: m.id, result: {} });
  }
});
