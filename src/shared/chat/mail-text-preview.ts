// A plain-text mail drawn the way a mail client draws one: paragraphs, line breaks kept, links and addresses
// clickable, a quoted reply set off by a bar, the signature after "-- " in a quieter colour. This is the look of every
// draft whose read_draft answer has no HTML body (all the ones rodge wrote); one with an HTML body is drawn by
// mail-html-preview.ts in a sandboxed frame.
//
// The text is untrusted (it can quote a mail). Everything here is built with createElement and textContent, never
// innerHTML, and an href is only ever one of the two shapes the link pattern below can match (http(s) or an address
// turned into mailto:), so nothing in the text can become a tag, an attribute or a script URL.

export type MailBlock =
  | { kind: "p"; lines: string[] }
  | { kind: "quote"; blocks: MailBlock[] }
  | { kind: "sig"; lines: string[] };

const QUOTED = /^\s*>/;

/** Lines into paragraphs and quotes. A run of ">" lines becomes one quote whose own lines are read the same way. */
function blocksOf(lines: string[]): MailBlock[] {
  const out: MailBlock[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length) out.push({ kind: "p", lines: para });
    para = [];
  };
  for (let i = 0; i < lines.length;) {
    const line = lines[i] ?? "";
    if (QUOTED.test(line)) {
      flush();
      const run: string[] = [];
      for (; i < lines.length && QUOTED.test(lines[i] ?? ""); i++) run.push((lines[i] ?? "").replace(/^\s*> ?/, ""));
      out.push({ kind: "quote", blocks: blocksOf(run) });
    } else if (!line.trim()) {
      flush();
      i++;
    } else {
      para.push(line);
      i++;
    }
  }
  flush();
  return out;
}

/** The mail's shape, as data. The signature starts at the first "-- " line (the usual delimiter) and runs to the end. */
export function parseMailText(text: string): MailBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const cut = lines.findIndex((l) => l.trimEnd() === "--");
  const body = blocksOf(cut < 0 ? lines : lines.slice(0, cut));
  if (cut >= 0) {
    const sig = lines.slice(cut + 1);
    while (sig.length && !(sig[sig.length - 1] ?? "").trim()) sig.pop();
    if (sig.length) body.push({ kind: "sig", lines: sig });
  }
  return body;
}

// An http(s) address, or an e-mail address. Neither can contain a space, a quote or an angle bracket.
const LINKY = /https?:\/\/[^\s<>"']+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+/gi;

/** A match's tail that is the sentence's own punctuation, not the address's. */
function trimTail(s: string): string {
  let end = s.length;
  while (end > 0 && /[.,;:!?'"\]}]/.test(s.charAt(end - 1))) end--;
  // A closing ")" belongs to the link only when the link opened one itself.
  while (end > 0 && s.charAt(end - 1) === ")" && !s.slice(0, end).includes("(")) end--;
  return s.slice(0, end);
}

export interface MailSegment {
  text: string;
  /** Set for a link: the only href the preview ever draws. */
  href?: string;
}

/** One line cut into plain runs and links. */
export function segmentsOf(line: string): MailSegment[] {
  const out: MailSegment[] = [];
  let at = 0;
  for (const m of line.matchAll(LINKY)) {
    const found = trimTail(m[0]);
    if (!found) continue;
    const start = m.index ?? 0;
    if (start > at) out.push({ text: line.slice(at, start) });
    out.push({ text: found, href: found.includes("@") && !/^https?:/i.test(found) ? `mailto:${found}` : found });
    at = start + found.length;
  }
  if (at < line.length) out.push({ text: line.slice(at) });
  return out;
}

function linesInto(parent: HTMLElement, lines: string[]): void {
  const doc = parent.ownerDocument;
  lines.forEach((line, i) => {
    if (i > 0) parent.appendChild(doc.createElement("br"));
    for (const seg of segmentsOf(line)) {
      if (!seg.href) {
        parent.appendChild(doc.createTextNode(seg.text));
        continue;
      }
      const a = doc.createElement("a");
      a.href = seg.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = seg.text;
      parent.appendChild(a);
    }
  });
}

function blocksInto(parent: HTMLElement, blocks: MailBlock[]): void {
  const doc = parent.ownerDocument;
  for (const b of blocks) {
    if (b.kind === "quote") {
      const q = doc.createElement("div");
      q.className = "mt-quote";
      blocksInto(q, b.blocks);
      parent.appendChild(q);
      continue;
    }
    const p = doc.createElement("p");
    p.className = b.kind === "sig" ? "mt-p mt-sig" : "mt-p";
    linesInto(p, b.lines);
    parent.appendChild(p);
  }
}

/** Replaces what `el` holds with the mail drawn from `text`. */
export function fillMailPreview(el: HTMLElement, text: string): void {
  el.replaceChildren();
  el.classList.add("mt-mail");
  blocksInto(el, parseMailText(text));
  if (!el.firstChild) {
    const none = el.ownerDocument.createElement("p");
    none.className = "mt-none";
    none.textContent = "Nothing written yet.";
    el.appendChild(none);
  }
}
