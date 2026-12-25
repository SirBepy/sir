// @vitest-environment jsdom
// asserts: src/shared/chat/mail-html-preview.ts

// A rodge draft's HTML body: formatting kept, everything that could run, load or be followed gone, and the rest
// drawn only inside a sandboxed frame with a CSP that fetches nothing.

import { describe, it, expect } from "vitest";

const { sanitizeMailHtml, mailFrameDocument, fillMailHtmlPreview, MAIL_FRAME_CSP } = await import("../src/shared/chat/mail-html-preview.ts");

const LOOK = { colorScheme: "dark", color: "rgb(230, 230, 230)", font: "Inter, sans-serif", link: "#8ab4ff", muted: "#999", border: "#333" };
const parse = (html) => {
  const el = document.createElement("div");
  el.innerHTML = html;
  return el;
};

describe("sanitizeMailHtml", () => {
  it("keeps bold, italics, lists, quotes and inline style", () => {
    const out = parse(sanitizeMailHtml('<div dir="ltr">Pozdrav <b>Marta</b>, <i>hvala</i><ul><li>jedan</li></ul><blockquote class="gmail_quote" style="border-left:1px solid #ccc">staro</blockquote></div>'));
    expect(out.querySelector("b").textContent).toBe("Marta");
    expect(out.querySelector("i").textContent).toBe("hvala");
    expect(out.querySelector("li").textContent).toBe("jedan");
    const q = out.querySelector("blockquote");
    expect(q.getAttribute("style")).toContain("border-left");
    expect(q.className).toBe("gmail_quote");
    expect(out.querySelector("div").getAttribute("dir")).toBe("ltr");
  });

  it("keeps a link's words but not its href, and names an http(s) target only as a tooltip", () => {
    const out = parse(sanitizeMailHtml('vidi <a href="https://example.com/p" target="_blank">ponudu</a> i <a href="javascript:alert(1)">ovo</a>'));
    const [a, b] = out.querySelectorAll("a");
    expect(a.textContent).toBe("ponudu");
    expect(a.hasAttribute("href")).toBe(false);
    expect(a.hasAttribute("target")).toBe(false);
    expect(a.getAttribute("title")).toBe("https://example.com/p");
    expect(b.hasAttribute("href")).toBe(false);
    expect(b.hasAttribute("title")).toBe(false);
  });

  it("drops an img with an onerror, scripts, frames, forms, meta refresh and base, and every on* handler", () => {
    const hostile =
      '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script><iframe src="https://evil.example"></iframe>' +
      '<form action="https://evil.example"><input name=q><button>Go</button></form><meta http-equiv="refresh" content="0;url=https://evil.example">' +
      '<base href="https://evil.example/"><svg onload="window.__pwned=3"><a href="x">s</a></svg><p onclick="window.__pwned=4" id="p1">tekst</p>' +
      '<object data="x"></object><embed src="x"><link rel=stylesheet href="https://evil.example/a.css"><!-- <b>hidden</b> -->';
    const out = sanitizeMailHtml(hostile);
    for (const tag of ["img", "script", "iframe", "form", "input", "button", "meta", "base", "svg", "object", "embed", "link"]) {
      expect(parse(out).querySelector(tag), tag).toBeNull();
    }
    expect(out).not.toMatch(/on\w+=/i);
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("<!--");
    expect(parse(out).querySelector("p").textContent).toBe("tekst");
    expect(parse(out).querySelector("p").hasAttribute("id")).toBe(false);
    expect(window.__pwned).toBeUndefined();
  });

  it("drops a style that could fetch, even one hidden behind a CSS escape, and keeps a plain one", () => {
    const out = parse(
      sanitizeMailHtml(
        '<p style="background:url(https://evil.example/a.png)">a</p><p style="background:\\75rl(https://evil.example/b.png)">b</p>' +
          '<style>@import "https://evil.example/c.css";</style><style>.x{color:red}</style><p style="color:red">c</p>',
      ),
    );
    const ps = out.querySelectorAll("p");
    expect(ps[0].hasAttribute("style")).toBe(false);
    expect(ps[1].hasAttribute("style")).toBe(false);
    expect(ps[2].getAttribute("style")).toBe("color:red");
    expect(out.querySelectorAll("style")).toHaveLength(1);
    expect(out.innerHTML).not.toContain("evil.example");
  });

  it("unwraps a tag it does not know and keeps its words", () => {
    const out = parse(sanitizeMailHtml("<custom-x>riječi <b>tu</b></custom-x>"));
    expect(out.querySelector("custom-x")).toBeNull();
    expect(out.textContent).toBe("riječi tu");
    expect(out.querySelector("b")).not.toBeNull();
  });

  it("keeps the head's <style> and nothing else of the head", () => {
    const out = sanitizeMailHtml("<html><head><title>T</title><style>.x{font-weight:bold}</style></head><body><p class=x>a</p></body></html>");
    expect(out).toContain("<style>.x{font-weight:bold}</style>");
    expect(out).not.toContain("<title>");
  });
});

describe("mailFrameDocument", () => {
  it("opens with the CSP that fetches nothing, before any of the mail", () => {
    const doc = mailFrameDocument("<b>x</b>", LOOK);
    expect(MAIL_FRAME_CSP).toBe("default-src 'none'; style-src 'unsafe-inline'");
    const csp = doc.indexOf(`content="${MAIL_FRAME_CSP}"`);
    expect(csp).toBeGreaterThan(0);
    expect(csp).toBeLessThan(doc.indexOf("<b>x</b>"));
    expect(doc).toContain("color-scheme:dark");
    expect(doc).toContain("rgb(230, 230, 230)");
  });

  it("keeps braces and angle brackets out of a look value", () => {
    const doc = mailFrameDocument("", { ...LOOK, color: "red}</style><script>x()</script>" });
    expect(doc).not.toContain("<script>");
    expect(doc.match(/<\/style>/g)).toHaveLength(1);
  });
});

describe("fillMailHtmlPreview", () => {
  it("draws an iframe with an empty sandbox whose srcdoc is the sanitized mail, over the invisible text drawing", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    fillMailHtmlPreview(el, '<p><b>Pozdrav</b> <img src=x onerror="window.__pwned=5"> <a href="https://example.com">link</a></p>', "Pozdrav link");
    const frame = el.querySelector("iframe");
    expect(frame.getAttribute("sandbox")).toBe("");
    expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(frame.srcdoc).toContain("<b>Pozdrav</b>");
    expect(frame.srcdoc).toContain(MAIL_FRAME_CSP);
    expect(frame.srcdoc).not.toContain("onerror");
    expect(frame.srcdoc).not.toContain('href="https://example.com"');
    // Nothing of the markup reached this page's own DOM: the sizer is the plain text drawn as text.
    expect(el.querySelector("img")).toBeNull();
    expect(el.querySelector("b")).toBeNull();
    const sizer = el.querySelector(".mt-html-sizer");
    expect(sizer.getAttribute("aria-hidden")).toBe("true");
    expect(sizer.textContent).toBe("Pozdrav link");
    expect(window.__pwned).toBeUndefined();
    el.remove();
  });

  it("replaces what the box held before", () => {
    const el = document.createElement("div");
    el.className = "mt-mail";
    el.textContent = "staro";
    fillMailHtmlPreview(el, "<b>novo</b>", "novo");
    expect(el.querySelectorAll("iframe")).toHaveLength(1);
    expect(el.classList.contains("mt-mail")).toBe(false);
    expect(el.textContent).toBe("novo");
  });
});
