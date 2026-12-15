// A lone <img> line in a question's markdown text is escaped by the card and read as the
// tag's own characters (Joe, 2026-12-15). extractQuestions lifts it into the question's
// preview, and splitAsk/questionTextHtml no longer draw it; q.question itself stays as
// asked, because the answer is keyed by that text.

import { describe, it, expect } from "vitest";
import { extractQuestions, splitAsk, questionTextHtml } from "../src/views/sessions/permission-modal/question-ui.ts";

const TAG = '<img src="file:///C:/proj/.for_bepy/screenshots/1/shot.png">';
const TEXT = `**Built.**\n\nNothing installed.\n\n${TAG}\n\nGood to merge?`;
const ask = (q) => extractQuestions({ questions: [q] })[0];

describe("a lone local <img> line in the question text", () => {
  it("becomes the question's preview and keeps the asked text as the answer key", () => {
    const q = ask({ question: TEXT, options: [{ label: "Good" }] });
    expect(q.preview).toBe(TAG);
    expect(q.question).toBe(TEXT);
  });

  it("is not drawn as text", () => {
    const { context, ask: askLine } = splitAsk(TEXT);
    expect(context).toBe("**Built.**\n\nNothing installed.");
    expect(askLine).toBe("Good to merge?");
    expect(questionTextHtml(TEXT)).not.toContain("&lt;img");
    expect(questionTextHtml(TEXT)).not.toContain("<img");
    expect(questionTextHtml(`${TAG}\n\nOk`)).not.toContain("file:///");
  });

  it("leaves the question's own preview alone", () => {
    const own = '<div class="x">mine</div>';
    expect(ask({ question: TEXT, preview: own, options: [{ label: "Good" }] }).preview).toBe(own);
  });

  it("accepts a bare path src and single quotes, never a remote, svg or inline-text img", () => {
    expect(ask({ question: "<img src='C:/a/shot.png'>\n\nOk?" }).preview).toBe("<img src='C:/a/shot.png'>");
    for (const text of [
      'x\n\n<img src="https://example.com/a.png">\n\nOk?',
      'x\n\n<img src="file:///C:/a/vector.svg">\n\nOk?',
      `see ${TAG} here?`,
    ]) {
      expect(ask({ question: text }).preview).toBeUndefined();
      expect(splitAsk(text).context + splitAsk(text).ask).toContain("<img");
    }
  });
});
