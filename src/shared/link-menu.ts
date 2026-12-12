// Long-press on a link in the phone page opens this menu (Copy link, Open). Android's WebView
// draws no link menu of its own, so without it a URL could only be copied by dragging a text
// selection handle over it (pc-1369). The desktop keeps its own right-click behaviour.

import "./image-menu/image-menu.css";
import { createMoreMenu } from "../views/sessions/more-menu-base";
import { pointAt } from "./point-anchor";
import { showToast } from "./toast";

/** The links worth a menu: the ones the interceptor opens outside the app. */
const COPYABLE = /^(https?:|mailto:)/i;

const menu = createMoreMenu<[string, (href: string) => void]>({
  // image-ctx-menu: same chrome, stacking and press look as the picture menu, which is also
  // what keeps the picture menu's own handler from claiming a tap inside this one.
  className: "session-more-menu image-ctx-menu",
  position: { align: "left" },
  build(el, close, href, open) {
    el.setAttribute("role", "menu");
    const add = (icon: string, label: string, run: () => void): void => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "smore-item";
      b.setAttribute("role", "menuitem");
      b.innerHTML = `<i class="ph ${icon}"></i>`;
      const text = document.createElement("span");
      text.textContent = label;
      b.append(text);
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        close();
        run();
      });
      el.appendChild(b);
    };
    add("ph-copy", "Copy link", () => {
      void navigator.clipboard.writeText(href).then(
        () => showToast("Link copied"),
        (err) => showToast(`Could not copy the link: ${err instanceof Error ? err.message : err}`),
      );
    });
    add("ph-arrow-square-out", "Open", () => open(href));
  },
});

export function closeLinkMenu(): void {
  menu.close();
}

/** Capture phase on `window`, phone only. Returns whether it claimed the event. */
export function onLinkContextMenu(e: MouseEvent, isPhone: boolean, open: (href: string) => void): boolean {
  if (!isPhone) return false;
  const t = e.target instanceof Element ? e.target : null;
  if (t?.closest(".image-ctx-menu")) return false;
  const anchor = t?.closest?.("a[href]") as HTMLAnchorElement | null;
  const href = anchor?.getAttribute("href") ?? "";
  if (!anchor || !COPYABLE.test(href)) {
    closeLinkMenu();
    return false;
  }
  e.preventDefault();
  e.stopPropagation();
  menu.open(pointAt(e.clientX, e.clientY), href, open);
  const el = menu.element();
  el?.classList.add("is-opening");
  el?.addEventListener("animationend", () => el.classList.remove("is-opening"), { once: true });
  return true;
}
