// The Chats window's queued navigation. A jump requested while the window was
// still being built (the overlay's account card on a cold start) is stashed on
// the backend as a string and drained once at boot; this maps that string onto
// the same navigation the live `navigate-to-*` events perform. When nothing was
// queued, boot lands on Jarvis (landOnJarvis).

export interface PendingNavDeps {
  /** The router's `window.navigateTo`. */
  navigateTo: (view: string) => Promise<void>;
  /** Marks an account as the dashboard's focused one; must run before the dashboard shows. */
  focusAccount: (accountId: string) => Promise<void>;
}

const ACCOUNT_PREFIX = "account:";

/** Runs one drained `take_pending_nav` value. An empty drain or a target this
 *  build does not know is dropped, since a stale stash must not strand the window. */
export async function applyPendingNav(nav: string | null | undefined, deps: PendingNavDeps): Promise<void> {
  if (!nav) return;
  if (nav === "dashboard" || nav === "settings-accounts") {
    await deps.navigateTo(nav);
  } else if (nav.startsWith(ACCOUNT_PREFIX)) {
    await deps.focusAccount(nav.slice(ACCOUNT_PREFIX.length));
    await deps.navigateTo("dashboard");
  }
}

export interface LandOnJarvisDeps {
  /** True when something already owns the pane (a chat selected or queued, another screen up). */
  paneTaken: () => boolean;
  /** Get-or-spawn Jarvis; rejects when it cannot. */
  jarvisId: () => Promise<string>;
  open: (sessionId: string) => void;
}

/** Opens Jarvis unless one of `drains` (each resolves true when it opened what was queued
 *  for this window) or anything meanwhile took the pane: a pending chat always wins.
 *  A drain that fails counts as nothing queued. True when Jarvis was opened. */
export async function landOnJarvis(drains: Promise<boolean>[], deps: LandOnJarvisDeps): Promise<boolean> {
  const queued = await Promise.all(drains.map((d) => d.catch(() => false)));
  if (queued.some(Boolean) || deps.paneTaken()) return false;
  let id: string;
  try {
    id = await deps.jarvisId();
  } catch {
    return false;
  }
  // A notification tap or a click can land while the id is on its way.
  if (deps.paneTaken()) return false;
  deps.open(id);
  return true;
}
