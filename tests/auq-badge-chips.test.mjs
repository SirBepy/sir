// The badge markup the question card's option rows and its picture stage share
// (badge-chips.ts): unknown tokens are dropped, an old option with no badges draws
// nothing, a thumbnail mark names its badge, and the stage reserves its chip row
// only when some option has a badge.
import { describe, expect, it } from "vitest";

const mod = await import("../src/views/sessions/permission-modal/badge-chips.ts");

describe("knownBadges", () => {
  it("is empty for an option stored before badges existed", () => {
    expect(mod.knownBadges({})).toEqual([]);
    expect(mod.knownBadges(undefined)).toEqual([]);
  });

  it("keeps the asker's order, drops repeats and tokens this build does not know", () => {
    expect(mod.knownBadges({ badges: ["long_term", "recommended", "long_term", "shiny"] })).toEqual(["long_term", "recommended"]);
  });
});

describe("anyBadges", () => {
  it("is true only when some option carries a known badge", () => {
    expect(mod.anyBadges([{}, { badges: [] }, { badges: ["shiny"] }])).toBe(false);
    expect(mod.anyBadges([{}, { badges: ["current"] }])).toBe(true);
  });
});

describe("badgesHtml", () => {
  it("draws the existing chip for each badge, and nothing for none", () => {
    expect(mod.badgesHtml(undefined)).toBe("");
    expect(mod.badgesHtml([])).toBe("");
    const html = mod.badgesHtml(["recommended", "short_term"]);
    expect(html).toContain("prompt-badge--rec");
    expect(html).toContain("prompt-badge--short");
    expect(html).toContain("Recommended");
    expect(html).toContain("Short-term best");
  });
});

describe("thumbMarksHtml", () => {
  it("draws no mark for an option without badges", () => {
    expect(mod.thumbMarksHtml(undefined)).toBe("");
    expect(mod.thumbMarksHtml([])).toBe("");
  });

  it("draws one icon-only dot per badge, named by title and aria-label, with no visible text", () => {
    const html = mod.thumbMarksHtml(["long_term", "short_term"]);
    expect(html.match(/class="prompt-mark /g)).toHaveLength(2);
    expect(html).toContain('title="Long-term best"');
    expect(html).toContain('aria-label="Short-term best"');
    expect(html).toContain("prompt-mark--long");
    expect(html).toContain("prompt-mark--short");
    // Only icons inside the dots: stripping tags leaves no text to wrap a tiny thumbnail.
    expect(html.replace(/<[^>]*>/g, "")).toBe("");
  });
});

describe("badgeNames", () => {
  it("joins the badge names for a thumbnail's accessible name", () => {
    expect(mod.badgeNames(undefined)).toBe("");
    expect(mod.badgeNames(["recommended", "long_term"])).toBe("Recommended, Long-term best");
  });
});
