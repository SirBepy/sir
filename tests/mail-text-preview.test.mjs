// @vitest-environment jsdom
// asserts: src/shared/chat/mail-text-preview.ts

// A rodge draft's plain text drawn as a mail: paragraphs, links, a quote and a signature, and nothing from the
// text ever becoming markup.

import { describe, it, expect } from "vitest";

const { parseMailText, segmentsOf, fillMailPreview } = await import("../src/shared/chat/mail-text-preview.ts");

const draw = (text) => {
  const el = document.createElement("div");
  fillMailPreview(el, text);
  return el;
};

describe("parseMailText", () => {
  it("splits paragraphs on blank lines and keeps single line breaks inside one", () => {
    expect(parseMailText("Pozdrav Marta,\n\nhvala na ponudi.\nLijep pozdrav")).toEqual([
      { kind: "p", lines: ["Pozdrav Marta,"] },
      { kind: "p", lines: ["hvala na ponudi.", "Lijep pozdrav"] },
    ]);
  });

  it("reads CRLF like LF", () => {
    expect(parseMailText("a\r\n\r\nb")).toEqual([{ kind: "p", lines: ["a"] }, { kind: "p", lines: ["b"] }]);
  });

  it("turns a run of > lines into one quote, nested quotes into a quote inside it", () => {
    expect(parseMailText("Odgovor\n\n> Marta pise:\n> > prije\n> sad")).toEqual([
      { kind: "p", lines: ["Odgovor"] },
      { kind: "quote", blocks: [{ kind: "p", lines: ["Marta pise:"] }, { kind: "quote", blocks: [{ kind: "p", lines: ["prije"] }] }, { kind: "p", lines: ["sad"] }] },
    ]);
  });

  it("starts the signature at the first '-- ' line and runs it to the end", () => {
    expect(parseMailText("Bok\n\n-- \nJoe\njoe@example.com\n\n")).toEqual([
      { kind: "p", lines: ["Bok"] },
      { kind: "sig", lines: ["Joe", "joe@example.com"] },
    ]);
  });
});

describe("segmentsOf", () => {
  it("links a web address and leaves the sentence's own punctuation out of it", () => {
    expect(segmentsOf("Vidi https://example.com/a?b=1, hvala.")).toEqual([
      { text: "Vidi " },
      { text: "https://example.com/a?b=1", href: "https://example.com/a?b=1" },
      { text: ", hvala." },
    ]);
  });

  it("links an address as mailto:", () => {
    expect(segmentsOf("Pisi na marta.horvat@example.com.")).toEqual([
      { text: "Pisi na " },
      { text: "marta.horvat@example.com", href: "mailto:marta.horvat@example.com" },
      { text: "." },
    ]);
  });

  it("keeps a closing bracket that the link itself opened, drops one that is the sentence's", () => {
    expect(segmentsOf("(vidi https://example.com/x)")[1].text).toBe("https://example.com/x");
    expect(segmentsOf("https://en.wikipedia.org/wiki/A_(b)")[0].text).toBe("https://en.wikipedia.org/wiki/A_(b)");
  });

  it("does not link a script or data address", () => {
    expect(segmentsOf("javascript:alert(1) data:text/html,x")).toEqual([{ text: "javascript:alert(1) data:text/html,x" }]);
  });
});

describe("fillMailPreview", () => {
  it("draws a link as an anchor that opens outside, and the words around it as text", () => {
    const el = draw("Ponuda: https://example.com/p\n\nLijep pozdrav");
    const a = el.querySelector("a");
    expect(a.getAttribute("href")).toBe("https://example.com/p");
    expect(a.target).toBe("_blank");
    expect(a.rel).toContain("noopener");
    expect(el.querySelectorAll("p")).toHaveLength(2);
    expect(el.querySelector("p br")).toBeNull();
  });

  it("breaks a paragraph's lines with <br>", () => {
    expect(draw("a\nb").querySelectorAll("p br")).toHaveLength(1);
  });

  it("draws a quote, and a signature in its own muted paragraph", () => {
    const el = draw("Ok\n\n> staro\n\n-- \nJoe");
    expect(el.querySelector(".mt-quote").textContent).toBe("staro");
    expect(el.querySelector(".mt-sig").textContent).toBe("Joe");
  });

  it("never turns the text into elements: an img with a handler stays text", () => {
    const hostile = '<img src=x onerror="window.__pwned=1"> <script>window.__pwned=2</script> <a href="javascript:alert(1)">x</a>';
    const el = draw(hostile);
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("script")).toBeNull();
    expect(el.querySelector("a")).toBeNull();
    expect(el.textContent).toBe(hostile);
    expect(window.__pwned).toBeUndefined();
  });

  it("says so when there is nothing yet, and replaces what it held before", () => {
    const el = draw("one");
    fillMailPreview(el, "  \n");
    expect(el.textContent).toBe("Nothing written yet.");
    expect(el.querySelectorAll("p")).toHaveLength(1);
  });
});
