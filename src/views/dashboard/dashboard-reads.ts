// What the dashboard reads from the daemon on every refresh. Lives apart from dashboard.ts so the
// phone's prefetch can warm the same cache entry without pulling the dashboard's chunk in.

import { api } from "../../shared/api";
import type { Account, AuthState, UsageRecord } from "../../shared/api";

export interface DashReads {
  accounts: Account[];
  usageMap: Record<string, UsageRecord>;
  authStateMap: Record<string, AuthState>;
}

/** The view-cache key the dashboard and the prefetch share. */
export const DASH_DATA_KEY = "dashboard:reads";

/** The api reads answer `[]` or `{}` on a failed call instead of throwing, so an account-less answer is not trusted
 *  enough to cache: it would pin an empty dashboard for the cache's whole life. */
export const keepDashReads = (r: DashReads): boolean => r.accounts.length > 0;

/** `background` marks the three reads as nobody waiting on them, so a slow one never raises the
 *  "Waiting for your PC" strip (the prefetch's reads). */
export function readDashboard(background = false): Promise<DashReads> {
  const opts = background ? { background: true } : undefined;
  return Promise.all([api.listAccounts(opts), api.getUsageMap(opts), api.getAuthStateMap(opts)])
    .then(([accounts, usageMap, authStateMap]) => ({ accounts, usageMap, authStateMap }));
}
