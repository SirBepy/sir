import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { APP_NAME } from "../src/shared/app-name";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

describe("the visible app name", () => {
  it("is Sir, in the TS constant and the Rust one", () => {
    expect(APP_NAME).toBe("Sir");
    expect(read("src-tauri/src/util/mod.rs")).toContain(`pub const APP_NAME: &str = "${APP_NAME}";`);
  });

  it("shows in the static page title and side menu header", () => {
    const html = read("src/index.html");
    expect(html).toContain(`<title>${APP_NAME}</title>`);
    expect(html).toContain(`<div class="sidemenu-header">${APP_NAME}</div>`);
  });

  it("names the browser extension with it, keeping its pinned manifest key", () => {
    const manifest = JSON.parse(read("browser-extension/manifest.json"));
    expect(manifest.name).toBe(`${APP_NAME} Browser Bridge`);
    expect(manifest.key).toMatch(/^MIIBIjANBgkq/);
  });

  it("leaves the hidden ids alone: productName keys the NSIS install folder and the release asset names", () => {
    const conf = JSON.parse(read("src-tauri/tauri.conf.json"));
    expect(conf.productName).toBe("Claude Conductor");
    expect(conf.identifier).toBe("com.sirbepy.claudeconductor");
    expect(JSON.parse(read("android/src-tauri/tauri.conf.json")).identifier).toBe("com.sirbepy.conductor.mobile");
  });
});
