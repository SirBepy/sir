// "More options" kebab menu for the preview panel - same shared
// session-more-menu/smore-item pattern as dashboard-more-menu.ts. The
// device-size row has no shared-menu equivalent, kept as bespoke .pv-seg-btn markup.

import { createMoreMenu } from "./more-menu-base";
import type { PvFileActions } from "./preview-panel-file";

export type DeviceWidth = "desktop" | "tablet" | "phone";

// Two items left this menu in todo 692: "Show history" (the version number is
// the toggle now) and "Pop-out window" (it moved up into the rail strip, since
// it acts on the whole rail rather than on the Preview tab).
export interface PvMoreMenuDeps {
  onRefresh: () => void;
  onOpenBrowser: () => void;
  onSetDeviceWidth: (w: DeviceWidth) => void;
  getDeviceWidth: () => DeviceWidth;
  /** Absent when there is nothing to publish (no snapshot) or on the phone. */
  publish?: { label: string; icon: string; title: string; onClick: () => void };
  /** The File group (editor, folder, copy path, copy file); absent where no file applies. */
  file?: PvFileActions;
}

const FILE_ITEMS: Array<{ key: keyof PvFileActions; icon: string; label: string }> = [
  { key: "onEditor", icon: "code", label: "Open in editor" },
  { key: "onFolder", icon: "folder-open", label: "Show in folder" },
  { key: "onCopyPath", icon: "copy", label: "Copy path" },
  { key: "onCopyFile", icon: "files", label: "Copy file" },
];

const SIZES: Array<{ w: DeviceWidth; icon: string; label: string }> = [
  { w: "desktop", icon: "monitor", label: "Desktop" },
  { w: "tablet", icon: "device-tablet", label: "Tablet" },
  { w: "phone", icon: "device-mobile", label: "Phone" },
];

const pvMenu = createMoreMenu<[PvMoreMenuDeps]>({
  build: (menu, close, deps) => {
    const refreshItem = document.createElement("button");
    refreshItem.type = "button";
    refreshItem.className = "smore-item";
    refreshItem.innerHTML = `<i class="ph ph-arrow-clockwise"></i><span>Refresh</span>`;
    refreshItem.onclick = () => { close(); deps.onRefresh(); };
    menu.appendChild(refreshItem);

    const browserItem = document.createElement("button");
    browserItem.type = "button";
    browserItem.className = "smore-item";
    browserItem.innerHTML = `<i class="ph ph-arrow-square-out"></i><span>Open in browser</span>`;
    browserItem.onclick = () => { close(); deps.onOpenBrowser(); };
    menu.appendChild(browserItem);

    const publish = deps.publish;
    if (publish) {
      const publishItem = document.createElement("button");
      publishItem.type = "button";
      publishItem.className = "smore-item";
      publishItem.dataset.publish = "";
      publishItem.title = publish.title;
      publishItem.innerHTML = `<i class="ph ${publish.icon}"></i><span></span>`;
      publishItem.querySelector("span")!.textContent = publish.label;
      publishItem.onclick = () => { close(); publish.onClick(); };
      menu.appendChild(publishItem);
    }

    // The page's real file: absent on the phone and while nothing is shown.
    const file = deps.file;
    if (file) {
      const sepFile = document.createElement("div");
      sepFile.className = "smore-sep";
      menu.appendChild(sepFile);
      for (const f of FILE_ITEMS) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "smore-item";
        item.dataset.file = f.key;
        item.innerHTML = `<i class="ph ph-${f.icon}"></i><span>${f.label}</span>`;
        item.onclick = () => { close(); file[f.key](); };
        menu.appendChild(item);
      }
    }

    const sep1 = document.createElement("div");
    sep1.className = "smore-sep";
    menu.appendChild(sep1);

    const sizeLabel = document.createElement("span");
    sizeLabel.className = "smore-section-label";
    sizeLabel.textContent = "Toggle size";
    menu.appendChild(sizeLabel);

    const curWidth = deps.getDeviceWidth();
    for (const s of SIZES) {
      const segBtn = document.createElement("button");
      segBtn.type = "button";
      segBtn.className = "pv-seg-btn" + (curWidth === s.w ? " on" : "");
      segBtn.dataset.w = s.w;
      segBtn.innerHTML = `<i class="ph ph-${s.icon}"></i>${s.label}`;
      segBtn.onclick = () => { close(); deps.onSetDeviceWidth(s.w); };
      menu.appendChild(segBtn);
    }
  },
});

export function closePvMoreMenu(): void {
  pvMenu.close();
}

/** Toggle the menu open/closed for the given trigger button. */
export function togglePvMoreMenu(btn: HTMLButtonElement, deps: PvMoreMenuDeps): void {
  pvMenu.toggle(btn, deps);
}
