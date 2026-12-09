// @vitest-environment jsdom
// asserts: src/views/sessions/permission-modal/question-ui-templates.ts, src/shared/final-stamp-facts-switch.ts
// The fact chips under a final-stamp question card's title row (commits, files, uncommitted,
// last test, reviewer) are switched off (shared/final-stamp-facts-switch.ts). A sub that still
// passes final_stamp keeps working: the card renders as any question card, and the chips come
// back with the one switch.
import { describe, it, expect, vi } from "vitest";

vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn(() => Promise.resolve(undefined)) }));

import { finalStampFactsSwitch } from "../src/shared/final-stamp-facts-switch";
import { panelHtml } from "../src/views/sessions/permission-modal/question-ui-templates";

const facts = { since: "spawn", commits: 2, files_changed: 3, uncommitted: 0, pushed: false, test: { state: "passed" }, reviewer: { state: "none" } };
const q = { question: "Is this good?", header: "Final stamp", options: [{ label: "Good" }, { label: "Change something" }] };
const html = (qi = 0) => panelHtml(q, qi, qi, new Map(), "None of the above", { id: "p1", sessionId: "s1", finalStamp: { facts } });

describe("the final-stamp fact chips are hidden", () => {
  it("is switched off", () => {
    expect(finalStampFactsSwitch.shown).toBe(false);
  });

  it("draws no strip, and still draws the question and its options", () => {
    const out = html();
    expect(out).not.toContain("prompt-stamp-facts");
    expect(out).not.toContain("mc-chip");
    expect(out).toContain("Is this good?");
    expect(out).toContain("Change something");
  });

  it("comes back with the one switch, on question 1 only", () => {
    finalStampFactsSwitch.shown = true;
    try {
      expect(html(0)).toContain("prompt-stamp-facts");
      expect(html(0)).toContain("no reviewer");
      expect(html(1)).not.toContain("prompt-stamp-facts");
    } finally {
      finalStampFactsSwitch.shown = false;
    }
  });
});
