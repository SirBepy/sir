// Settings > Models & effort: which account and model each kind of job runs on,
// per payment group (the "Who does what" cards and their role sheet). It is its
// own page beside Accounts (docs/design/settings-redesign/README.md); the one
// models table of the redesign replaces these cards in a later round.

import { html, render } from "lit-html";
import { settingsHeader } from "../../ui";
import { takeRequestedGroupTab } from "../../../../shared/routing-rules";
import { mountWhoDoesWhat } from "./models-providers";
import { sheetTemplate, whoTemplate } from "./who-does-what";
import "./models-providers.css";

export async function renderModelsSettingsView(root: HTMLElement): Promise<() => void> {
  render(html`
    <div class="view view-settings-models view-settings-models-providers">
      <div class="mp-page" id="mp-page">
        ${settingsHeader("Models & effort")}
        <div class="view-body">
          <div class="view-body-inner mp-inner">${whoTemplate()}</div>
        </div>
      </div>
      ${sheetTemplate()}
    </div>`, root);
  // A link from a project's rail names a group: the page opens on its tab.
  const who = await mountWhoDoesWhat(root, { initialGroup: takeRequestedGroupTab() });
  who.fit();
  return () => who.dispose();
}
