// Runs one plain `agy` command (not ACP) with the metered-API env vars removed and saves its stdout and stderr to files,
// so a scratch result can be read without a shell redirect.
// Usage: node scripts/acp-probe/agy-run.mjs <outPrefix> <agy args...>     e.g.  ... C:/tmp/acp-g0b/usage usage --json
// Writes <outPrefix>.out.txt, <outPrefix>.err.txt and prints the exit code and the elapsed time.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

// Same list as acp-probe.mjs: these switch agy to metered API billing and must never reach it.
const METERED = ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_GENAI_USE_VERTEXAI", "GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_LOCATION", "GOOGLE_APPLICATION_CREDENTIALS", "AGY_ACP_CCPA_PROJECT", "AGY_ACP_ENABLE_OAUTH"];
const [prefix, ...args] = process.argv.slice(2);
const env = { ...process.env };
for (const k of METERED) delete env[k];
const t0 = Date.now();
const r = spawnSync(process.env.CC_AGY_BIN ?? "agy", args, { env, encoding: "utf8", timeout: 180000 });
writeFileSync(`${prefix}.out.txt`, r.stdout ?? "");
writeFileSync(`${prefix}.err.txt`, r.stderr ?? "");
console.log("exit", r.status, "signal", r.signal, "ms", Date.now() - t0, "stdout bytes", (r.stdout ?? "").length, "stderr bytes", (r.stderr ?? "").length);
