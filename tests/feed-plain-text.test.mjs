// asserts: src/views/sessions/chat-dashboard/feed-html.ts

// The closed Feed card shows one plain line of its text. Markdown marks go, but an underscore inside a word is a
// name (TRELLO_API_KEY), not emphasis, and must survive (found by the visual review, 2026-12-16).

import { describe, it, expect } from "vitest";

const { plainOf } = await import("../src/views/sessions/chat-dashboard/feed-html.ts");

describe("plainOf", () => {
  it("keeps an underscore inside a word", () => {
    expect(plainOf("Paste TRELLO_API_KEY in the key modal.")).toBe("Paste TRELLO_API_KEY in the key modal.");
    expect(plainOf("Set `claude_conductor_home` and snake_case_name")).toBe("Set claude_conductor_home and snake_case_name");
    expect(plainOf("a__b and TRELLO_API_KEY")).toBe("a__b and TRELLO_API_KEY");
  });

  it("keeps a finish's section label apart from its first item with a colon", () => {
    expect(plainOf("Done.\n\n**Your move**\n- Check it on the phone")).toBe("Done. Your move: Check it on the phone");
    expect(plainOf("**Your move**\n- one\n- two\n\n**Not done**\n- three")).toBe("Your move: one two Not done: three");
    // A label that already ends a sentence takes no second mark, and bold inside a line is only emphasis.
    expect(plainOf("**Done.**\nAll merged")).toBe("Done. All merged");
    expect(plainOf("It is **really** done")).toBe("It is really done");
    // A Windows line ending still keeps the label apart, and a bold list item is an item, not a label.
    expect(plainOf("**Your move**\r\n- Check it")).toBe("Your move: Check it");
    expect(plainOf("- **Fix A**\n- **Fix B**\n")).toBe("Fix A Fix B");
  });

  it("still drops emphasis marks, links and list bullets", () => {
    expect(plainOf("_soft_ and *bold* and __strong__")).toBe("soft and bold and strong");
    expect(plainOf("- one\n- [two](https://x.y)\n> three")).toBe("one two three");
  });
});
