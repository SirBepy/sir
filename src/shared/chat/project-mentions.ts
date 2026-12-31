// "#project" in Jarvis's message box: which projects a message names, and how the picker ranks them.
// Pure on purpose: the popup provider, the send path and the tests all read it.

export interface ProjectChoice {
  name: string;
  path: string;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** What the picker inserts for `p`: the name, so the line reads as a sentence. */
export function mentionText(p: ProjectChoice): string {
  return `#${p.name}`;
}

/** Projects whose name starts with `q` first, then names that contain it, then paths that do; an
 *  empty `q` lists them all in the given order. Case-insensitive, ties keep the given order. */
export function matchProjects(projects: readonly ProjectChoice[], q: string): ProjectChoice[] {
  const ql = q.toLowerCase();
  if (!ql) return [...projects];
  const tier = (p: ProjectChoice): number => {
    const name = p.name.toLowerCase();
    if (name.startsWith(ql)) return 0;
    if (name.includes(ql)) return 1;
    return p.path.toLowerCase().includes(ql) ? 2 : 3;
  };
  return projects
    .map((p, i) => ({ p, i, t: tier(p) }))
    .filter((x) => x.t < 3)
    .sort((a, b) => a.t - b.t || a.i - b.i)
    .map((x) => x.p);
}

/** Projects `text` names with `#name`, in the order they first appear. A name ends at a space,
 *  punctuation or the end, so "#sir" never counts for a project called "sir_rodge". */
export function mentionedProjects(text: string, projects: readonly ProjectChoice[]): ProjectChoice[] {
  const hits: Array<{ p: ProjectChoice; at: number }> = [];
  for (const p of projects) {
    if (!p.name) continue;
    const m = new RegExp(`(^|\\s)#${escapeRe(p.name)}(?![\\w-])`, "i").exec(text);
    if (m) hits.push({ p, at: m.index + (m[1]?.length ?? 0) });
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.p);
}
