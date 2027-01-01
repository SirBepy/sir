// @vitest-environment jsdom
// asserts: src/views/sessions/whats-new/whats-new.ts, src/views/sessions/whats-new/whats-new-state.ts, src/shared/update-toast.ts, src/changelog/entries.ts

// The empty screen's "What's new": the once-per-update flag, the panel markup,
// and the shape of the bundled changelog data.

import { describe, it, expect, vi, beforeEach } from "vitest";

const { getAppVersion } = vi.hoisted(() => ({ getAppVersion: vi.fn() }));
vi.mock("../src/shared/api.ts", () => ({
  api: { getAppVersion: (...a) => getAppVersion(...a), onUpdateStateChange: () => {}, openExternal: () => Promise.resolve() },
}));
vi.mock("../src/shared/transport.ts", () => ({ isRemote: () => false }));
const { openCard } = vi.hoisted(() => ({ openCard: vi.fn() }));
vi.mock("../src/views/sessions/whats-new/whats-new-lightbox.ts", () => ({ openWhatsNewCard: (...a) => openCard(...a) }));

const state = await import("../src/views/sessions/whats-new/whats-new-state.ts");
const view = await import("../src/views/sessions/whats-new/whats-new.ts");
const { setupUpdateToast } = await import("../src/shared/update-toast.ts");
const { ENTRIES } = await import("../src/changelog/entries.ts");

const ENTRY = (version, titles) => ({
  version,
  date: "2026-11-16",
  items: titles.map((t) => ({ icon: "ph-sparkle", title: t, caption: `${t} caption`, image: `/img/${t}.png`, alt: `${t} alt` })),
});
const FIXTURE = [ENTRY("2.0.0", ["Big picture", "Second"]), ENTRY("1.0.0", ["Old one"])];

/** What a person does with the picker: open the list and click a row, which fires the cc-select's change. */
const pickVersion = (pane, version) => {
  pane.querySelector(".wn-pick .ccs-trigger").click();
  document.querySelector(`.ccs-pop:not(.is-leaving) .ccs-row[data-i="${ENTRIES.findIndex((e) => e.version === version)}"]`).click();
};
/** The picker's control: the one that holds focus and shows the version. */
const trigger = (pane) => pane.querySelector(".wn-pick .ccs-trigger");
/** A change's sentence: a plain row is its whole text, an opening row's sentence is its head. */
const rowText = (li) => (li.querySelector(".wn-d-head span") ?? li).textContent;
const sentenceOf = (d) => (typeof d === "string" ? d : d.text);

beforeEach(() => {
  localStorage.clear();
  view.resetWhatsNewForTests();
  document.body.innerHTML = "";
});

