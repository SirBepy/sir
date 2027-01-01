// Settings > Models & effort: which account, model and effort each chat kind
// and job runs on, per payment group, as one table (docs/design/settings-redesign/).
// It is its own page beside Accounts. The phone changes a row's model and effort
// (setting-write.ts); the account, limits and the Every job strip stay on the PC.

import { html, render } from "lit-html";
import { settingsHeader } from "../../ui";
import { isRemote } from "../../../../shared/transport";
import { PAYMENT_GROUPS, takeRequestedGroupTab } from "../../../../shared/routing-rules";
import { mountWhoDoesWhat } from "./models-providers";
import { sheetTemplate, whoTemplate } from "./who-does-what";
import "./models-providers.css";

export async function renderModelsSettingsView(root: HTMLElement): Promise<() => void> {
  const remote = isRemote();
  // A link from a project's rail names a group: the page opens on it.
  const asked = takeRequestedGroupTab();
  const group = PAYMENT_GROUPS.some((g) => g.id === asked) ? asked! : PAYMENT_GROUPS[0]!.id;
  render(html`
    <div class="view view-settings-models view-settings-models-providers">
      <div class="mp-page" id="mp-page">
        ${settingsHeader("Models & effort")}
        <div class="view-body">
          <div class="view-body-inner mp-inner">${whoTemplate({ group, remote })}</div>
        </div>
      </div>
      ${sheetTemplate()}
    </div>`, root);
  const who = mountWhoDoesWhat(root, { group, remote });
  return () => who.dispose();
}
