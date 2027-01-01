// Each chat's window layout (Joe, 2026-10-01): leave a chat with Todos
// parked top-right and Preview docked, come back, and it is all still there,
// across chat switches and app restarts. A layout stored while Drafts or
// Joe's own Todos were panels still loads: the kit's normalize drops the tab
// it no longer knows.

import { loadOpen as loadPreviewOpen } from "../rail-panel";
import {
  isShowing, newWindowId, openPanel, windowOf, type PaneLayout, type Placement,
} from "../../../../vendor/tauri_kit/frontend/pane-windows/layout";
import { createLayoutStore } from "../../../../vendor/tauri_kit/frontend/pane-windows/memory";
import type { PanelKey } from "./panels";

/** Where a panel starts before it has ever been moved in this chat (Joe,
 *  2026-10-19): every panel defaults to a full-height dock on the
 *  right - nothing auto-opens, this only decides where a panel lands once the user opens it
 *  themselves. Each panel gets its own window rather than sharing the old
 *  single "main" tab strip, so these placements don't collide. Once a panel
 *  is dragged anywhere (including back to centre), the stored layout below
 *  wins and this never runs again for that chat. */
const FRESH_PLACEMENT: Record<PanelKey, Placement> = {
  backlog: { kind: "dock", side: "right" },
  preview: { kind: "dock", side: "right" },
};

function freshLayout(panels: readonly PanelKey[]): PaneLayout<PanelKey> {
  return {
    windows: panels.map((p) => ({
      id: newWindowId(),
      tabs: [p],
      active: p,
      placement: FRESH_PLACEMENT[p],
      open: false,
    })),
    dockShare: { left: null, right: null },
  };
}

/** Oldest chats fall off first past 60; one untouched that long is not coming back. */
const store = createLayoutStore<PanelKey>({ key: "cc.paneWindows.chats", max: 60 });
/** This chat's layout, repaired against the panels this pane can host.
 *  Preview's open flag (`cc_preview_panel_open:<id>`) wins over the stored
 *  layout: the pop-out window and a background chat's push both write that
 *  flag without touching the layout. */
export function recallLayout(sessionId: string, panels: readonly PanelKey[]): PaneLayout<PanelKey> {
  const hit = store.recall(sessionId, panels);
  if (hit) return reconcilePreview(hit, sessionId);
  return reconcilePreview(freshLayout(panels), sessionId);
}

function reconcilePreview(layout: PaneLayout<PanelKey>, sessionId: string): PaneLayout<PanelKey> {
  const pv = windowOf(layout, "preview");
  if (!pv) return layout;
  const want = loadPreviewOpen(sessionId);
  if (want && !isShowing(layout, "preview")) {
    // A shared window left on another tab keeps it; the manager dots Preview's tab.
    return pv.open ? layout : openPanel(layout, "preview");
  }
  // Closed elsewhere: only a window Preview has to itself closes with it.
  if (!want && pv.open && pv.tabs.length === 1) pv.open = false;
  return layout;
}

export function rememberLayout(sessionId: string, layout: PaneLayout<PanelKey>): void {
  store.remember(sessionId, layout);
}