describe("auto-open flag", () => {
  it("is off with nothing pending", () => {
    expect(state.autoOpenWanted(FIXTURE)).toBe(false);
  });

  it("is on only when the pending version is the newest entry's", () => {
    state.markUpdatedTo("2.0.0");
    expect(state.autoOpenWanted(FIXTURE)).toBe(true);
  });

  it("stays off for an update to a version with no entry", () => {
    state.markUpdatedTo("3.1.4");
    expect(state.autoOpenWanted(FIXTURE)).toBe(false);
  });

  it("announces a detected update so an already-drawn empty screen can open", () => {
    const heard = vi.fn();
    window.addEventListener(state.PENDING_EVENT, heard);
    state.markUpdatedTo("2.0.0");
    window.removeEventListener(state.PENDING_EVENT, heard);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe("update detection records a pending version only for a real update", () => {
  const run = async () => { setupUpdateToast(); await new Promise((r) => setTimeout(r, 0)); };

  it("an update (stored version differs) marks the running version pending", async () => {
    localStorage.setItem("lastSeenAppVersion", "0.2.153");
    getAppVersion.mockResolvedValue("0.2.154");
    await run();
    expect(state.pendingVersion()).toBe("0.2.154");
  });

  it("a fresh install (nothing stored) marks nothing", async () => {
    getAppVersion.mockResolvedValue("0.2.154");
    await run();
    expect(state.pendingVersion()).toBeNull();
    expect(localStorage.getItem("lastSeenAppVersion")).toBe("0.2.154");
  });

  it("the same version again marks nothing", async () => {
    localStorage.setItem("lastSeenAppVersion", "0.2.154");
    getAppVersion.mockResolvedValue("0.2.154");
    await run();
    expect(state.pendingVersion()).toBeNull();
  });
});

describe("panel markup", () => {
  it("renders nothing without entries", () => {
    expect(view.whatsNewHtml([])).toBe("");
  });

  it("is a button, not the panel, when nothing is pending", () => {
    const html = view.whatsNewHtml(FIXTURE);
    expect(html).toContain('class="wn-host"');
    expect(html).toContain("wn-btn");
    expect(html).toContain("v2.0.0");
    expect(html).not.toContain("<section");
  });

  it("opens by itself on a pending update and keeps the panel across re-renders", () => {
    state.markUpdatedTo("2.0.0");
    const html = view.whatsNewHtml(FIXTURE);
    expect(html).toContain("wn-panel");
    expect(html).toContain("<h2>What's new</h2>");
    // Two releases: the version is a select, the day sits in each option.
    expect(html).toContain('<cc-select quiet data-wn="pick"');
    expect((html.match(/class="wn-card[ "]/g) ?? []).length).toBe(2);
    // The empty state is redrawn on daemon changes: the panel must survive.
    expect(view.whatsNewHtml(FIXTURE)).toContain("wn-panel");
  });

  it("spends the flag only once the panel has stayed on screen, not on a draw that was replaced", () => {
    vi.useFakeTimers();
    try {
      state.markUpdatedTo("2.0.0");
      // Drawn, then replaced before it was ever attached (the restore of the last chat).
      view.whatsNewHtml(FIXTURE);
      vi.advanceTimersByTime(view.SEEN_AFTER_MS + 50);
      expect(state.pendingVersion()).toBe("2.0.0");

      // Drawn and still there: seen.
      document.body.innerHTML = view.whatsNewHtml(FIXTURE);
      vi.advanceTimersByTime(view.SEEN_AFTER_MS + 50);
      expect(state.pendingVersion()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a later draw restarts the wait, so a replaced draw cannot make its successor count as seen early", () => {
    vi.useFakeTimers();
    try {
      state.markUpdatedTo("2.0.0");
      view.whatsNewHtml(FIXTURE); // draw A, replaced at once
      vi.advanceTimersByTime(view.SEEN_AFTER_MS - 100);
      document.body.innerHTML = view.whatsNewHtml(FIXTURE); // draw B stays
      vi.advanceTimersByTime(150); // A's original deadline passes
      expect(state.pendingVersion()).toBe("2.0.0");
      vi.advanceTimersByTime(view.SEEN_AFTER_MS);
      expect(state.pendingVersion()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a panel drawn while the window is hidden is spent once the window shows", () => {
    vi.useFakeTimers();
    const vis = vi.spyOn(document, "visibilityState", "get");
    try {
      // The visibility listener reads the bundled entries, so this one uses them.
      const newest = ENTRIES[0].version;
      state.markUpdatedTo(newest);
      vis.mockReturnValue("hidden");
      document.body.innerHTML = view.whatsNewHtml();
      vi.advanceTimersByTime(view.SEEN_AFTER_MS + 50);
      expect(state.pendingVersion()).toBe(newest);

      vis.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(view.SEEN_AFTER_MS + 50);
      expect(state.pendingVersion()).toBeNull();
    } finally {
      vis.mockRestore();
      vi.useRealTimers();
    }
  });

  it("escapes entry text", () => {
    state.markUpdatedTo("2.0.0");
    const open = view.whatsNewHtml([ENTRY("2.0.0", ['<img src=x onerror="boom()">'])]);
    expect(open).toContain("wn-card-title");
    expect(open).not.toContain("<img src=x");
    expect(open).toContain("&lt;img src=x");
  });
});

describe("clicks (the document-level listener)", () => {
  const mount = () => {
    document.body.innerHTML = `<div id="pane">${view.whatsNewHtml()}</div>`;
    return document.getElementById("pane");
  };

  const escape = (from) => from.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

  it("the button opens the newest entry, the picker switches entry, Escape puts it away", () => {
    const pane = mount();
    pane.querySelector("[data-wn='open']").click();
    expect(pane.querySelector("h2").textContent).toBe("What's new");
    expect(pane.querySelector(".wn-pick cc-select").value).toBe(ENTRIES[0].version);
    expect(pane.querySelectorAll("[data-wn='card']").length).toBe(ENTRIES[0].items.length);

    const older = ENTRIES[1];
    pickVersion(pane, older.version);
    expect(pane.querySelector(".wn-pick cc-select").value).toBe(older.version);
    expect(pane.querySelectorAll("[data-wn='card']").length).toBe(older.items.length);

    escape(trigger(pane));
    expect(pane.querySelector(".wn-panel")).toBeNull();
    expect(pane.querySelector(".wn-btn")).not.toBeNull();
    // The button names the newest entry, not the release that was last looked at.
    expect(pane.querySelector(".wn-btn-ver").textContent).toBe(`v${ENTRIES[0].version}`);
  });

  it("the panel has no close button, no chips and no list of versions beside the cards", () => {
    const pane = mount();
    pane.querySelector("[data-wn='open']").click();
    expect(pane.querySelector("[data-wn='close']")).toBeNull();
    expect(pane.querySelector(".wn-close")).toBeNull();
    expect(pane.querySelector(".wn-tabs")).toBeNull();
    expect(pane.querySelector("[role='tab']")).toBeNull();
    expect(pane.querySelector(".wn-versions")).toBeNull();
  });

  it("the version picker lists every release newest first, each with the day it came out", () => {
    const pane = mount();
    pane.querySelector("[data-wn='open']").click();
    const opts = [...pane.querySelectorAll(".wn-pick cc-select option")];
    expect(opts.map((o) => o.value)).toEqual(ENTRIES.map((e) => e.version));
    expect(pane.querySelector(".wn-pick cc-select").value).toBe(opts[0].value);
    // The newest entry's year is left out; the day is month and day ("Dec 14").
    expect(opts[0].textContent).toMatch(new RegExp(`^v${ENTRIES[0].version.replace(/\./g, "\\.")} \u00b7 [A-Z][a-z]{2} \\d{1,2}$`));
    for (const o of opts) expect(o.textContent).toMatch(/\u00b7 [A-Z][a-z]{2} \d{1,2}/);
  });

  it("Escape stays closed even while an update is still pending", () => {
    const pane = mount();
    state.markUpdatedTo(ENTRIES[0].version);
    expect(pane.querySelector(".wn-panel")).not.toBeNull();
    escape(trigger(pane));
    expect(pane.querySelector(".wn-panel")).toBeNull();
    expect(state.pendingVersion()).toBeNull();
  });

  it("an Escape aimed outside the panel leaves it open", () => {
    const pane = mount();
    pane.querySelector("[data-wn='open']").click();
    const outside = document.createElement("textarea");
    document.body.append(outside);
    escape(outside);
    expect(pane.querySelector(".wn-panel")).not.toBeNull();
  });

  it("an update detected after the empty screen drew opens the panel", () => {
    const pane = mount();
    expect(pane.querySelector(".wn-panel")).toBeNull();
    state.markUpdatedTo(ENTRIES[0].version);
    expect(pane.querySelector(".wn-panel")).not.toBeNull();
  });
});

describe("keyboard and screen reader wiring", () => {
  const mount = () => {
    document.body.innerHTML = `<div id="pane">${view.whatsNewHtml()}</div>`;
    return document.getElementById("pane");
  };
  const paint = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0))));

  it("the opener says it is collapsed and names the panel it controls", () => {
    const pane = mount();
    const btn = pane.querySelector("[data-wn='open']");
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    btn.click();
    const panel = pane.querySelector(".wn-panel");
    expect(btn.getAttribute("aria-controls")).toBe(panel.id);
    // The panel's own controls say nothing about the opener (the cards inside it are their own disclosures).
    expect(panel.querySelector(`[aria-controls="${panel.id}"]`)).toBeNull();
  });

  it("the picker is a labelled list button that names the shown version", () => {
    const pane = mount();
    pane.querySelector("[data-wn='open']").click();
    const sel = trigger(pane);
    expect(sel.getAttribute("aria-label")).toBe("Change version");
    expect(sel.getAttribute("aria-haspopup")).toBe("listbox");
    expect(sel.textContent).toContain(`v${ENTRIES[0].version}`);
    expect(pane.querySelector("[role='tablist']")).toBeNull();
  });

  it("a redraw nobody asked focus for keeps focus on the same control", () => {
    const pane = mount();
    pane.querySelector("[data-wn='open']").click();
    trigger(pane).focus();
    window.dispatchEvent(new CustomEvent(state.PENDING_EVENT));
    expect(document.activeElement).toBe(trigger(pane));
    const card = pane.querySelector("[data-wn='card'][data-wn-idx='0']");
    card.focus();
    window.dispatchEvent(new CustomEvent(state.PENDING_EVENT));
    expect(document.activeElement).toBe(pane.querySelector("[data-wn='card'][data-wn-idx='0']"));
  });

  it("a key event dispatched on the document itself is ignored, not an error", () => {
    mount();
    const errors = [];
    const onError = (e) => { errors.push(e.message); e.preventDefault(); };
    window.addEventListener("error", onError);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    window.removeEventListener("error", onError);
    expect(errors).toEqual([]);
  });

  it("focus lands on the picker when the panel opens, and on the opener when Escape folds it", () => {
    const pane = mount();
    pane.querySelector("[data-wn='open']").click();
    expect(document.activeElement).toBe(trigger(pane));
    pickVersion(pane, ENTRIES[1].version);
    expect(document.activeElement).toBe(trigger(pane));
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(pane.querySelector("[data-wn='open']"));
  });

  it("only the draw that opened the panel carries the grow-in class", async () => {
    const pane = mount();
    pane.querySelector("[data-wn='open']").click();
    expect(pane.querySelector(".wn-panel").classList.contains("is-opening")).toBe(true);
    await paint();
    // A redraw of the open panel (daemon change, version pick) must not replay it.
    pickVersion(pane, ENTRIES[1].version);
    expect(pane.querySelector(".wn-panel").classList.contains("is-opening")).toBe(false);
    pane.innerHTML = view.whatsNewHtml();
    expect(pane.querySelector(".wn-panel").classList.contains("is-opening")).toBe(false);
  });

  it("an auto-opened panel grows in once too", async () => {
    state.markUpdatedTo(ENTRIES[0].version);
    expect(view.whatsNewHtml()).toContain("is-opening");
    await paint();
    expect(view.whatsNewHtml()).not.toContain("is-opening");
  });
});

// The newest release's cards carry detail lists; an older release's are picture-only, which
// is the lightbox path. Both are read from the bundled data so a new release needs no edit here.
const pictureOnly = ENTRIES.find((e) => e.items.length > 1 && e.items.every((it) => it.image && !it.details?.length));
// The side-pane tests swap between two detailed cards and open a plain one, so the entry they use needs both.
const detailed = ENTRIES.find((e) => e.items.filter((it) => it.details?.length).length > 1 && e.items.some((it) => it.details?.length && !it.image));

describe("a picture-only card opens its picture in the lightbox", () => {
  const mount = () => {
    document.body.innerHTML = `<div id="pane">${view.whatsNewHtml()}</div>`;
    const pane = document.getElementById("pane");
    pane.querySelector("[data-wn='open']").click();
    pickVersion(pane, pictureOnly.version);
    openCard.mockClear();
    return pane;
  };
  const shown = (item) => [{ image: item.image, alt: item.alt, title: item.title, caption: item.caption }];

  it("a card is a focusable button with a pointer-style hook", () => {
    const card = mount().querySelector(".wn-card");
    expect(card.getAttribute("role")).toBe("button");
    expect(card.tabIndex).toBe(0);
    expect(card.classList.contains("is-openable")).toBe(true);
    expect(card.getAttribute("aria-label")).toContain(pictureOnly.items[0].title);
  });

  it("a click on the text or the picture opens that card's picture", () => {
    const pane = mount();
    pane.querySelectorAll(".wn-card")[1].querySelector(".wn-card-caption").click();
    expect(openCard).toHaveBeenCalledTimes(1);
    expect(openCard).toHaveBeenCalledWith(shown(pictureOnly.items[1]), 0);
    pane.querySelectorAll(".wn-card")[0].querySelector(".wn-shot").click();
    expect(openCard).toHaveBeenLastCalledWith(shown(pictureOnly.items[0]), 0);
    // The panel is not redrawn behind the lightbox.
    expect(pane.querySelectorAll(".wn-card").length).toBe(pictureOnly.items.length);
  });

  it("Enter and Space open the focused card without scrolling the page", () => {
    const pane = mount();
    const last = pictureOnly.items.length - 1;
    const card = pane.querySelectorAll(".wn-card")[last];
    card.focus();
    for (const key of ["Enter", " "]) {
      const ev = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      card.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(openCard).toHaveBeenCalledTimes(2);
    expect(openCard).toHaveBeenLastCalledWith(shown(pictureOnly.items[last]), 0);
  });
});

describe("a card with a detail list opens it in a side pane", () => {
  // Cards and rows are drawn in two sections, so a card is found by its item position, not its place in the grid.
  const cardAt = (pane, i) => pane.querySelector(`[data-wn="card"][data-wn-idx="${i}"]`);
  // A release whose changes carry pictures of their own, which the newest one may not.
  const picturedEntry = ENTRIES.find((e) => e.items.some((it) => (it.details ?? []).some((d) => typeof d !== "string" && d.image))) ?? detailed;
  const mount = (entry = detailed) => {
    document.body.innerHTML = `<div id="pane">${view.whatsNewHtml()}</div>`;
    const pane = document.getElementById("pane");
    pane.querySelector("[data-wn='open']").click();
    pickVersion(pane, entry.version);
    openCard.mockClear();
    return pane;
  };
  const idx = detailed.items.findIndex((it) => it.details?.length);
  const item = detailed.items[idx];
  // The newest release may list plain sentences only, so the opening-row cases read the newest release that has one.
  const moreEntry = ENTRIES.find((e) => e.items.some((it) => (it.details ?? []).some((d) => typeof d !== "string" && d.more))) ?? detailed;
  const withMore = moreEntry.items.findIndex((it) => (it.details ?? []).some((d) => typeof d !== "string" && d.more));
  const withPics = picturedEntry.items.findIndex((it) => (it.details ?? []).some((d) => typeof d !== "string" && d.image));

  it("the card says how many changes it holds, and a click lists every one of them beside the cards", () => {
    const pane = mount();
    const card = cardAt(pane, idx);
    expect(card.querySelector(".wn-card-more").textContent).toContain(String(item.details.length));
    expect(card.getAttribute("aria-label")).toBe(`Open ${item.title}`);
    expect(card.getAttribute("aria-expanded")).toBe("false");
    expect(pane.querySelector(".wn-pane")).toBeNull();
    card.click();
    // The cards stay: the changes open in a pane beside them.
    expect(pane.querySelectorAll("[data-wn='card']").length).toBe(detailed.items.length);
    expect(pane.querySelector(".wn-split").classList.contains("has-pane")).toBe(true);
    expect([...pane.querySelectorAll(".wn-pane .wn-detail-list > li")].map(rowText)).toEqual(item.details.map(sentenceOf));
    expect(pane.querySelector(".wn-detail-title").textContent).toBe(item.title);
    const opened = cardAt(pane, idx);
    expect(opened.getAttribute("aria-expanded")).toBe("true");
    expect(opened.getAttribute("aria-controls")).toBe(pane.querySelector(".wn-pane").id);
    expect(opened.classList.contains("is-selected")).toBe(true);
    // Opening the list is not a fullscreen picture.
    expect(openCard).not.toHaveBeenCalled();
  });

  it("another card swaps the pane, the opened card again puts it away, and focus goes with it", () => {
    const pane = mount();
    const other = detailed.items.findIndex((it, i) => i !== idx && it.details?.length);
    cardAt(pane, idx).click();
    expect(document.activeElement).toBe(pane.querySelector(".wn-pane-close"));
    cardAt(pane, other).click();
    expect(pane.querySelector(".wn-detail-title").textContent).toBe(detailed.items[other].title);
    expect(pane.querySelectorAll("[data-wn='card'].is-selected").length).toBe(1);
    cardAt(pane, other).click();
    expect(pane.querySelector(".wn-pane")).toBeNull();
    expect(document.activeElement).toBe(cardAt(pane, other));
  });

  it("the pane's close button and Escape put it away with focus back on the card, and a second Escape closes the panel", () => {
    const pane = mount();
    cardAt(pane, idx).click();
    pane.querySelector(".wn-pane-close").click();
    expect(pane.querySelector(".wn-pane")).toBeNull();
    expect(pane.querySelectorAll("[data-wn='card']").length).toBe(detailed.items.length);
    expect(document.activeElement).toBe(cardAt(pane, idx));

    cardAt(pane, idx).click();
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(pane.querySelector(".wn-pane")).toBeNull();
    expect(pane.querySelector(".wn-panel")).not.toBeNull();
    expect(document.activeElement).toBe(cardAt(pane, idx));
    document.activeElement.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(pane.querySelector(".wn-panel")).toBeNull();
  });

  it("picking another version closes the pane and shows that version's cards", () => {
    const pane = mount();
    cardAt(pane, idx).click();
    const other = ENTRIES.find((e) => e.version !== detailed.version);
    pickVersion(pane, other.version);
    expect(pane.querySelector(".wn-detail")).toBeNull();
    expect(pane.querySelectorAll("[data-wn='card']").length).toBe(other.items.length);
  });

  it("a picture inside a change is drawn without lazy loading, so a shut row is ready when it opens", () => {
    const pane = mount(picturedEntry);
    cardAt(pane, withPics).click();
    const imgs = [...pane.querySelectorAll(".wn-d-shot img")];
    expect(imgs.length).toBeGreaterThan(0);
    for (const img of imgs) expect(img.getAttribute("loading")).toBeNull();
  });

  it("a change with more to say is a button that opens in place, and stays open across a redraw", () => {
    const at = withMore;
    expect(at).toBeGreaterThanOrEqual(0);
    const pane = mount(moreEntry);
    cardAt(pane, at).click();
    const rows = [...pane.querySelectorAll(".wn-detail-list > li")];
    const i = moreEntry.items[at].details.findIndex((d) => typeof d !== "string" && d.more);
    const li = rows[i];
    const head = li.querySelector(".wn-d-head");
    const body = li.querySelector(".wn-d-more");
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(body.hasAttribute("inert")).toBe(true);
    head.click();
    // Toggled on the same node, so its transition runs: the list is not redrawn.
    expect(pane.querySelectorAll(".wn-detail-list > li")[i]).toBe(li);
    expect(li.classList.contains("is-open")).toBe(true);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(body.hasAttribute("inert")).toBe(false);
    expect(body.textContent).toContain(moreEntry.items[at].details[i].more);
    window.dispatchEvent(new CustomEvent(state.PENDING_EVENT));
    expect(pane.querySelectorAll(".wn-detail-list > li")[i].classList.contains("is-open")).toBe(true);
    pane.querySelectorAll(".wn-detail-list > li")[i].querySelector(".wn-d-head").click();
    expect(pane.querySelectorAll(".wn-detail-list > li")[i].classList.contains("is-open")).toBe(false);
  });

  it("leaving a card's changes and coming back finds every row shut", () => {
    const pane = mount(moreEntry);
    cardAt(pane, withMore).click();
    pane.querySelector(".wn-d.is-expandable .wn-d-head").click();
    pane.querySelector(".wn-pane-close").click();
    cardAt(pane, withMore).click();
    expect(pane.querySelectorAll(".wn-d.is-open").length).toBe(0);
  });

  it("a change's picture opens in the lightbox as one gallery with the card's own picture", () => {
    const at = withPics;
    expect(at).toBeGreaterThanOrEqual(0);
    const pane = mount(picturedEntry);
    const src = picturedEntry.items[at];
    cardAt(pane, at).click();
    const pics = src.details.filter((d) => typeof d !== "string" && d.image);
    const buttons = pane.querySelectorAll(".wn-d-shot");
    expect(buttons.length).toBe(pics.length);
    buttons[buttons.length - 1].click();
    expect(openCard).toHaveBeenCalledTimes(1);
    const [list, from] = openCard.mock.calls[0];
    expect(list.map((p) => p.image)).toEqual([...(src.image ? [src.image] : []), ...pics.map((p) => p.image)]);
    expect(from).toBe(list.length - 1);
    expect(list.every((p) => p.title === src.title)).toBe(true);
  });

  it("a change with no picture is a compact row that opens its changes like a card does", () => {
    const plain = detailed.items.findIndex((it) => it.details?.length && !it.image);
    expect(plain, "the newest detailed release needs a plain change").toBeGreaterThanOrEqual(0);
    const pane = mount();
    const row = cardAt(pane, plain);
    expect(row.classList.contains("wn-item")).toBe(true);
    expect(row.querySelector(".wn-shot")).toBeNull();
    expect(row.querySelector(".wn-tile")).toBeNull();
    row.click();
    expect(pane.querySelector(".wn-detail-title").textContent).toBe(detailed.items[plain].title);
    expect(cardAt(pane, plain).classList.contains("is-selected")).toBe(true);
    expect(cardAt(pane, plain).getAttribute("aria-expanded")).toBe("true");
  });

  it("a pane redrawn by the daemon does not slide in again", async () => {
    const pane = mount();
    cardAt(pane, idx).click();
    expect(pane.querySelector(".wn-pane").classList.contains("is-entering")).toBe(true);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 0))));
    window.dispatchEvent(new CustomEvent(state.PENDING_EVENT));
    expect(pane.querySelector(".wn-detail")).not.toBeNull();
    expect(pane.querySelector(".wn-pane").classList.contains("is-entering")).toBe(false);
  });
});

