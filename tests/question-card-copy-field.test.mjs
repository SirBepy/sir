// @vitest-environment jsdom
// asserts: src/views/sessions/permission-modal/question-ui-templates.ts, src/shared/chat/copy-block.ts
// pc-2027: a question's `copy` is drawn on the card itself as a code block with a copy button,
// so Joe never has to hunt for "the command from the message above".
import { describe, it, expect, vi } from "vitest";

vi.mock("../src/shared/ipc.ts", () => ({ invoke: vi.fn(() => Promise.resolve(undefined)) }));

import { panelHtml } from "../src/views/sessions/permission-modal/question-ui-templates";

const draw = (q) => panelHtml(q, 0, 0, new Map(), "None of the above", { id: "p1", sessionId: "s1" });

describe("a question's copy field", () => {
  it("draws a code block with a copy button under the question", () => {
    const out = draw({ question: "Did the rebase abort work?", copy: "git rebase --abort && git status", options: [{ label: "Yes" }] });
    expect(out).toContain('class="prompt-copy"');
    expect(out).toContain('<pre>git rebase --abort &amp;&amp; git status</pre>');
    expect(out).toContain('class="copy-btn"');
    expect(out.indexOf("Did the rebase abort work?")).toBeLessThan(out.indexOf("prompt-copy"));
  });

  it("draws nothing for a question with no copy or a blank one", () => {
    expect(draw({ question: "Which?", options: [{ label: "A" }] })).not.toContain("prompt-copy");
    expect(draw({ question: "Which?", copy: "  \n", options: [{ label: "A" }] })).not.toContain("prompt-copy");
  });

  it("escapes the text, so a pasted tag shows as characters", () => {
    const out = draw({ question: "Run it?", copy: "<script>alert(1)</script>" });
    expect(out).not.toContain("<script>");
    expect(out).toContain("&lt;script&gt;");
  });
});
