// Static analysis + lightweight DOM checks for the sidemenu wiring.
// Rewired from the deleted src/dashboard.js to read from src/main.ts and
// src/shared/sidemenu.ts where the logic now lives.

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const distDir = join(__dirname, "..", "src");
const html = readFileSync(join(distDir, "index.html"), "utf8");
const mainTs = readFileSync(join(distDir, "main.ts"), "utf8");
const sidemenuTs = readFileSync(join(distDir, "shared", "sidemenu.ts"), "utf8");
const combinedJs = `${mainTs}\n${sidemenuTs}`;

describe("sidemenu markup", () => {
  it("includes a backdrop and an aside element", () => {
    expect(html).toMatch(/id="sidemenuBackdrop"/);
    expect(html).toMatch(/<aside[^>]*id="sidemenu"/);
  });

  it("has the top-level nav items with data-view attributes", () => {
    for (const view of ["schedule", "settings"]) {
      expect(html).toMatch(new RegExp(`data-view="${view}"`));
    }
    // The menu names Jarvis, Schedule and Settings (Jarvis home R4): Jarvis is the way into the chats,
    // and the old Dashboard screen is gone.
    for (const view of ["dashboard", "sessions"]) {
      expect(html).not.toMatch(new RegExp(`data-view="${view}"`));
    }
    // News is retired and the Skills list page is gone (a skill opens from a mention or a
    // slash-menu row), so none of them has a nav entry.
    for (const view of ["news", "skills"]) {
      expect(html).not.toMatch(new RegExp(`data-view="${view}"`));
    }
    // Projects moved into the Chats window (a project's dashboard opens from a
    // chat header), so the main window has no Projects page to navigate to.
    expect(html).not.toMatch(/data-view="projects"/);
  });

  it("a top-level view draws its burger through menuLead, which the phone skips", () => {
    // The desktop's burger lives in shared/menu-lead.ts so the phone, whose bottom bar
    // is the navigation, can draw none.
    const scheduleTs = readFileSync(join(distDir, "views", "schedule", "schedule.ts"), "utf8");
    expect(scheduleTs).toMatch(/\$\{menuLead\(\)\}/);
    const lead = readFileSync(join(distDir, "shared", "menu-lead.ts"), "utf8");
    expect(lead).toMatch(/class="icon-btn burger"/);
    expect(lead).toMatch(/data-burger="true"/);
    expect(lead).toMatch(/if \(!isRemote\(\)\)/);
  });
});

describe("sidemenu wiring", () => {
  it("TS references sidemenu IDs and attaches a backdrop click handler", () => {
    expect(combinedJs).toMatch(/sidemenuBackdrop/);
    expect(combinedJs).toMatch(/sidemenu(?!Backdrop)/);
  });

  it("TS iterates over .sidemenu-nav-item elements", () => {
    expect(combinedJs).toMatch(/\.sidemenu-nav-item/);
  });
});
