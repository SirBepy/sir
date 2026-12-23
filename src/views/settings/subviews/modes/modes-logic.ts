// The pure parts of Settings > Modes, apart from its DOM (modes.ts).

/** The next local occurrence of "HH:MM" after `now`, as the UTC RFC3339 string a scheduled item stores. */
export function nextFireAt(hhmm: string, now: Date = new Date()): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  const at = new Date(now);
  at.setHours(h, min, 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at.toISOString();
}

/** The project ids with `id` ticked or unticked, keeping the order and never listing one twice. */
export function withStampProject(ids: readonly string[], id: string, on: boolean): string[] {
  const rest = ids.filter((x) => x !== id);
  return on ? [...rest, id] : rest;
}
