// The Projects card's behaviour for the clickable preview (plain JS, no app runtime). The build wires the same
// rules through the app's own PopoverShell (statusbar-popover-shell.ts): one panel at a time, beside the card at the
// row's height; outside click and Escape close it; the row or chip that opened it toggles it. The toast stands in
// for navigation the preview cannot do.
(() => {
  let open = null;
  const card = () => document.querySelector("#session-pane .jv-projects");
  const close = () => {
    if (!open) return;
    open.pop.hidden = true;
    open.btn.setAttribute("aria-expanded", "false");
    open.row.classList.remove("is-popped");
    open = null;
  };
  let toastTimer = 0;
  const toast = (text) => {
    if (!text) return;
    let el = document.querySelector(".jpc-toast");
    if (!el) { el = document.createElement("div"); el.className = "jpc-toast"; document.body.appendChild(el); }
    el.textContent = `In the app: ${text}`;
    el.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("is-on"), 1800);
  };
  // Beside the card on the side with room (the left when the card sits at the window's right edge), top at the row.
  const placeBeside = (pop, row) => {
    pop.hidden = false;
    const c = card().getBoundingClientRect(), r = row.getBoundingClientRect(), p = pop.getBoundingClientRect();
    const x = c.right + 8 + p.width <= innerWidth - 8 ? c.right + 8 : c.left - p.width - 8;
    pop.style.left = `${Math.max(8, x)}px`;
    pop.style.top = `${Math.max(8, Math.min(r.top - 6, innerHeight - p.height - 8))}px`;
  };

  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!(t instanceof Element)) return;
    if (t.closest(".jpc-pop")) {
      const hit = t.closest("[data-say]");
      if (hit) { close(); toast(hit.dataset.say); return; }
      // Inside the Plan card a click does what it does on the Plan card; the preview can only say so.
      const act = t.closest("[data-act]")?.dataset.act;
      const SAY = { "pf-feat": "opens this job's chat", "pf-chat": "opens this chat", "pf-fold": "lists this job's chats" };
      if (SAY[act]) { close(); toast(SAY[act]); }
      return;
    }
    // A chip opens its own panel; a click anywhere else on the row opens the project's Plan card, and the row stays
    // selected (its todos chip stays shown) while it is open.
    const btn = t.closest(".jpc-chip") ?? t.closest(".jpc-row:not(.is-skel)");
    if (btn) {
      e.stopPropagation();
      const row = btn.closest(".jpc-row");
      const pop = document.querySelector(`.jpc-pop[data-for="${row.dataset.key}:${btn.dataset.pop}"]`);
      if (!pop) return;
      if (open && open.pop === pop) { close(); return; }
      close();
      placeBeside(pop, row);
      btn.setAttribute("aria-expanded", "true");
      row.classList.add("is-popped");
      open = { pop, btn, row, at: performance.now() };
      return;
    }
    close();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { const btn = open?.btn; close(); btn?.focus(); return; }
    if ((e.key === "Enter" || e.key === " ") && e.target instanceof Element && e.target.matches(".jpc-row")) { e.preventDefault(); e.target.click(); }
  });
  addEventListener("resize", close);
  // Scrolling the card or the page moves the row away, so the panel goes; a scroll inside the panel stays, and so
  // does the browser's own scroll-into-view right after the click that opened it.
  document.addEventListener("scroll", (e) => {
    if (!open || (e.target instanceof Element && e.target.closest(".jpc-pop"))) return;
    if (performance.now() - open.at < 400) return;
    close();
  }, true);
})();
