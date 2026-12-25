// A rodge draft's HTML body (bold, lists, a Gmail quote) drawn the way the recipient will see it, for a draft whose
// read_draft answer carries one. The markup is untrusted (it can quote any mail), so it goes through three locks:
//   1. sanitizeMailHtml parses it in an inert DOMParser document (no script runs, nothing loads there) and keeps only
//      an allowlist of formatting tags and attributes: no href, no src, no handler, no form, no frame, no meta, and no
//      CSS that could fetch.
//   2. The result is the srcdoc of an iframe whose sandbox attribute is empty: no scripts, a unique origin, no forms,
//      no popups, no navigation of the app.
//   3. The frame's own document opens with a CSP of default-src 'none' plus inline style only, so not even an image,
//      font or CSS url() is fetched.
// Never put the markup into the app's own DOM: only the sanitized string ever reaches srcdoc.
//
// A sandboxed frame cannot be measured from outside, so the plain text of the same mail sits under it, invisible, and
// gives the box its height; the frame fills that box and scrolls inside when its mail runs longer.

/** Formatting a mail body uses. Anything else is unwrapped (its words kept) or, if listed in DROP, removed whole. */
const KEEP = new Set([
  "a", "abbr", "address", "b", "big", "blockquote", "br", "caption", "center", "cite", "code", "col", "colgroup", "dd",
  "del", "div", "dl", "dt", "em", "figcaption", "figure", "font", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "ins",
  "kbd", "li", "mark", "ol", "p", "pre", "q", "s", "small", "span", "strike", "strong", "style", "sub", "sup", "table",
  "tbody", "td", "tfoot", "th", "thead", "tr", "tt", "u", "ul", "wbr",
]);

/** Elements whose content is not words of the mail, or could act: gone with everything inside them. */
const DROP = new Set([
  "applet", "audio", "base", "button", "canvas", "embed", "form", "frame", "frameset", "head", "iframe", "img", "input",
  "link", "math", "meta", "noscript", "object", "option", "picture", "portal", "script", "select", "source", "svg",
  "template", "textarea", "title", "track", "video",
]);

/** Presentational attributes only. No href, src, id, name or on*: nothing that points anywhere or runs. */
const ATTRS = new Set([
  "align", "bgcolor", "border", "cellpadding", "cellspacing", "class", "color", "colspan", "dir", "face", "height",
  "lang", "rowspan", "size", "span", "start", "style", "type", "valign", "width",
]);

