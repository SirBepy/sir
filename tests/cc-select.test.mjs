// @vitest-environment jsdom
// asserts: src/shared/cc-select/cc-select.ts, src/shared/cc-select/cc-select.css

// <cc-select>, the app's dropdown: what a call site relies on (value and change), the keys,
// Escape closing only the list, the search box over ten rows, optgroups, and the phone sheet.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

await import("../src/shared/cc-select/cc-select.ts");
const { SEARCH_OVER } = await import("../src/shared/cc-select/cc-select.ts");

const opts = (n) => Array.from({ length: n }, (_, i) => `<option value="v${i}">Row ${i}</option>`).join("");
const mount = (inner, attrs = "") => {
  document.body.innerHTML = `<div id="host"><cc-select aria-label="Pick one" ${attrs}>${inner}</cc-select></div>`;
  return document.querySelector("cc-select");
};
const trigger = (sel) => sel.querySelector(".ccs-trigger");
const pop = () => document.querySelector(".ccs-pop:not(.is-leaving)");
const rows = () => [...document.querySelectorAll(".ccs-pop:not(.is-leaving) .ccs-row, .msheet .ccs-row")];
const key = (target, k, init = {}) => {
  const e = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const activeLabel = () => document.querySelector(".ccs-row.is-active")?.textContent;

beforeEach(() => { document.body.innerHTML = ""; });
afterEach(() => { vi.unstubAllGlobals(); });

describe("the element as a select stand-in", () => {
  it("shows the option marked selected, else the first, and reads it back as value", () => {
    expect(trigger(mount(opts(3))).textContent).toContain("Row 0");
    const sel = mount(`<option value="a">A</option><option value="b" selected>B</option>`);
    expect(sel.value).toBe("b");
    expect(trigger(sel).textContent).toContain("B");
  });

  it("options filled by code after connect are picked up: the marked one, else the first", async () => {
    const sel = mount("");
    expect(sel.value).toBe("");
    sel.innerHTML = `<option value="a">A</option><option value="b" selected>B</option>`;
    await Promise.resolve();
    expect(sel.value).toBe("b");
    expect(trigger(sel).textContent).toContain("B");
    const other = mount("");
    other.innerHTML = opts(2);
    await Promise.resolve();
    expect(other.value).toBe("v0");
  });

  it("setting value moves the label and fires no change; an unknown value selects nothing", () => {
    const sel = mount(opts(3));
    const heard = vi.fn();
    sel.addEventListener("change", heard);
    sel.value = "v2";
    expect(trigger(sel).textContent).toContain("Row 2");
    sel.value = "nope";
    expect(sel.value).toBe("");
    expect(heard).not.toHaveBeenCalled();
  });

  it("a pick fires one bubbling change, and picking the shown row fires none", () => {
    const sel = mount(opts(3));
    const heard = vi.fn();
    document.addEventListener("change", heard);
    trigger(sel).click();
    rows()[2].click();
    expect(sel.value).toBe("v2");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0][0].target).toBe(sel);
    trigger(sel).click();
    rows()[2].click();
    expect(heard).toHaveBeenCalledTimes(1);
    document.removeEventListener("change", heard);
  });

  it("follows options added later and an aria-label, and a disabled one does not open", () => {
    const sel = mount("");
    expect(trigger(sel).textContent).toBe("");
    sel.insertAdjacentHTML("beforeend", `<option value="x">Late</option>`);
    return Promise.resolve().then(() => {
      sel.value = "x";
      expect(trigger(sel).textContent).toContain("Late");
      expect(trigger(sel).getAttribute("aria-label")).toBe("Pick one");
      sel.disabled = true;
      expect(trigger(sel).disabled).toBe(true);
      trigger(sel).click();
      expect(pop()).toBeNull();
    });
  });

  it("shows the picked row with a check, bold and aria-selected, and closes when the element leaves", () => {
    const sel = mount(opts(3), "");
    sel.value = "v1";
    trigger(sel).click();
    const picked = rows().find((r) => r.classList.contains("is-picked"));
    expect(picked.textContent).toBe("Row 1");
    expect(picked.getAttribute("aria-selected")).toBe("true");
    expect(picked.querySelector(".ccs-check")).not.toBeNull();
    expect(trigger(sel).getAttribute("aria-expanded")).toBe("true");
    sel.remove();
    expect(pop()).toBeNull();
  });
});

