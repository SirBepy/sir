import { html, type TemplateResult } from "lit-html";
import { getSettings } from "../../../../shared/state";
import { updateSettings } from "../../../../shared/settings-update";
import { isRemote } from "../../../../shared/transport";
import { toggleRow } from "../../ui";

/** Settings key of the offload switch; the daemon reads the same key (`subchats::remote::offload`). Off until set. */
export const OFFLOAD_KEY = "offloadReadOnlySubs";

/** Sits with the paired machines it sends subs to. PC only: a phone has no machines to offload to and cannot write this key. */
export function offloadSectionTemplate(): TemplateResult | string {
  if (isRemote()) return "";
  return html`
    <div class="kit-section">
      <div class="kit-section-title">Offload</div>
      ${toggleRow({
        label: "Offload research and test subs",
        inputId: "chatDefaultsOffload",
        checked: false,
        tooltip: "A read-only sub the main chat marks as research or test starts on a paired machine that is awake and has 15 GB free, so it spares this PC's memory. Research runs in an empty folder. A test runs in a throwaway copy of the project that is deleted when it finishes; projects with Rust, submodules or git filters stay here. Every other sub runs here. Off until you turn it on.",
      })}
    </div>
  `;
}

/** Shows the stored value and writes the key back on a change, keeping the rest of the settings. */
export function wireOffload(root: HTMLElement): void {
  const box = root.querySelector<HTMLInputElement>("#chatDefaultsOffload");
  if (!box) return;
  box.checked = getSettings()[OFFLOAD_KEY] === true;
  box.addEventListener("change", () => {
    const checked = box.checked;
    void updateSettings((fresh) => ({ ...fresh, [OFFLOAD_KEY]: checked }))
      .catch((err) => console.error("[remote-access] saving the offload switch failed", err));
  });
}
