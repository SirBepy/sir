// The wording of the Usage card's tooltips (src/views/sessions/chat-dashboard/usage-tip-text.ts).

import { describe, it, expect } from "vitest";
import { clockLabel, metricSentence, metricTip, shortClock, shortCountdown } from "../src/views/sessions/chat-dashboard/usage-tip-text.ts";

const NOW = new Date(2027, 0, 1, 12, 0, 0).getTime();
const at = (days, h, m) => new Date(2027, 0, 1 + days, h, m, 0).toISOString();

describe("usage tip text", () => {
  it("names a limit with its percent and its reset clock", () => {
    const m = { win: "5h", pct: 62, safe: 55, resetIso: at(0, 14, 30) };
    expect(metricSentence(m, NOW)).toBe("5-hour limit: 62% used, resets 14:30");
    expect(metricTip("met", m, NOW).lines).toEqual(["7 points over the safe pace of 55%."]);
  });

  it("says a missing figure is missing, never 0%", () => {
    const m = { win: "7d", pct: null, safe: null, resetIso: null };
    expect(metricSentence(m, NOW)).toBe("7-day limit: no figure yet");
    expect(metricTip("reset", m, NOW).title).toBe("7-day limit: no reset time yet");
  });

  it("writes the reset clock by how far away it is", () => {
    expect(clockLabel(at(0, 14, 30), NOW)).toBe("14:30");
    expect(clockLabel(at(1, 9, 5), NOW)).toBe("tomorrow 09:05");
    expect(clockLabel(at(3, 9, 5), NOW)).toMatch(/^[A-Z][a-z]{2} 09:05$/);
    expect(clockLabel(at(10, 9, 5), NOW)).toMatch(/^[A-Z][a-z]{2} \d+ [A-Z][a-z]{2} 09:05$/);
  });

  it("counts down in the unit that fits", () => {
    expect(shortCountdown(at(0, 12, 12), NOW)).toBe("12m");
    expect(shortCountdown(at(0, 14, 11), NOW)).toBe("2h 11m");
    expect(shortCountdown(at(4, 16, 0), NOW)).toBe("4d 4h");
    expect(shortCountdown(at(0, 11, 0), NOW)).toBeNull();
  });

  it("explains a ring: its percent, and the safe pace the small figure and the arcs mark", () => {
    const five = { win: "5h", pct: 38, safe: 40, resetIso: null };
    const tip = metricTip("ring", five, NOW);
    expect(tip.title).toBe("38% of the 5-hour limit used");
    expect(tip.lines[0]).toContain("safe pace, 40%");
    expect(metricTip("ring", { win: "7d", pct: null, safe: null, resetIso: null }, NOW).title).toBe("7-day limit: no figure yet");
  });

  it("writes the clock under a ring short: the time today or tomorrow, the weekday later", () => {
    expect(shortClock(at(0, 14, 30), NOW)).toBe("14:30");
    expect(shortClock(at(1, 9, 5), NOW)).toBe("09:05");
    expect(shortClock(at(4, 4, 10), NOW)).toMatch(/^[A-Z][a-z]{2} 04:10$/);
    expect(shortClock(at(0, 11, 0), NOW)).toBeNull();
  });
});