describe("keyboard", () => {
  it("ArrowDown on the closed trigger opens the list on the picked row", () => {
    const sel = mount(opts(4));
    sel.value = "v2";
    trigger(sel).focus();
    key(trigger(sel), "ArrowDown");
    expect(pop()).not.toBeNull();
    expect(activeLabel()).toBe("Row 2");
  });

  it("arrows move, wrap, skip a disabled option; Home and End jump; Enter picks", () => {
    const sel = mount(`<option value="a">Alpha</option><option value="b" disabled>Beta</option><option value="c">Gamma</option><option value="d">Delta</option>`);
    trigger(sel).click();
    expect(activeLabel()).toBe("Alpha");
    key(document.activeElement, "ArrowDown");
    expect(activeLabel()).toBe("Gamma");
    key(document.activeElement, "ArrowUp");
    key(document.activeElement, "ArrowUp");
    expect(activeLabel()).toBe("Delta");
    key(document.activeElement, "Home");
    expect(activeLabel()).toBe("Alpha");
    key(document.activeElement, "End");
    expect(activeLabel()).toBe("Delta");
    key(document.activeElement, "Enter");
    expect(sel.value).toBe("d");
    expect(pop()).toBeNull();
    expect(document.activeElement).toBe(trigger(sel));
  });

  it("a disabled option cannot be picked by a click", () => {
    const sel = mount(`<option value="a">Alpha</option><option value="b" disabled>Beta</option>`);
    trigger(sel).click();
    const beta = rows()[1];
    expect(beta.getAttribute("aria-disabled")).toBe("true");
    beta.click();
    expect(sel.value).toBe("a");
    expect(pop()).not.toBeNull();
  });

  it("on a list with no search box, typing jumps to the row that starts with it", () => {
    const sel = mount(`<option value="a">Apple</option><option value="b">Banana</option><option value="c">Cherry</option><option value="d">Cranberry</option>`);
    trigger(sel).click();
    key(document.activeElement, "c");
    expect(activeLabel()).toBe("Cherry");
    key(document.activeElement, "c");
    expect(activeLabel()).toBe("Cranberry");
    key(document.activeElement, "Enter");
    expect(sel.value).toBe("d");
  });
});

describe("Escape closes only the list", () => {
  it("is stopped before a bubbling document listener, and leaves the trigger focused", () => {
    const sel = mount(opts(3));
    const bubbled = vi.fn();
    document.addEventListener("keydown", bubbled);
    trigger(sel).click();
    const e = key(document.activeElement, "Escape");
    expect(pop()).toBeNull();
    expect(e.defaultPrevented).toBe(true);
    expect(bubbled).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger(sel));
    // With the list shut the next Escape is the page's own.
    key(trigger(sel), "Escape");
    expect(bubbled).toHaveBeenCalledTimes(1);
    document.removeEventListener("keydown", bubbled);
  });

  it("closes from the search box too", () => {
    const sel = mount(opts(SEARCH_OVER + 1));
    trigger(sel).click();
    key(document.querySelector(".ccs-search-input"), "Escape");
    expect(pop()).toBeNull();
  });
});

