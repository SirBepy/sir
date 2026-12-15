// <cc-select>: the app's dropdown. A light-DOM element that reads its child <option> and
// <optgroup> elements like a native <select>, so a call site changes its tag and little
// else: `.value` reads and sets the pick (setting it fires nothing), and a pick the user
// makes fires one bubbling `change` on the element. It draws a trigger button; the list
// is a body-appended popover as wide as the trigger (176 px at least), anchored under it (above when there
// is no room) on a desktop, and the shared bottom sheet
// on a phone (a popover there is left mid-screen when the keyboard closes under it).
// A list of more than SEARCH_OVER rows gets a search box; shorter ones jump by typing.
//
// Attributes: `quiet` (no box at rest, for a control that sits in a heading),
// `disabled`, `aria-label`. Child options carry `value`, `disabled`, `selected`.

import { openAnchoredPopover, type AnchoredPopoverHandle } from "../chat/anchored-popover";
import { registerOverlayBack } from "../back-button";
import { isMobileViewport } from "../mobile-viewport";
import { escapeHtml } from "../escape-html";
import { createSheetShell, type SheetShell } from "../../views/sessions/more-sheet/sheet-shell";
import "./cc-select.css";

/** A list longer than this gets a search box. */
export const SEARCH_OVER = 10;
/** Narrowest desktop list: a version with its day ("v0.2.171 · Dec 14", bold, plus the check column) fits whole. */
const LIST_MIN_W = 176;
const TYPE_RESET_MS = 700;
const LEAVE_MS = 120;

interface OptionEntry {
  kind: "option";
  index: number;
  value: string;
  label: string;
  disabled: boolean;
  /** Label of the optgroup it sits in, or null. */
  group: string | null;
}
interface GroupEntry { kind: "group"; label: string }
type Entry = OptionEntry | GroupEntry;

/** The one open list, so opening another (or a redraw) closes it. */
let current: { owner: CcSelect; close: () => void } | null = null;

// A module that imports this for its markup also loads in node unit tests, which have no DOM.
const ElementBase: typeof HTMLElement = typeof HTMLElement === "undefined" ? (class {} as unknown as typeof HTMLElement) : HTMLElement;

export class CcSelect extends ElementBase {
  static observedAttributes = ["disabled", "aria-label"];

  #value = "";
  #trigger: HTMLButtonElement | null = null;
  #watch: MutationObserver | null = null;
  #closeList: (() => void) | null = null;
  /** True once a value was set or picked, so a first connect does not overwrite it with the default. */
  #touched = false;

  connectedCallback(): void {
    const first = !this.#trigger;
    if (first) {
      const t = document.createElement("button");
      t.type = "button";
      t.className = "ccs-trigger";
      t.setAttribute("aria-haspopup", "listbox");
      t.setAttribute("aria-expanded", "false");
      t.innerHTML = `<span class="ccs-value"></span><i class="ph ph-caret-down ccs-caret" aria-hidden="true"></i>`;
      t.addEventListener("click", () => this.#toggle());
      t.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        if (!this.#closeList) this.#open();
      });
      this.prepend(t);
      this.#trigger = t;
    }
    // Moving the element keeps its pick; only the first connect reads the markup's own choice.
    if (first && !this.#touched) this.#value = this.#initialValue();
    this.#sync();
    this.#watch = new MutationObserver((records) => {
      // Redrawing the trigger's own label is not an options change (it would loop).
      if (records.every((r) => this.#trigger?.contains(r.target))) return;
      this.#sync();
    });
    this.#watch.observe(this, { childList: true, subtree: true, characterData: true });
  }

  disconnectedCallback(): void {
    this.#watch?.disconnect();
    this.#watch = null;
    // A redraw that replaced this element must not leave its list hanging.
    this.#closeList?.();
  }

  attributeChangedCallback(): void {
    this.#sync();
  }

  get value(): string {
    return this.#value;
  }

  /** Like a native select's setter: no `change` event, and an unknown value selects nothing. */
  set value(v: string) {
    this.#touched = true;
    this.#value = this.#options().some((o) => o.value === v) ? v : "";
    this.#sync();
  }

  get disabled(): boolean {
    return this.hasAttribute("disabled");
  }

  set disabled(on: boolean) {
    this.toggleAttribute("disabled", on);
  }

  override focus(opts?: FocusOptions): void {
    this.#trigger?.focus(opts);
  }

  /** Every option and optgroup header in document order. */
  #entries(): Entry[] {
    const out: Entry[] = [];
    let index = 0;
    const add = (o: HTMLOptionElement, group: string | null): void => {
      out.push({ kind: "option", index: index++, value: o.value, label: (o.label || o.textContent || "").trim(), disabled: o.disabled || (o.parentElement as HTMLOptGroupElement | null)?.disabled === true, group });
    };
    for (const child of Array.from(this.children)) {
      if (child instanceof HTMLOptGroupElement) {
        const label = child.label || "";
        out.push({ kind: "group", label });
        for (const o of Array.from(child.children)) if (o instanceof HTMLOptionElement) add(o, label);
      } else if (child instanceof HTMLOptionElement) add(child, null);
    }
    return out;
  }

