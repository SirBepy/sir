import { describe, it, expect } from "vitest";
import { MODE_CARDS, badgeLetter, chatCount, chatsByState, pickedOf, stateOf, stateSummary, totalChats } from "../src/shared/mode-popup/mode-popup-model.ts";

const NOW = Date.parse("2026-12-23T12:00:00Z");

describe("pickedOf", () => {
  it("reads no stored mode as Normal", () => {
    expect(pickedOf(null, NOW)).toBe("normal");
    expect(pickedOf({}, NOW)).toBe("normal");
    expect(pickedOf({ mode: null, flags: [] }, NOW)).toBe("normal");
  });

  it("picks the card of a stored mode", () => {
    expect(pickedOf({ mode: "sleep" }, NOW)).toBe("sleep");
    expect(pickedOf({ mode: "gaming" }, NOW)).toBe("gaming");
    expect(pickedOf({ mode: "normal" }, NOW)).toBe("normal");
  });

  it("reads a mode that pauses chats as Gaming, whatever it is called", () => {
    expect(pickedOf({ mode: "party", flags: ["pause_chats"] }, NOW)).toBe("gaming");
  });

  it("picks nothing for Away or an unknown mode, which have no card", () => {
    expect(pickedOf({ mode: "away" }, NOW)).toBeNull();
    expect(pickedOf({ mode: "mystery" }, NOW)).toBeNull();
  });

  it("reads a mode whose end time has passed as Normal", () => {
    expect(pickedOf({ mode: "sleep", until: "2026-12-23T11:00:00Z" }, NOW)).toBe("normal");
    expect(pickedOf({ mode: "sleep", until: "2026-12-23T13:00:00Z" }, NOW)).toBe("sleep");
  });
});

describe("the popup's wording", () => {
  it("has the three cards in the agreed order, each with a tooltip", () => {
    expect(MODE_CARDS.map((c) => c.name)).toEqual(["Normal", "Gaming", "Sleep"]);
    expect(MODE_CARDS.every((c) => c.tip.length > 0)).toBe(true);
  });

  it("counts chats with a singular", () => {
    expect(chatCount(1)).toBe("1 chat");
    expect(chatCount(0)).toBe("0 chats");
    expect(chatCount(3)).toBe("3 chats");
  });

  it("badges a project with its first letter, upper case", () => {
    expect(badgeLetter("zng app")).toBe("Z");
    expect(badgeLetter("  _Biller")).toBe("B");
    expect(badgeLetter("")).toBe("?");
  });
});

describe("chat states in Details", () => {
  const chats = [
    { id: "1", name: "Idle one", state: "idle" },
    { id: "2", name: "Waits", state: "waiting" },
    { id: "3", name: "Builds", state: "running" },
    { id: "4", name: "Old daemon" },
    { id: "5", name: "Builds too", state: "running" },
  ];

  it("lists the working chats first and keeps the daemon's order inside a state", () => {
    expect(chatsByState(chats).map((c) => c.id)).toEqual(["3", "5", "2", "1", "4"]);
  });

  it("lists a queued chat after the waiting ones and before the idle ones, and says so in the summary", () => {
    const withQueued = [...chats, { id: "6", name: "Held sub", state: "queued" }];
    expect(chatsByState(withQueued).map((c) => c.id)).toEqual(["3", "5", "2", "6", "1", "4"]);
    expect(stateOf({ id: "6", name: "Held sub", state: "queued" })).toBe("queued");
    expect(stateSummary(withQueued)).toBe("2 running, 1 waiting, 1 queued");
  });

  it("reads a missing or unknown state as idle", () => {
    expect(stateOf({ id: "x", name: "x" })).toBe("idle");
    expect(stateOf({ id: "x", name: "x", state: "weird" })).toBe("idle");
  });

  it("summarises only the running and waiting ones, and counts a tab's chats across projects", () => {
    expect(stateSummary(chats)).toBe("2 running, 1 waiting");
    expect(stateSummary([chats[0]])).toBe("");
    expect(totalChats([{ chats }, { chats: [chats[0]] }])).toBe(6);
  });
});