describe("search box", () => {
  it(`appears only above ${SEARCH_OVER} rows`, () => {
    const short = mount(opts(SEARCH_OVER));
    trigger(short).click();
    expect(document.querySelector(".ccs-search-input")).toBeNull();
    key(document.activeElement, "Escape");
    const long = mount(opts(SEARCH_OVER + 1));
    trigger(long).click();
    expect(document.querySelector(".ccs-search-input")).not.toBeNull();
    expect(document.activeElement).toBe(document.querySelector(".ccs-search-input"));
  });

  it("filters as you type, Enter picks the first match, and says when nothing matches", () => {
    const sel = mount(opts(14));
    trigger(sel).click();
    const input = document.querySelector(".ccs-search-input");
    input.value = "row 1";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows().map((r) => r.textContent)).toEqual(["Row 1", "Row 10", "Row 11", "Row 12", "Row 13"]);
    key(input, "ArrowDown");
    expect(activeLabel()).toBe("Row 10");
    input.value = "zzz";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(rows().length).toBe(0);
    expect(document.querySelector(".ccs-empty").textContent).toBe("No matches");
    input.value = "row 12";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    key(input, "Enter");
    expect(sel.value).toBe("v12");
  });

  it("Home and End move the caret while something is typed, and the list when nothing is", () => {
    const sel = mount(opts(12));
    trigger(sel).click();
    const input = document.querySelector(".ccs-search-input");
    expect(key(input, "End").defaultPrevented).toBe(true);
    expect(activeLabel()).toBe("Row 11");
    input.value = "r";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(key(input, "Home").defaultPrevented).toBe(false);
  });
});

describe("optgroups", () => {
  const grouped = `<optgroup label="Female"><option value="a">Ava</option><option value="b">Bea</option></optgroup><optgroup label="Male"><option value="c">Cal</option></optgroup>`;

  it("draws a header per group, and the options inside count as rows", () => {
    const sel = mount(grouped);
    expect(sel.value).toBe("a");
    trigger(sel).click();
    expect([...document.querySelectorAll(".ccs-pop .ccs-group")].map((g) => g.textContent)).toEqual(["Female", "Male"]);
    expect(rows().map((r) => r.textContent)).toEqual(["Ava", "Bea", "Cal"]);
    rows()[2].click();
    expect(sel.value).toBe("c");
  });

  it("drops a header whose options were all filtered out", () => {
    const sel = mount(grouped + opts(9));
    trigger(sel).click();
    const input = document.querySelector(".ccs-search-input");
    input.value = "cal";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect([...document.querySelectorAll(".ccs-pop .ccs-group")].map((g) => g.textContent)).toEqual(["Male"]);
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    // Every query matches: a phone-width screen that also asks for reduced motion, so the sheet settles at once.
    vi.stubGlobal("matchMedia", (q) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  });

  it("opens the bottom sheet with 48px rows instead of a popover, and a tap picks", () => {
    const sel = mount(opts(4));
    const heard = vi.fn();
    sel.addEventListener("change", heard);
    trigger(sel).click();
    expect(pop()).toBeNull();
    const sheet = document.querySelector(".msheet.ccs-sheet");
    expect(sheet).not.toBeNull();
    expect(sheet.querySelector(".msheet-panel").getAttribute("aria-label")).toBe("Pick one");
    expect(rows().every((r) => r.classList.contains("msheet-row"))).toBe(true);
    rows()[3].click();
    expect(sel.value).toBe("v3");
    expect(heard).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".msheet")).toBeNull();
  });

  it("Escape closes the sheet and nothing behind it, and a long list has its search box", () => {
    const sel = mount(opts(SEARCH_OVER + 2));
    const bubbled = vi.fn();
    document.addEventListener("keydown", bubbled);
    trigger(sel).click();
    // The keyboard is not raised by opening: the search box is there but not focused.
    expect(document.querySelector(".msheet .ccs-search-input")).not.toBeNull();
    expect(document.activeElement).not.toBe(document.querySelector(".ccs-search-input"));
    key(document.body, "Escape");
    expect(document.querySelector(".msheet")).toBeNull();
    expect(bubbled).not.toHaveBeenCalled();
    document.removeEventListener("keydown", bubbled);
  });
});
