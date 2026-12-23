import { describe, it, expect } from "vitest";
import { nextFireAt, withStampProject } from "../src/views/settings/subviews/modes/modes-logic.ts";
import { modeLabel } from "../src/views/schedule/schedule-mode-label.ts";
import { upcomingRows } from "../src/views/dashboard/widgets/schedule-widget-logic.ts";

describe("nextFireAt", () => {
  const now = new Date(2026, 11, 23, 12, 0, 0);

  it("is today when the time is still ahead, tomorrow when it has passed", () => {
    expect(new Date(nextFireAt("13:30", now)).getDate()).toBe(23);
    expect(new Date(nextFireAt("01:30", now)).getDate()).toBe(24);
    expect(new Date(nextFireAt("12:00", now)).getDate()).toBe(24);
  });

  it("returns a UTC RFC3339 string at the local wall time", () => {
    const iso = nextFireAt("01:30", now);
    expect(iso).toMatch(/Z$/);
    const d = new Date(iso);
    expect([d.getHours(), d.getMinutes()]).toEqual([1, 30]);
  });

  it("refuses anything that is not a time", () => {
    for (const bad of ["", "25:00", "09:60", "9", "nine"]) expect(nextFireAt(bad, now)).toBeNull();
  });
});

describe("withStampProject", () => {
  it("adds a project once and removes it", () => {
    expect(withStampProject(["a"], "b", true)).toEqual(["a", "b"]);
    expect(withStampProject(["a", "b"], "b", true)).toEqual(["a", "b"]);
    expect(withStampProject(["a", "b"], "a", false)).toEqual(["b"]);
    expect(withStampProject([], "a", false)).toEqual([]);
  });
});

describe("a scheduled mode in the schedule lists", () => {
  it("is titled by its mode", () => {
    expect(modeLabel("sleep")).toBe("Mode: Sleep");
    expect(modeLabel("")).toBe("Mode: ?");
  });

  it("shows on the Home widget with its mode as the label and the moon icon", () => {
    const item = {
      id: "s1", kind: { type: "set_mode", mode: "sleep" }, prompt: "", fire_at: "2030-01-01T01:30:00Z", recurrence: null,
      status: { type: "pending" }, created_at: "2026-12-23T00:00:00Z", last_fired_at: null, last_result: null, last_session_id: null,
    };
    const rows = upcomingRows([item], [], new Map());
    expect(rows).toHaveLength(1);
    expect(rows[0].label).toBe("Mode: Sleep");
    expect(rows[0].icon).toBe("ph-moon");
  });
});
