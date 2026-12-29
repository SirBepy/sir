// Jarvis is the home inside the Chats view on desktop and phone alike: get-or-spawn
// the singleton (`ensure_jarvis_session`, a Tauri command on desktop and the
// daemon's HTTP route on the phone, same reply) and select it there. The chat
// list still hides its row (`isJarvisOrWorker`).

import { invoke } from "../../shared/ipc";
import { getActiveView } from "../../shared/navigation";
import { showToast } from "../../shared/toast";
import { landOnJarvis } from "../../boot/pending-nav";
import { hasQueuedOpen, selectInChats } from "./session-controls";
import { leaveProjectPage } from "./project-page";
import { state } from "./state";

async function fetchJarvisId(): Promise<string> {
  const reply = await invoke<{ session_id?: string } | null>("ensure_jarvis_session");
  if (!reply?.session_id) throw new Error("no Jarvis session id in the reply");
  return reply.session_id;
}

/** Jarvis's session id for a click. A failure toasts: it is most commonly NoDefault
 *  (no default account with 2+ registered), and a silent one reads as a dead button. */
async function jarvisId(): Promise<string> {
  try {
    return await fetchJarvisId();
  } catch (err) {
    showToast(`Couldn't open Jarvis: ${err instanceof Error ? err.message : String(err)}`);
    throw err;
  }
}

export async function openJarvis(): Promise<void> {
  const id = await jarvisId();
  // Jarvis is the home: opening it from the menu or the tray leaves a project's page.
  leaveProjectPage();
  selectInChats(id);
}

/** Something already owns the Chats pane, or another screen is up: boot must not take it. */
function paneTaken(): boolean {
  return state.selectedId !== null || state.pendingNewSession !== null || state.dashboardOpen
    || hasQueuedOpen() || getActiveView() !== "sessions";
}

// A cold start can build the Chats window before the daemon link is up, and the
// desktop command answers this until it is; nothing else re-runs the landing.
const NOT_CONNECTED = "daemon client not connected";
const RETRY_MS = [250, 500, 1000, 2000, 2000, 2000, 2000];

/** Boot lands on Jarvis once `drains` (the window's queued opens) say nothing waits.
 *  A cold start restores no last chat (`loadLastSelectedSession`), so nothing paints first.
 *  A failure here only logs: nobody clicked, and the Chats view stays usable without it. */
export async function bootOntoJarvis(drains: Promise<boolean>[], wait = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<void> {
  const quietId = async (): Promise<string> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fetchJarvisId();
      } catch (err) {
        const delay = String(err instanceof Error ? err.message : err).includes(NOT_CONNECTED) ? RETRY_MS[attempt] : undefined;
        if (delay === undefined || paneTaken()) {
          console.warn("[jarvis] boot did not land on Jarvis", err);
          throw err;
        }
        await wait(delay);
      }
    }
  };
  await landOnJarvis(drains, { paneTaken, jarvisId: quietId, open: selectInChats });
}
