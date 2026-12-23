// asserts: scripts/bootstrap-worktree.ps1

// The worktree bootstrap's two Android gradle checks, run on the script's own function
// definitions (the script itself needs pnpm and a submodule fetch): a copied
// tauri.settings.gradle that names an older tauri than the Cargo.lock pins is reported
// stale, and a gradle input counts as present only when it holds something.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const isWindows = process.platform === "win32";
const SCRIPT = resolve("scripts/bootstrap-worktree.ps1");

let dir;
beforeAll(() => { dir = mkdtempSync(join(tmpdir(), "bootstrap-gradle-")); });
afterAll(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });

const settings = (version) => `include ':tauri-android'\nproject(':tauri-android').projectDir = new File("C:\\\\Users\\\\x\\\\.cargo\\\\registry\\\\src\\\\index.crates.io-abc\\\\tauri-${version}\\\\mobile\\\\android")\n`;
const lock = (version) => `[[package]]\nname = "tao"\nversion = "0.1.0"\n\n[[package]]\nname = "tauri"\nversion = "${version}"\n`;

/** Runs the script's functions (not its body) and returns what `expr` prints. */
function run(expr) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${SCRIPT}', [ref]$null, [ref]$null)`,
    "foreach ($f in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $false)) { . ([scriptblock]::Create($f.Extent.Text)) }",
    expr,
  ].join("; ");
  return execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true }).trim();
}

describe.skipIf(!isWindows)("bootstrap-worktree.ps1 gradle checks", () => {
  it("reports a tauri.settings.gradle pinned to an older tauri than the Cargo.lock", () => {
    writeFileSync(join(dir, "old.gradle"), settings("2.10.1"));
    writeFileSync(join(dir, "Cargo.lock"), lock("2.11.5"));
    const out = run(`Get-StaleGradleSettingsReason '${join(dir, "old.gradle")}' '${join(dir, "Cargo.lock")}'`);
    expect(out).toContain("2.10.1");
    expect(out).toContain("2.11.5");
  });

  it("reports nothing when the versions agree, or when either file is missing", () => {
    writeFileSync(join(dir, "same.gradle"), settings("2.11.5"));
    writeFileSync(join(dir, "Cargo.lock"), lock("2.11.5"));
    expect(run(`Get-StaleGradleSettingsReason '${join(dir, "same.gradle")}' '${join(dir, "Cargo.lock")}'`)).toBe("");
    expect(run(`Get-StaleGradleSettingsReason '${join(dir, "none.gradle")}' '${join(dir, "Cargo.lock")}'`)).toBe("");
    expect(run(`Get-StaleGradleSettingsReason '${join(dir, "same.gradle")}' '${join(dir, "none.lock")}'`)).toBe("");
  });

  it("counts a gradle input as present only when it is a file or a folder with something in it", () => {
    writeFileSync(join(dir, "keystore.properties"), "x");
    mkdirSync(join(dir, "empty-generated"));
    mkdirSync(join(dir, "full-generated"));
    writeFileSync(join(dir, "full-generated", "TauriActivity.kt"), "x");
    const out = run([
      `"$(Test-GradleInputPresent '${join(dir, "keystore.properties")}')"`,
      `"$(Test-GradleInputPresent '${join(dir, "empty-generated")}')"`,
      `"$(Test-GradleInputPresent '${join(dir, "full-generated")}')"`,
      `"$(Test-GradleInputPresent '${join(dir, "missing")}')"`,
    ].join("; "));
    expect(out.split(/\r?\n/)).toEqual(["True", "False", "True", "False"]);
  });
});

// e2e/drivers is hardlinked from the main checkout instead of copied, so a new sub tree does not
// pay for every driver build again; a failed link falls back to a copy.
describe.skipIf(!isWindows)("bootstrap-worktree.ps1 Copy-TreeLinked", () => {
  const seed = (name) => {
    const src = join(dir, `${name}-src`);
    mkdirSync(join(src, "sub"), { recursive: true });
    writeFileSync(join(src, "msedgedriver.exe"), "driver-bytes");
    writeFileSync(join(src, "sub", "notes.txt"), "notes");
    return { src, dest: join(dir, `${name}-dest`) };
  };

  it("hardlinks every file (same bytes, link count 2) and keeps the folder layout", () => {
    const { src, dest } = seed("link");
    const out = run(`$r = Copy-TreeLinked '${src}' '${dest}'; "$($r.Linked),$($r.Copied)"`);
    expect(out).toBe("2,0");
    expect(readFileSync(join(dest, "sub", "notes.txt"), "utf8")).toBe("notes");
    expect(statSync(join(dest, "msedgedriver.exe")).nlink).toBe(2);
    expect(statSync(join(src, "sub", "notes.txt")).nlink).toBe(2);
  });

  it("copies a file whose link fails, so a different volume still gets the drivers", () => {
    const { src, dest } = seed("fallback");
    const out = run(`$r = Copy-TreeLinked '${src}' '${dest}' { param($t, $s) throw 'cross-volume' }; "$($r.Linked),$($r.Copied)"`);
    expect(out).toBe("0,2");
    expect(readFileSync(join(dest, "msedgedriver.exe"), "utf8")).toBe("driver-bytes");
    expect(statSync(join(dest, "msedgedriver.exe")).nlink).toBe(1);
  });

  it("leaves a file already in the destination alone", () => {
    const { src, dest } = seed("existing");
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, "msedgedriver.exe"), "local-build");
    const out = run(`$r = Copy-TreeLinked '${src}' '${dest}'; "$($r.Linked),$($r.Copied)"`);
    expect(out).toBe("1,0");
    expect(readFileSync(join(dest, "msedgedriver.exe"), "utf8")).toBe("local-build");
  });

  // A CI runner's temp folder is an 8.3 short path (C:\Users\RUNNER~1) while the files under it
  // list with long names; the mirror must not derive a target from the source root's length.
  it("mirrors a source given by its 8.3 short path to the same layout", () => {
    const { src, dest } = seed("a-long-folder-name-for-a-short-path");
    const short = run(`(New-Object -ComObject Scripting.FileSystemObject).GetFolder('${src}').ShortPath`);
    expect(short.length).toBeLessThan(src.length);
    const out = run(`$r = Copy-TreeLinked '${short}' '${dest}'; "$($r.Linked),$($r.Copied)"`);
    expect(out).toBe("2,0");
    expect(readFileSync(join(dest, "sub", "notes.txt"), "utf8")).toBe("notes");
  });
});
