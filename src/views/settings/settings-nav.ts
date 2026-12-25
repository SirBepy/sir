// The desktop Settings page's left column: a search field over the section list.
// The list is the command palette's hand-kept index (settings-index.ts), so the
// sidebar, the palette and the Settings root cannot name a page differently.
// Search matches a page's title, heading and keywords, and the named rows inside
// it (SETTING_ENTRIES), so "mute" finds Notifications and says which row matched.

import { SETTINGS_PAGES, SETTING_ENTRIES, type SettingsGroup, type SettingsPage } from "../command-palette/settings-index";
import { focusSettingRow } from "../command-palette/settings-focus";
import { escapeHtml } from "../../shared/escape-html";

export interface SectionMatch {
  page: SettingsPage;
  /** Labels of the rows inside the page that matched, when the page itself did not. */
  rows: string[];
}

const GROUP_ORDER: readonly SettingsGroup[] = ["Look & sound", "Chats", "Accounts", "System"];

/** Pages that are not sections of their own but light one up in the sidebar. */
const PARENT_SECTION: Record<string, string> = {
  characters: "settings-characters",
  "character-detail": "settings-characters",
};

function words(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

function hasAll(haystack: string, want: string[]): boolean {
  const h = haystack.toLowerCase();
  return want.every((w) => h.includes(w));
}

/** The pages a query finds, in sidebar order. An empty query finds every page. */
export function matchSections(query: string, pages: readonly SettingsPage[] = SETTINGS_PAGES): SectionMatch[] {
  const want = words(query);
  if (want.length === 0) return pages.map((page) => ({ page, rows: [] }));
  const out: SectionMatch[] = [];
  for (const page of pages) {
    const self = hasAll([page.title, page.group, ...(page.keywords ?? [])].join(" "), want);
    const rows = SETTING_ENTRIES
      .filter((e) => e.route === page.route && hasAll([e.label, ...(e.keywords ?? [])].join(" "), want))
      .map((e) => e.label);
    if (self) out.push({ page, rows: [] });
    else if (rows.length > 0) out.push({ page, rows });
  }
  return out;
}

/** The section a view lights up in the sidebar: its own, its parent's, or none. */
export function sectionFor(view: string): string | null {
  if (SETTINGS_PAGES.some((p) => p.route === view)) return view;
  return PARENT_SECTION[view] ?? null;
}

export interface SettingsNav {
  /** Lights up the section `view` belongs to. */
  setActive(view: string): void;
  dispose(): void;
}

export interface SettingsNavOpts {
  pages: readonly SettingsPage[];
  go(route: string): void;
}

/** Fills `aside` with the search field and the section list, and wires both. */
export function mountSettingsNav(aside: HTMLElement, opts: SettingsNavOpts): SettingsNav {
  aside.innerHTML =
    `<label class="sp-search"><i class="ph ph-magnifying-glass" aria-hidden="true"></i>` +
    `<input type="search" class="sp-search-input" placeholder="Search settings" aria-label="Search settings" autocomplete="off" spellcheck="false"></label>` +
    `<nav class="sp-list" aria-label="Settings sections"></nav>` +
    `<p class="sp-empty" hidden>No setting matches that.</p>`;
  const input = aside.querySelector<HTMLInputElement>(".sp-search-input")!;
  const list = aside.querySelector<HTMLElement>(".sp-list")!;
  const empty = aside.querySelector<HTMLElement>(".sp-empty")!;
  let active: string | null = null;

  const paint = (): void => {
    const found = matchSections(input.value, opts.pages);
    const byGroup = new Map<SettingsGroup, SectionMatch[]>();
    for (const m of found) byGroup.set(m.page.group, [...(byGroup.get(m.page.group) ?? []), m]);
    list.innerHTML = GROUP_ORDER.filter((g) => byGroup.has(g)).map((g) =>
      `<div class="sp-group" role="group" aria-label="${escapeHtml(g)}"><div class="sp-ng">${escapeHtml(g)}</div>` +
      byGroup.get(g)!.map(({ page, rows }) =>
        `<button type="button" class="sp-ni${page.route === active ? " on" : ""}" data-go="${escapeHtml(page.route)}"` +
        `${page.route === active ? ' aria-current="page"' : ""}${rows[0] ? ` data-row="${escapeHtml(rows[0])}"` : ""}>` +
        `<i class="ph ph-${escapeHtml(page.icon)}" aria-hidden="true"></i>` +
        `<span class="sp-ni-t"><span>${escapeHtml(page.title)}</span>` +
        (rows.length ? `<small>${escapeHtml(rows.slice(0, 2).join(", "))}</small>` : "") +
        `</span></button>`).join("") +
      `</div>`).join("");
    empty.hidden = found.length > 0;
  };

  const open = (btn: HTMLElement): void => {
    const route = btn.dataset["go"]!;
    const row = btn.dataset["row"];
    opts.go(route);
    if (row) void focusSettingRow(row, aside.closest<HTMLElement>(".sp-card") ?? document.body);
  };

  const items = (): HTMLElement[] => [...list.querySelectorAll<HTMLElement>(".sp-ni")];

  const onClick = (e: MouseEvent): void => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>(".sp-ni");
    if (btn) open(btn);
  };
  const onInput = (): void => paint();
  // Enter in the field opens the first match; the arrows walk from the field into the list and back.
  const onKey = (e: KeyboardEvent): void => {
    const all = items();
    const here = all.indexOf(document.activeElement as HTMLElement);
    if (e.target === input && e.key === "Enter") {
      if (all[0]) { e.preventDefault(); open(all[0]); }
    } else if (e.key === "ArrowDown") {
      const next = e.target === input ? all[0] : all[here + 1];
      if (next) { e.preventDefault(); next.focus(); }
    } else if (e.key === "ArrowUp" && here >= 0) {
      e.preventDefault();
      (all[here - 1] ?? input).focus();
    }
  };
  list.addEventListener("click", onClick);
  input.addEventListener("input", onInput);
  aside.addEventListener("keydown", onKey);
  paint();

  return {
    setActive(view: string): void {
      active = sectionFor(view);
      for (const el of items()) {
        const on = el.dataset["go"] === active;
        el.classList.toggle("on", on);
        if (on) el.setAttribute("aria-current", "page");
        else el.removeAttribute("aria-current");
      }
      // Only a lit section out of sight scrolls the list; one in view leaves it still.
      const on = list.querySelector<HTMLElement>(".sp-ni.on");
      if (on) {
        const r = on.getBoundingClientRect();
        const box = aside.getBoundingClientRect();
        if (r.top < box.top || r.bottom > box.bottom) on.scrollIntoView({ block: "nearest" });
      }
    },
    dispose(): void {
      list.removeEventListener("click", onClick);
      input.removeEventListener("input", onInput);
      aside.removeEventListener("keydown", onKey);
    },
  };
}
