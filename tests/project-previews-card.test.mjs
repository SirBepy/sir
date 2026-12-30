// @vitest-environment jsdom
// asserts: src/shared/chat/dashboard/dashboard-model.ts
// asserts: src/views/sessions/chat-dashboard/dashboard-zones.ts
// asserts: src/views/sessions/chat-dashboard/preview-tiles.ts
// asserts: src/views/settings/subviews/chat-defaults/chat-defaults.ts

// Joe, 2026-12-30 ("little previews for what kind of previews we have"): the merged project page draws a Previews card in its right
// column from the Jarvis chat's unscoped preview list, keeping only the pages a chat homed in the project pushed.

import { describe, it, expect } from "vitest";

const { deriveDashboard, SECTION_DEFAULTS } = await import("../src/shared/chat/dashboard/dashboard-model.ts");
const { renderZone } = await import("../src/views/sessions/chat-dashboard/dashboard-zones.ts");

const NO_LISTS = { servers: [], plan: [], scheduled: [], due: null };
const NOW = new Date(2026, 11, 30, 15, 0, 0).getTime();
const scope = { key: "project:x", cwd: "C:/work/a", projectId: "p-a", machineId: null, name: "a", chatIds: new Set(["sub-a", "main-a"]) };
const pv = (id, sid, over = {}) => ({
  id, slug: `slug-${id}`, title: `Page ${id}`, source: "chat", session_id: sid, version: 2, created_at: "2026-12-30T10:00:00Z",
  published: null, versions: [], shared: false, ...over,
});
const input = (over = {}) => ({
  messages: [], plans: [], now: NOW, sessionId: "jarvis-1", mainChat: true,
  jarvis: { asks: [], projects: [], faces: {}, look: "p1" }, projectScope: scope, ...over,
});
const rightIds = (d) => d.right.map((z) => z.id);

describe("the project Previews zone", () => {
  it("keeps only the pages the project's chats pushed, newest first as the list gives them, under the Todos card", () => {
    const d = deriveDashboard(input({ projectStats: { ...NO_LISTS, ship: [], todoStats: { days: [{ date: "2026-12-01", created: 1, done: 0, open: 1 }], open_now: 1, claimed_now: 0 } },
      previews: [pv("a", "sub-a"), pv("x", "other-project-chat"), pv("b", "main-a"), pv("n", null)] }));
    const z = d.right.find((r) => r.id === "previews");
    expect(z.state.items.map((m) => m.id)).toEqual(["a", "b"]);
    const ids = rightIds(d);
    expect(ids.indexOf("previews")).toBeGreaterThan(ids.indexOf("plan"));
    expect(ids.indexOf("previews")).toBeGreaterThan(ids.indexOf("todos"));
  });

  it("is not drawn off a project's page, for a project that pushed none, or when Joe switched it off", () => {
    const previews = [pv("a", "sub-a")];
    expect(rightIds(deriveDashboard(input({ projectScope: undefined, previews })))).not.toContain("previews");
    expect(rightIds(deriveDashboard(input({ previews: [pv("x", "elsewhere")] })))).not.toContain("previews");
    expect(rightIds(deriveDashboard(input()))).not.toContain("previews");
    expect(rightIds(deriveDashboard(input({ previews, sections: { previews: false } })))).not.toContain("previews");
    // The Attachments card's own Previews tab switch is a different one.
    expect(rightIds(deriveDashboard(input({ previews, sections: { preview: false } })))).toContain("previews");
  });

  it("is on by default in Settings' section switches", () => {
    expect(SECTION_DEFAULTS.previews).toBe(true);
  });
});

describe("the project Previews card", () => {
  const ctx = { ui: {}, busy: false, previewChat: (sid) => (sid === "sub-a" ? "Plan card sub" : "Main chat") };
  const draw = (items) => {
    const el = document.createElement("div");
    el.innerHTML = renderZone("previews", { items }, ctx);
    return el;
  };

  it("draws a staged-page tile per preview with its title and the chat that pushed it, opening the panel on click", () => {
    const el = draw([pv("a", "sub-a"), pv("b", "main-a")]);
    expect(el.querySelector(".cdash-h-t").textContent).toBe("Previews");
    const tiles = [...el.querySelectorAll(".pvc-tile")];
    expect(tiles.map((t) => t.querySelector(".pvc-t").textContent)).toEqual(["Page a", "Page b"]);
    expect(tiles.map((t) => t.querySelector(".pvc-by").textContent)).toEqual(["Plan card sub", "Main chat"]);
    expect(tiles[0].dataset.act).toBe("open-preview");
    expect(tiles[0].dataset.slug).toBe("slug-a");
    expect(tiles[0].dataset.id).toBe("a");
    const miniature = tiles[0].querySelector(".cdash-pv-tile");
    expect(miniature.dataset.pvId).toBe("a");
    expect(miniature.dataset.pvVersion).toBe("2");
    expect(miniature.querySelector("iframe.cdash-pv-frame").getAttribute("sandbox")).toBe("allow-scripts");
  });

  it("draws four tiles at most and folds the rest into one row that opens the panel on the fifth", () => {
    const items = ["a", "b", "c", "d", "e", "f"].map((id) => pv(id, "sub-a"));
    const el = draw(items);
    expect(el.querySelectorAll(".pvc-tile")).toHaveLength(4);
    const more = el.querySelector(".pvc-more");
    expect(more.textContent).toContain("2 more in the preview panel");
    expect(more.dataset.slug).toBe("slug-e");
    // The id, not just the slug: another project's newer page of the same slug must not open instead.
    expect(more.dataset.id).toBe("e");
    expect(draw(items.slice(0, 4)).querySelector(".pvc-more")).toBeNull();
  });

  it("escapes a title and leaves the byline out when the chat is unknown", () => {
    const el = draw([pv("a", "gone", { title: "<b>x</b>" })]);
    expect(el.querySelector(".pvc-t").innerHTML).toBe("&lt;b&gt;x&lt;/b&gt;");
    el.innerHTML = renderZone("previews", { items: [pv("a", null)] }, { ui: {}, busy: false });
    expect(el.querySelector(".pvc-by")).toBeNull();
  });
});