  #options(): OptionEntry[] {
    return this.#entries().filter((e): e is OptionEntry => e.kind === "option");
  }

  /** The option marked `selected`, else the first one, as a native select starts. */
  #initialValue(): string {
    const marked = this.querySelector<HTMLOptionElement>("option[selected]");
    return marked ? marked.value : this.#options()[0]?.value ?? "";
  }

  #sync(): void {
    const t = this.#trigger;
    if (!t) return;
    // A caller that refills the list with innerHTML wipes the trigger along with the old options.
    if (t.parentElement !== this) this.prepend(t);
    const opts = this.#options();
    // An untouched "" is not a pick yet: options that arrive after connect (a list filled by code)
    // take the marked or first one, as a native select does.
    if (!opts.some((o) => o.value === this.#value) && (this.#value !== "" || !this.#touched)) this.#value = this.#initialValue();
    const picked = opts.find((o) => o.value === this.#value);
    t.querySelector(".ccs-value")!.textContent = picked?.label ?? "";
    t.disabled = this.disabled;
    const label = this.getAttribute("aria-label");
    if (label) t.setAttribute("aria-label", label); else t.removeAttribute("aria-label");
  }

  #toggle(): void {
    if (this.#closeList) this.#closeList(); else this.#open();
  }

  #commit(entry: OptionEntry): void {
    const changed = entry.value !== this.#value;
    this.#touched = true;
    this.#value = entry.value;
    this.#sync();
    if (changed) this.dispatchEvent(new Event("change", { bubbles: true }));
  }

  #open(): void {
    const trigger = this.#trigger;
    if (!trigger || this.disabled) return;
    current?.close();
    const entries = this.#entries();
    const options = entries.filter((e): e is OptionEntry => e.kind === "option");
    if (options.length === 0) return;
    const searchable = options.length > SEARCH_OVER;
    const phone = isMobileViewport();
    const label = this.getAttribute("aria-label") ?? "Choose";

    const body = document.createElement("div");
    body.className = "ccs-body";
    body.innerHTML =
      (searchable
        ? `<div class="ccs-search"><i class="ph ph-magnifying-glass" aria-hidden="true"></i><input type="text" class="ccs-search-input" role="combobox" aria-expanded="true" aria-controls="ccs-list" aria-autocomplete="list" aria-label="Search ${escapeHtml(label)}" placeholder="Search" autocomplete="off" spellcheck="false"></div>`
        : "") +
      `<div class="ccs-list" id="ccs-list" role="listbox" aria-label="${escapeHtml(label)}" tabindex="-1"></div>`;
    const list = body.querySelector<HTMLElement>(".ccs-list")!;
    const input = body.querySelector<HTMLInputElement>(".ccs-search-input");
    // The element that holds the active row for assistive tech: the search box when there is one, else the list.
    const keyTarget: HTMLElement = input ?? list;

    let query = "";
    let active = options.findIndex((o) => o.value === this.#value && !o.disabled);
    if (active < 0) active = options.findIndex((o) => !o.disabled);
    let typed = "";
    let typedTimer: ReturnType<typeof setTimeout> | undefined;
    const rowClass = phone ? "ccs-row msheet-row" : "ccs-row";

    const visible = (): Set<number> => {
      const q = query.trim().toLowerCase();
      return new Set(options.filter((o) => !q || o.label.toLowerCase().includes(q)).map((o) => o.index));
    };

    const paint = (): void => {
      const show = visible();
      const rows: string[] = [];
      let pendingGroup: GroupEntry | null = null;
      for (const e of entries) {
        if (e.kind === "group") { pendingGroup = e; continue; }
        if (!show.has(e.index)) continue;
        if (pendingGroup) {
          rows.push(`<div class="ccs-group" role="presentation">${escapeHtml(pendingGroup.label)}</div>`);
          pendingGroup = null;
        }
        const picked = e.value === this.#value;
        const cls = `${rowClass}${picked ? " is-picked" : ""}${e.disabled ? " is-disabled" : ""}${e.index === active ? " is-active" : ""}`;
        rows.push(
          `<div class="${cls}" role="option" id="ccs-opt-${e.index}" data-i="${e.index}" aria-selected="${picked}"${e.disabled ? ` aria-disabled="true"` : ""}><span class="ccs-row-label" title="${escapeHtml(e.label)}">${escapeHtml(e.label)}</span><i class="ph ph-check ccs-check" aria-hidden="true"></i></div>`,
        );
      }
      list.innerHTML = rows.length ? rows.join("") : `<div class="ccs-empty">No matches</div>`;
      if (active >= 0 && show.has(active)) keyTarget.setAttribute("aria-activedescendant", `ccs-opt-${active}`);
      else keyTarget.removeAttribute("aria-activedescendant");
    };

    const rowOf = (i: number): HTMLElement | null => list.querySelector<HTMLElement>(`[data-i="${i}"]`);
    const reveal = (block: ScrollLogicalPosition): void => {
      rowOf(active)?.scrollIntoView?.({ block });
    };
    const setActive = (i: number, block: ScrollLogicalPosition = "nearest"): void => {
      if (i === active || i < 0) return;
      rowOf(active)?.classList.remove("is-active");
      active = i;
      const row = rowOf(i);
      row?.classList.add("is-active");
      keyTarget.setAttribute("aria-activedescendant", `ccs-opt-${i}`);
      row?.scrollIntoView?.({ block });
    };
    /** Enabled, visible option indexes in order. */
    const reachable = (): number[] => {
      const show = visible();
      return options.filter((o) => show.has(o.index) && !o.disabled).map((o) => o.index);
    };
    const step = (delta: number): void => {
      const r = reachable();
      if (r.length === 0) return;
      const at = r.indexOf(active);
      setActive(r[at < 0 ? (delta > 0 ? 0 : r.length - 1) : (at + delta + r.length) % r.length]!);
    };
    const pickActive = (): void => {
      const o = options[active];
      if (o && !o.disabled && visible().has(o.index)) pick(o);
    };

    const onKey = (e: KeyboardEvent): void => {
      // A key that belongs to an input method (an Enter that confirms a candidate) is not ours.
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === "Escape") {
        // Only the list closes: the same press must not fold the panel or close the card the trigger sits in.
        // Immediate, so another document-level capture listener added after this one never sees it either.
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      const fromList = body.contains(e.target as Node) || (e.target as Node) === document.body;
      if (!fromList) return;
      switch (e.key) {
        case "ArrowDown": e.preventDefault(); step(1); return;
        case "ArrowUp": e.preventDefault(); step(-1); return;
        case "Home":
        case "End": {
          // In the search box Home and End move the caret, until there is nothing typed to move through.
          if (input && input.value) return;
          e.preventDefault();
          const r = reachable();
          const to = e.key === "Home" ? r[0] : r[r.length - 1];
          if (to !== undefined) setActive(to);
          return;
        }
        case "Enter": e.preventDefault(); pickActive(); return;
        case "Tab": close(); return;
      }
      // Type-to-jump on a list with no search box.
      if (!input && e.key.length === 1 && e.key !== " ") {
        typed += e.key.toLowerCase();
        clearTimeout(typedTimer);
        typedTimer = setTimeout(() => { typed = ""; }, TYPE_RESET_MS);
        const r = reachable();
        const from = Math.max(0, r.indexOf(active));
        // A repeated letter steps to the next row that starts with it; a longer word narrows in place.
        const same = typed.length > 1 && [...typed].every((c) => c === typed[0]);
        const needle = same ? typed[0]! : typed;
        const order = same ? [...r.slice(from + 1), ...r.slice(0, from + 1)] : [...r.slice(from), ...r.slice(0, from)];
        const hit = order.find((i) => options[i]!.label.toLowerCase().startsWith(needle));
        if (hit !== undefined) { e.preventDefault(); setActive(hit); }
      } else if (!input && e.key === " ") {
        e.preventDefault();
        if (typed) typed += " "; else pickActive();
      }
    };

    input?.addEventListener("input", () => {
      query = input.value;
      const r = reachable();
      // Land on the picked row when it survived the filter, else on the first match.
      active = r.includes(active) ? active : r[0] ?? -1;
      paint();
      reveal("nearest");
    });

    list.addEventListener("click", (e) => {
      const row = (e.target as Element).closest<HTMLElement>("[data-i]");
      if (!row) return;
      // A row's click must not count as an outside click for a panel the trigger sits in.
      e.stopPropagation();
      const o = options[Number(row.dataset.i)];
      if (o && !o.disabled) pick(o);
    });
    list.addEventListener("pointermove", (e) => {
      const row = (e.target as Element).closest<HTMLElement>("[data-i]");
      const o = row ? options[Number(row.dataset.i)] : undefined;
      if (o && !o.disabled) setActive(o.index);
    });
    // A focused list or search box that loses focus to nowhere takes the keys back.
    list.addEventListener("mousedown", (e) => { if (input) { e.preventDefault(); input.focus(); } });

    let finished = false;
    const finish = (): void => {
      if (finished) return;
      finished = true;
      clearTimeout(typedTimer);
      document.removeEventListener("keydown", onKey, true);
      trigger.setAttribute("aria-expanded", "false");
      this.#closeList = null;
      if (current?.owner === this) current = null;
    };
    const pick = (o: OptionEntry): void => {
      close();
      this.#commit(o);
    };

    let close: () => void;
    paint();
    if (phone) {
      (document.activeElement as HTMLElement | null)?.blur?.();
      let shell: SheetShell;
      const unregisterBack = registerOverlayBack(() => { shell.settle(false); return true; });
      shell = createSheetShell({
        label,
        // Every way out (a pick, the backdrop, a drag, Back) passes here, so focus returns to the trigger here.
        onShutting: () => { unregisterBack(); finish(); trigger.focus({ preventScroll: true }); },
        holdsBackdrop: () => false,
      });
      // Over a settings modal or a question card, like the message box's own sheet.
      shell.root.classList.add("ccs-sheet");
      shell.panel.appendChild(body);
      document.addEventListener("keydown", onKey, true);
      // The list, not the search box: focusing a text box would raise the keyboard over the sheet.
      list.focus({ preventScroll: true });
      shell.settle(true);
      close = () => shell.settle(false);
      // Gone with its element, or replaced by another list: no motion to wait for.
      const teardown = (): void => { unregisterBack(); finish(); shell.destroy(); };
      this.#closeList = teardown;
      current = { owner: this, close: teardown };
      reveal("center");
    } else {
      const pop = document.createElement("div");
      pop.className = "ccs-pop";
      pop.appendChild(body);
      document.body.appendChild(pop);
      let handle: AnchoredPopoverHandle;
      const place = (): void => {
        // Exactly the trigger's width, so the list can never be wider than the box it hangs from (a
        // long label truncates instead); only a trigger wider than the window is cut to it.
        const r = trigger.getBoundingClientRect();
        // A boxed trigger is never under LIST_MIN_W, but a quiet one can shrink to its label, and a list
        // of "v..." rows cannot be read or searched.
        const width = Math.min(Math.max(r.width, LIST_MIN_W), window.innerWidth - 16);
        pop.style.width = `${width}px`;
        // Below the trigger whenever the whole list fits there; the shared popover prefers above, which
        // would open a mid-screen list upward. It flips (and caps the height) only when below is short.
        const natural = pop.offsetHeight;
        if (window.innerHeight - r.bottom >= natural + 14) {
          pop.style.top = `${r.bottom + 6}px`;
          pop.style.bottom = "";
        } else {
          handle.reposition();
        }
        // Hangs from the trigger's left edge, not its right as the shared popover would.
        pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - width - 8))}px`;
      };
      handle = openAnchoredPopover({
        anchor: trigger,
        el: pop,
        onClose: () => {
          finish();
          // Leaves the way it came, quicker; the node goes once the fade is done.
          pop.classList.remove("is-open");
          pop.classList.add("is-leaving");
          setTimeout(() => pop.remove(), LEAVE_MS);
        },
      });
      place();
      document.addEventListener("keydown", onKey, true);
      requestAnimationFrame(() => pop.classList.add("is-open"));
      close = () => { handle.close(); trigger.focus({ preventScroll: true }); };
      this.#closeList = () => handle.close();
      current = { owner: this, close: () => handle.close() };
      reveal("center");
      keyTarget.focus({ preventScroll: true });
    }
    trigger.setAttribute("aria-expanded", "true");
  }
}

if (typeof customElements !== "undefined" && !customElements.get("cc-select")) {
  customElements.define("cc-select", CcSelect);
}
