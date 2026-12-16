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

  it("still drops emphasis marks, links and list bullets", () => {
    expect(plainOf("_soft_ and *bold* and __strong__")).toBe("soft and bold and strong");
    expect(plainOf("- one\n- [two](https://x.y)\n> three")).toBe("one two three");
  });
});
