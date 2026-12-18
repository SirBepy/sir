// Redraws part of an opened draft card without replacing the nodes that did not change.
//
// A press is a pointerdown and a pointerup on ONE node: if the node the press began on leaves the page in between, the
// browser sends no click at all. The press that takes the focus out of the edited wording writes the edit, the store
// answers and the bar and bottom row are drawn again while the finger is still down, so Copy (or Check, or Send) did
// nothing and said nothing (Joe, 2026-12-18). Keeping every unchanged node in place makes the redraw invisible to a press.

/** Makes `el` (attributes, children and text) equal to the one element `html` draws, reusing each node that is already the right element. */
export function morphElement(el: Element, html: string): void {
  const next = document.createElement("template");
  next.innerHTML = html;
  const want = next.content.firstElementChild;
  if (!want || !el.parentNode) return;
  morphNode(el.parentNode, el, want);
}

function morphChildren(from: ParentNode, to: ParentNode): void {
  const old = Array.from(from.childNodes);
  const want = Array.from(to.childNodes);
  const common = Math.min(old.length, want.length);
  for (let i = 0; i < common; i++) morphNode(from, old[i]!, want[i]!);
  for (let i = common; i < old.length; i++) old[i]!.remove();
  for (let i = common; i < want.length; i++) from.appendChild(want[i]!);
}

function morphNode(parent: ParentNode, was: Node, now: Node): void {
  if (was.isEqualNode(now)) return;
  if (was instanceof Element && now instanceof Element && was.nodeName === now.nodeName) {
    for (const { name } of Array.from(was.attributes)) if (!now.hasAttribute(name)) was.removeAttribute(name);
    for (const { name, value } of Array.from(now.attributes)) if (was.getAttribute(name) !== value) was.setAttribute(name, value);
    morphChildren(was, now);
    return;
  }
  if (was.nodeType === Node.TEXT_NODE && now.nodeType === Node.TEXT_NODE) {
    was.nodeValue = now.nodeValue;
    return;
  }
  parent.replaceChild(now, was);
}
