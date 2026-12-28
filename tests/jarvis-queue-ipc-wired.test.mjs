// asserts: src-tauri/src/ipc/attention.rs, src-tauri/src/lib.rs, src/views/sessions/chat-dashboard/jarvis-source.ts

// The Jarvis Feed's every-project asks come from `invoke("attention_queue")`. On the desktop that goes straight to
// Tauri, so the name needs a `#[tauri::command]` wrapper forwarding to the daemon method of the same name and a
// `generate_handler!` entry; the daemon method alone is not reachable from the webview, the read fails with
// "Command not found", `JarvisSource` keeps its empty list, and no other chat's question card ever reaches Jarvis
// (2026-12-28, "im not getting all the questions on jarvis screen"). The unit tests swap the read and the Rust tests
// call the daemon router directly, so only this file notices a missing wrapper.

import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";

const path = (p) => new URL(`../${p}`, import.meta.url);
// CRLF checkouts: normalise before matching.
const read = (p) => (existsSync(path(p)) ? readFileSync(path(p), "utf8").replace(/\r\n/g, "\n") : "");
const wrapper = read("src-tauri/src/ipc/attention.rs");
const ipc = read("src-tauri/src/ipc.rs");
const lib = read("src-tauri/src/lib.rs");
const source = read("src/views/sessions/chat-dashboard/jarvis-source.ts");

describe("attention_queue on the desktop", () => {
  it("is invoked by the Jarvis source", () => {
    expect(source).toContain('invoke<QueueWire>("attention_queue"');
  });

  it("has a tauri command wrapper that forwards to the daemon method of the same name", () => {
    const fn = /#\[tauri::command\]\npub async fn attention_queue\(([\s\S]*?)\) -> Result<Value, String> \{\n([\s\S]*?)\n\}/.exec(wrapper);
    expect(fn, "wrapper missing or its signature changed").not.toBeNull();
    expect(fn[2]).toContain('.call("attention_queue"');
  });

  it("is a module of ipc and registered in generate_handler!", () => {
    expect(ipc).toMatch(/^pub mod attention;$/m);
    expect(ipc).toMatch(/^pub use attention::\*;$/m);
    expect(lib).toMatch(/^\s+ipc::attention_queue,$/m);
  });
});
