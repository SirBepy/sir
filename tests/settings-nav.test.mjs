// @vitest-environment jsdom
// The desktop Settings page's sidebar: its search finds sections by title,
// keyword and the named rows inside them, its groups follow the Settings root,
// and it lights up the section a page belongs to.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const focusSettingRow = vi.fn(async () => true);
vi.mock("../src/views/command-palette/settings-focus.ts", () => ({ focusSettingRow }));

const { matchSections, sectionFor, mountSettingsNav } = await import("../src/views/settings/settings-nav.ts");
const { SETTINGS_PAGES } = await import("../src/views/command-palette/settings-index.ts");

const titles = (q) => matchSections(q).map((m) => m.page.title);

// jsdom has no layout, so no scrollIntoView.
Element.prototype.scrollIntoView = () => {};

beforeEach(() => {
  document.body.innerHTML = "";
  focusSettingRow.mockClear();
});

describe("matchSections", () => {
  it("finds every page for an empty query", () => {
    expect(titles("  ")).toEqual(SETTINGS_PAGES.map((p) => p.title));
  });

  it("matches a title, a keyword or a heading, ignoring case", () => {
    expect(titles("APPEAR")).toEqual(["Appearance"]);
    expect(titles("theme")).toEqual(["Appearance"]);
    expect(titles("system")).toEqual(["Power & startup", "Mail deep dives", "Shortcuts", "Data & storage", "About & updates"]);
  });

  it("finds a page by a row inside it and names that row", () => {
    const [hit, ...rest] = matchSections("push-to");
    expect(rest).toEqual([]);
    expect(hit.page.title).toBe("Voice & dictation");
    expect(hit.rows).toEqual(["Push-to-talk"]);
  });

  it("needs every word of a query", () => {
    expect(titles("mute sounds")).toEqual(["Notifications"]);
    expect(titles("mute nonsense")).toEqual([]);
  });
});

describe("sectionFor", () => {
  it("is the page itself, a parent section, or none", () => {
    expect(sectionFor("settings-feed")).toBe("settings-feed");
    expect(sectionFor("character-detail")).toBe("settings-characters");
    expect(sectionFor("skills")).toBe(null);
  });
});

describe("groups", () => {
  it("puts each page under the heading the Settings root shows it under", () => {
    const src = readFileSync(join(import.meta.dirname, "../src/views/settings/settings.ts"), "utf8");
    const want = new Map();
    for (const part of src.split('<div class="kit-section-title">').slice(1)) {
      const group = part.slice(0, part.indexOf("<")).replace("&amp;", "&");
      for (const m of part.matchAll(/nav\("(settings-[a-z-]+)"\)/g)) want.set(m[1], group);
    }
    for (const p of SETTINGS_PAGES) expect(p.group, p.route).toBe(want.get(p.route));
  });
});

describe("mountSettingsNav", () => {
  function mount() {
    const aside = document.createElement("aside");
    document.body.appendChild(aside);
    const go = vi.fn();
    const nav = mountSettingsNav(aside, { pages: SETTINGS_PAGES, go });
    const input = aside.querySelector(".sp-search-input");
    const type = (v) => { input.value = v; input.dispatchEvent(new Event("input")); };
    const items = () => [...aside.querySelectorAll(".sp-ni")];
    return { aside, go, nav, input, type, items };
  }

  it("lists every section under its heading and opens one on a click", () => {
    const { aside, go, items } = mount();
    expect(items().length).toBe(SETTINGS_PAGES.length);
    expect([...aside.querySelectorAll(".sp-ng")].map((e) => e.textContent)).toEqual(["Look & sound", "Chats", "Accounts", "System"]);
    items().find((b) => b.textContent.includes("Feed")).click();
    expect(go).toHaveBeenCalledWith("settings-feed");
  });

  it("lights up the open section, and keeps it lit through a search", () => {
    const { nav, type, items } = mount();
    nav.setActive("settings-modes");
    expect(items().filter((b) => b.classList.contains("on")).map((b) => b.dataset.go)).toEqual(["settings-modes"]);
    type("mod");
    expect(items().find((b) => b.dataset.go === "settings-modes").getAttribute("aria-current")).toBe("page");
  });

  it("filters as Joe types, hides empty headings, and says when nothing matches", () => {
    const { aside, type, items } = mount();
    type("power");
    expect(items().map((b) => b.dataset.go)).toEqual(["settings-power"]);
    expect([...aside.querySelectorAll(".sp-ng")].map((e) => e.textContent)).toEqual(["System"]);
    expect(aside.querySelector(".sp-empty").hidden).toBe(true);
    type("zzzz");
    expect(items()).toEqual([]);
    expect(aside.querySelector(".sp-empty").hidden).toBe(false);
  });

  it("Enter in the field opens the first match, and a row hit flashes that row", () => {
    const { go, input, type } = mount();
    type("launch at login");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(go).toHaveBeenCalledWith("settings-power");
    expect(focusSettingRow).toHaveBeenCalledWith("Launch at login", expect.anything());
  });

  it("ArrowDown walks from the field into the list and ArrowUp back out", () => {
    const { input, items } = mount();
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(document.activeElement).toBe(items()[0]);
    items()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(document.activeElement).toBe(input);
  });
});
