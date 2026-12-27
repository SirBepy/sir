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
    // Statistics was absorbed into the dashboard's widget registry and its
    // nav entry deleted (multi-account milestone 05) - see
    // src/views/dashboard/widget-registry.ts.
    for (const view of ["schedule", "settings"]) {
      expect(html).toMatch(new RegExp(`data-view="${view}"`));
    }
    // The menu names Jarvis, Schedule and Settings (Jarvis home R4): the Usage card's chart opens
    // the Dashboard, and Jarvis is the way into the chats.
    for (const view of ["dashboard", "sessions"]) {
      expect(html).not.toMatch(new RegExp(`data-view="${view}"`));
    }
    // News is retired; Characters lives in Settings and Skills is reached by clicking
    // a skill (a mention, a slash-menu row, a Home widget), so none of them has a nav entry.
    for (const view of ["news", "characters", "skills"]) {
      expect(html).not.toMatch(new RegExp(`data-view="${view}"`));
    }
    // Projects moved into the Chats window (a project's dashboard opens from a
    // chat header), so the main window has no Projects page to navigate to.
    expect(html).not.toMatch(/data-view="projects"/);
  });

  it("home view draws its burger through menuLead, which the phone skips", () => {
    // The desktop's burger lives in shared/menu-lead.ts so the phone, whose bottom bar
    // is the navigation, can draw none.
    const dashTs = readFileSync(join(distDir, "views", "dashboard", "dashboard.ts"), "utf8");
    expect(dashTs).toMatch(/\$\{menuLead\(\)\}/);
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
