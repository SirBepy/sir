// A question that names no options and ends in "?" is a yes/no: the card shows Yes and No
// instead of only a typed box (Joe, 2026-12-21, sc-52132). The stored shape of that card, and
// of every older one, has no `options` and no `kind`.
import { describe, it, expect } from "vitest";
import { extractQuestions } from "../src/views/sessions/permission-modal/question-state.ts";

const ask = (q) => extractQuestions({ questions: [q] })[0];
const labels = (q) => (q.options ?? []).map((o) => o.label);

describe("a question with no options", () => {
  it("shows Yes and No when it ends in a question mark (the stored sc-52132 card)", () => {
    const q = ask({
      question:
        "Post the approved draft as the description of sc-52132 (no comment)?\n\nsc-52132 has no description today. Claude would put the approved QA test text there instead of as a comment.",
    });
    expect(labels(q)).toEqual(["Yes", "No"]);
  });

  it("reads the final ask, so context after a closing mark or a bold ask still counts", () => {
    expect(labels(ask({ question: "**Push it now?**" }))).toEqual(["Yes", "No"]);
    expect(labels(ask({ question: "Context first.\n\nShip it? " }))).toEqual(["Yes", "No"]);
    expect(labels(ask({ question: "Ship it (now)?", options: [] }))).toEqual(["Yes", "No"]);
  });

  it("stays a bare text box when it asks nothing", () => {
    expect(ask({ question: "Describe the look you want." }).options).toBeUndefined();
  });

  it("is left alone when the asker sent options, or when it is a multi-select or ordered", () => {
    expect(labels(ask({ question: "Which one?", options: [{ label: "A" }] }))).toEqual(["A"]);
    expect(ask({ question: "Which ones?", multiSelect: true }).options).toBeUndefined();
    expect(ask({ question: "In what order?", ordered: true }).options).toBeUndefined();
  });
});
