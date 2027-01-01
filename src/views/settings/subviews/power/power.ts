import { html, render } from "lit-html";
import { saveSettings } from "../../../../shared/settings-save";
import { getSettings } from "../../../../shared/state";
import { isRemote } from "../../../../shared/transport";
import { settingsHeader, toggleRow } from "../../ui";
import { readNightly, wireNightly, nightlySection } from "./nightly";

// Gaming mode is switched from the Modes page ("Mode now"), the mode popup and the tray, not here.
export async function renderPowerView(root: HTMLElement): Promise<() => void> {
  const nightly = readNightly(getSettings());
  const autostart = !!getSettings().autostart;

  render(template(autostart, nightly), root);

  const launchAtLogin = root.querySelector<HTMLInputElement>("#launchAtLogin");
  if (launchAtLogin) launchAtLogin.addEventListener("change", saveSettings);
  wireNightly(root);

  return () => {};
}

function template(autostart: boolean, nightly: ReturnType<typeof readNightly>) {
  return html`
    <div class="view view-settings-power">
      ${settingsHeader("Power & startup")}
      <div class="view-body">

        ${isRemote() ? "" : html`
        <div class="kit-section">
          <div class="kit-section-title">Startup</div>
          ${toggleRow({ label: "Launch at login", inputId: "launchAtLogin", checked: autostart })}
        </div>
        `}

        ${isRemote() || !navigator.userAgent.includes("Windows") ? "" : nightlySection(nightly)}

      </div>
    </div>
  `;
}