describe("visual changes on top, plain changes below", () => {
  const item = (title, image) => ({ icon: "ph-sparkle", title, caption: `${title} caption`, details: ["one"], ...(image ? { image: `/img/${title}.png`, alt: `${title} alt` } : {}) });
  const draw = (items) => {
    view.resetWhatsNewForTests();
    state.markUpdatedTo("9.0.0");
    document.body.innerHTML = view.whatsNewHtml([{ version: "9.0.0", date: "2026-11-16", items }]);
    return document.body;
  };
  const titles = (root, sel) => [...root.querySelectorAll(sel)].map((e) => e.textContent);

  it("a mixed list puts the pictured cards in a top grid and the rest in a list under it, each in the entry's own order", () => {
    const root = draw([item("a"), item("b", true), item("c"), item("d", true), item("e", true)]);
    expect(titles(root, ".wn-grid .wn-card-title")).toEqual(["b", "d", "e"]);
    expect(titles(root, ".wn-list .wn-item-title")).toEqual(["a", "c"]);
    // The grid section comes first in the document.
    const grid = root.querySelector(".wn-grid"), list = root.querySelector(".wn-list");
    expect(grid.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("a plain change has no preview tile and no empty placeholder, only a row of icon, title, one line and its count", () => {
    const root = draw([item("a"), item("b", true)]);
    const row = root.querySelector(".wn-item");
    expect(row.querySelector("img, .wn-shot, .wn-tile")).toBeNull();
    expect(root.querySelector(".wn-tile")).toBeNull();
    expect(row.querySelector(".wn-item-icon").classList.contains("ph-sparkle")).toBe(true);
    expect(row.querySelector(".wn-item-caption").textContent).toBe("a caption");
    expect(row.querySelector(".wn-card-more").textContent).toContain("1 change");
    // The picture card still carries its picture.
    expect(root.querySelectorAll(".wn-grid .wn-shot").length).toBe(1);
  });

  it("the split follows the entry's picture, not the title", () => {
    const root = draw([item("Previews now show on the Mac"), item("Smaller fixes", true)]);
    expect(titles(root, ".wn-grid .wn-card-title")).toEqual(["Smaller fixes"]);
    expect(titles(root, ".wn-list .wn-item-title")).toEqual(["Previews now show on the Mac"]);
  });

  it("both sections are labelled in plain words, a lone section has no label", () => {
    const both = draw([item("a"), item("b", true)]);
    expect(titles(both, ".wn-sec-label")).toEqual(["You can see these", "Also in this version"]);
    const onlyPlain = draw([item("a"), item("c")]);
    expect(onlyPlain.querySelector(".wn-sec-label")).toBeNull();
    const onlyVisual = draw([item("a", true), item("c", true)]);
    expect(onlyVisual.querySelector(".wn-sec-label")).toBeNull();
  });

  it("a section with nothing in it is not drawn", () => {
    const onlyPlain = draw([item("a"), item("c")]);
    expect(onlyPlain.querySelector(".wn-grid")).toBeNull();
    expect(onlyPlain.querySelectorAll(".wn-sec").length).toBe(1);
    const onlyVisual = draw([item("a", true)]);
    expect(onlyVisual.querySelector(".wn-list")).toBeNull();
    expect(onlyVisual.querySelectorAll(".wn-sec").length).toBe(1);
  });

  it("a card and a row keep the item's own position in data-wn-idx, so clicks still find it", () => {
    const root = draw([item("a"), item("b", true)]);
    expect([...root.querySelectorAll("[data-wn='card']")].map((e) => e.dataset.wnIdx)).toEqual(["1", "0"]);
  });

  it("splitByPicture reads only the picture", () => {
    expect(view.splitByPicture([item("a"), item("b", true), item("c")])).toEqual({ visual: [1], plain: [0, 2] });
    expect(view.splitByPicture([])).toEqual({ visual: [], plain: [] });
  });

  it("the shipped 0.2.175 and 0.2.176 entries split as their data says", () => {
    for (const version of ["0.2.175", "0.2.176"]) {
      const entry = ENTRIES.find((e) => e.version === version);
      view.resetWhatsNewForTests();
      state.markUpdatedTo(version);
      const root = document.body;
      root.innerHTML = view.whatsNewHtml([entry]);
      expect(root.querySelectorAll(".wn-grid .wn-card").length, version).toBe(entry.items.filter((i) => i.image).length);
      expect(root.querySelectorAll(".wn-list .wn-item").length, version).toBe(entry.items.filter((i) => !i.image).length);
      expect(root.querySelector(".wn-tile"), version).toBeNull();
    }
  });

  it("Enter on a plain row opens its changes without scrolling, and focus moves to the pane's close", () => {
    document.body.innerHTML = `<div id="pane">${view.whatsNewHtml()}</div>`;
    const pane = document.getElementById("pane");
    pane.querySelector("[data-wn='open']").click();
    const entry = ENTRIES.find((e) => e.items.some((it) => !it.image && it.details?.length));
    pickVersion(pane, entry.version);
    const at = entry.items.findIndex((it) => !it.image && it.details?.length);
    const row = pane.querySelector(`.wn-item[data-wn-idx="${at}"]`);
    row.focus();
    const ev = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    row.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(pane.querySelector(".wn-detail-title").textContent).toBe(entry.items[at].title);
    expect(document.activeElement).toBe(pane.querySelector(".wn-pane-close"));
  });
});

describe("bundled changelog data", () => {
  it("is newest first with unique versions and ISO dates", () => {
    const versions = ENTRIES.map((e) => e.version);
    expect(new Set(versions).size).toBe(versions.length);
    const key = (v) => v.split(".").map(Number);
    for (let i = 1; i < versions.length; i++) {
      const [a, b] = [key(versions[i - 1]), key(versions[i])];
      const newer = a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
      expect(newer).toBeGreaterThan(0);
    }
    for (const e of ENTRIES) expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("keeps every item short: a Phosphor icon, a title and one line, with a picture or a detail list to open", () => {
    for (const e of ENTRIES) {
      expect(e.items.length).toBeGreaterThan(0);
      for (const it of e.items) {
        // A picture needs its alt text; a card with no picture needs something to open.
        if (it.image) expect(it.alt?.length ?? 0).toBeGreaterThan(0);
        else expect(it.details?.length ?? 0, `${e.version} "${it.title}" has no picture and no details`).toBeGreaterThan(0);
        for (const d of it.details ?? []) {
          if (typeof d === "string") continue;
          expect(d.text.length).toBeGreaterThan(0);
          // A change that opens needs something to open to, and a picture needs its alt text.
          expect((d.more?.length ?? 0) + (d.image ? 1 : 0), `${e.version} "${it.title}": "${d.text}" opens to nothing`).toBeGreaterThan(0);
          if (d.image) expect(d.alt?.length ?? 0).toBeGreaterThan(0);
          expect(d.more?.length ?? 0).toBeLessThanOrEqual(300);
        }
        expect(it.icon).toMatch(/^ph-[a-z0-9-]+$/);
        expect(it.title.length).toBeLessThanOrEqual(40);
        expect(it.caption.length).toBeLessThanOrEqual(120);
        const dash = String.fromCharCode(8212);
        const words = (it.details ?? []).map((d) => (typeof d === "string" ? d : `${d.text}${d.more ?? ""}${d.alt ?? ""}`)).join("");
        expect(`${it.title}${it.caption}${it.alt ?? ""}${words}`).not.toContain(dash);
        for (const d of it.details ?? []) {
          const text = sentenceOf(d);
          expect(text.length, `${e.version} "${it.title}": "${text}"`).toBeLessThanOrEqual(160);
        }
      }
    }
  });
});
