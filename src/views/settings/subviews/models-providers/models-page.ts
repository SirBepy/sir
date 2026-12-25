// Settings > Models & effort: which account, model and effort each chat kind
// and job runs on, per payment group, as one table (docs/design/settings-redesign/).
// It is its own page beside Accounts. The phone reads it: the daemon refuses
// settings writes from the phone, so its controls are disabled there.

import { html, render } from "lit-html";
import { settingsHeader } from "../../ui";
import { isRemote } from "../../../../shared/transport";
import { PAYMENT_GROUPS, takeRequestedGroupTab } from "../../../../shared/routing-rules";
import { mountWhoDoesWhat } from "./models-providers";
import { sheetTemplate, whoTemplate } from "./who-does-what";
import "./models-providers.css";

export async function renderModelsSettingsView(root: HTMLElement): Promise<() => void> {
  const readOnly = isRemote();
  // A link from a project's rail names a group: the page opens on it.
  const asked = takeRequestedGroupTab();
  const group = PAYMENT_GROUPS.some((g) => g.id === asked) ? asked! : PAYMENT_GROUPS[0]!.id;
  render(html`
    <div class="view view-settings-models view-settings-models-providers">
      <div class="mp-page" id="mp-page">
        ${settingsHeader("Models & effort")}
        <div class="view-body">
          <div class="view-body-inner mp-inner">${whoTemplate({ group, readOnly })}</div>
        </div>
      </div>
      ${sheetTemplate()}
    </div>`, root);
  const who = mountWhoDoesWhat(root, { group, readOnly });
  return () => who.dispose();
}