// CSS that can fetch (url(), image-set(), @import) or hide one behind an escape. The CSP blocks the fetch anyway (checked
// in Chromium: the load fails with "csp"); this is the first lock, so a webview that ignores a meta CSP still loads nothing.
const FETCHING_CSS = /url\s*\(|image-set|@import|expression\s*\(|\\/i;

function clean(el: Element): void {
  for (const child of Array.from(el.children)) {
    const tag = child.localName;
    if (DROP.has(tag) || child.namespaceURI !== "http://www.w3.org/1999/xhtml" || (tag === "style" && FETCHING_CSS.test(child.textContent ?? ""))) {
      child.remove();
      continue;
    }
    if (FETCHING_CSS.test(child.getAttribute("style") ?? "")) child.removeAttribute("style");
    clean(child);
    if (!KEEP.has(tag)) {
      child.replaceWith(...Array.from(child.childNodes));
      continue;
    }
    // A link keeps its words and says where it points only as a tooltip: nothing in the frame can be followed.
    const href = tag === "a" ? child.getAttribute("href") ?? "" : "";
    for (const { name } of Array.from(child.attributes)) {
      if (!ATTRS.has(name.toLowerCase())) child.removeAttribute(name);
    }
    if (/^(https?:|mailto:)/i.test(href.trim())) child.setAttribute("title", href.trim());
  }
}

/** The body's markup reduced to formatting only. A <style> in the head is kept (CSS runs nothing, and the CSP stops
 *  any url() in it); every other head element is dropped. */
export function sanitizeMailHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const styles = Array.from(doc.head.querySelectorAll("style"));
  const holder = doc.createElement("div");
  for (const s of styles) holder.appendChild(s);
  holder.append(...Array.from(doc.body.childNodes));
  // Comments can carry conditional markup some clients read; they are never words of the mail.
  const walker = doc.createTreeWalker(holder, NodeFilter.SHOW_COMMENT);
  const comments: Node[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) comments.push(n);
  for (const c of comments) c.parentNode?.removeChild(c);
  clean(holder);
  return holder.innerHTML;
}

/** The frame's look, read from the app around it so the mail sits in the card like the plain-text one does. */
export interface MailLook {
  colorScheme: string;
  color: string;
  font: string;
  link: string;
  muted: string;
  border: string;
}

/** The app's own computed values, never mail text, but kept to characters a CSS value needs all the same. */
const cssValue = (v: string): string => v.replace(/[<>{};\\]/g, "").trim();

export const MAIL_FRAME_CSP = "default-src 'none'; style-src 'unsafe-inline'";

/** A whole document for the frame's srcdoc: the CSP first, so it covers everything after it, then the base look. */
export function mailFrameDocument(safeBody: string, look: MailLook): string {
  const v = (s: string, fallback: string): string => cssValue(s) || fallback;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${MAIL_FRAME_CSP}">` +
    `<meta name="referrer" content="no-referrer">` +
    `<style>` +
    `:root{color-scheme:${v(look.colorScheme, "normal")}}` +
    `html,body{margin:0;padding:0;background:transparent}` +
    `body{color:${v(look.color, "CanvasText")};font-family:${v(look.font, "sans-serif")};font-size:13px;line-height:1.6;overflow-wrap:anywhere}` +
    `p{margin:0 0 .8em}` +
    `a{color:${v(look.link, "LinkText")};text-decoration:underline;text-underline-offset:2px;cursor:default}` +
    `blockquote{margin:0 0 .8em;padding-left:10px;border-left:3px solid ${v(look.border, "GrayText")};color:${v(look.muted, "GrayText")}}` +
    `table{max-width:100%}pre{white-space:pre-wrap}` +
    `body>:last-child{margin-bottom:0}` +
    `</style></head><body>${safeBody}</body></html>`
  );
}

function lookAround(el: HTMLElement): MailLook {
  const s = getComputedStyle(el);
  const root = getComputedStyle(el.ownerDocument.documentElement);
  return {
    colorScheme: s.colorScheme || root.colorScheme || "",
    color: s.color,
    font: s.fontFamily,
    link: root.getPropertyValue("--color-primary"),
    muted: root.getPropertyValue("--color-text-muted"),
    border: root.getPropertyValue("--color-border"),
  };
}

/** Replaces what `el` holds with the formatted mail; `text` is the same mail as plain text, which sizes the box. */
export function fillMailHtmlPreview(el: HTMLElement, html: string, text: string): void {
  const doc = el.ownerDocument;
  el.replaceChildren();
  el.classList.remove("mt-mail");
  const stack = doc.createElement("div");
  stack.className = "mt-html";
  const sizer = doc.createElement("div");
  sizer.className = "mt-html-sizer";
  sizer.setAttribute("aria-hidden", "true");
  // Line for line, blank lines kept: Gmail's HTML spaces paragraphs with a whole empty line (<div><br></div>), and its
  // text part has the same lines, so this is about the frame's height where the paragraph drawing would run short.
  sizer.textContent = text.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  const frame = doc.createElement("iframe");
  frame.className = "mt-frame";
  // Empty: every sandbox restriction applies. Never add allow-scripts or allow-same-origin here.
  frame.setAttribute("sandbox", "");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("title", "The mail as it will look");
  frame.setAttribute("tabindex", "-1");
  frame.srcdoc = mailFrameDocument(sanitizeMailHtml(html), lookAround(el));
  stack.append(sizer, frame);
  el.appendChild(stack);
}
