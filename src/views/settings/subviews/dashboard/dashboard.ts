import { showToast } from "../../../../shared/toast";
import { html, render } from "lit-html";
import { getSettings } from "../../../../shared/state";
import { writeSetting } from "../../../../shared/setting-write";
import { settingsHeader, toggleRow } from "../../ui";
import { CHAT_VIEW_CHANGED, SECTIONS_KEY, readSections } from "../../../sessions/chat-dashboard/chat-view-pref";
import { SECTION_DEFAULTS, sectionOn } from "../../../../shared/chat/dashboard/dashboard-model";

interface CardRow { id: string; label: string; tooltip: string }

/** Cards in a chat's own dashboard. The Feed and the Plan always draw, so they have no switch. */
const CHAT_CARDS: readonly CardRow[] = [
  { id: "links", label: "Attachments", tooltip: "One card with tabs: the links the chat produced and the files it touched, with the Bigger plan, Decided and Project memory buttons. Switch it off and the Previews and Images tabs go with it." },
  { id: "preview", label: "Previews tab", tooltip: "A Previews tab in the Attachments card: a live miniature of each preview the chat made, opening the preview panel." },
  { id: "images", label: "Images tab", tooltip: "An Images tab in the Attachments card: the images the chat produced or was sent, opening the same gallery as the Messages view." },
  { id: "tests", label: "Tests", tooltip: "Live pass and fail counts, with the failing tests' names, for a test run started through scripts/test-progress.mjs. Only shows once a run reported." },
  { id: "changes", label: "Changes", tooltip: "The files the chat edited since your last message. Off unless you turn it on." },
];

/** Cards on a project's own page. */
const PROJECT_CARDS: readonly CardRow[] = [
  { id: "todos", label: "Todos chart", tooltip: "How many todos are open and claimed, with a chart of how many were created, done and left per day. Only shows for a project with a .claude/todos folder." },
  { id: "previews", label: "Previews", tooltip: "A live miniature of each page the project's chats pushed, newest first, opening the preview panel. Only shows for a project with a preview." },
  { id: "ship", label: "Ship", tooltip: "Each repo's branch and what it has not shipped (unpushed commits, changed files, behind), with the newest commit of a single repo under it. Only shows for a project with git state." },
  { id: "due", label: "Due", tooltip: "The todos with a due date as five day counts and a pill for the missed, with a button that starts a chat to do everything owed now. Only shows while something is due soon or missed." },
  { id: "nextUp", label: "Next up", tooltip: "The first items of the project's PLAN.md, then its scheduled prompts. Only shows for a project with a plan or a scheduled item." },
  { id: "running", label: "Running", tooltip: "The dev servers listening on a port in the project's folder, each opening its page. Only shows while one runs." },
  { id: "cards", label: "Chat-made cards", tooltip: "The cards chats made for the project (stats, lists or their own HTML), each its own card that refreshes itself when stale. Only shows for a project with an enabled card." },
];

function group(title: string, cards: readonly CardRow[], sections: Record<string, boolean>) {
  return html`
    <div class="kit-section">
      <div class="kit-section-title">${title}</div>
      ${cards.map((c) => toggleRow({ label: c.label, inputId: `chatDefaultsSection-${c.id}`, checked: sectionOn(sections, c.id), tooltip: c.tooltip }))}
    </div>
  `;
}

export async function renderDashboardSettingsView(root: HTMLElement): Promise<() => void> {
  const sections = readSections(getSettings());
  render(html`
    <div class="view view-settings-dashboard">
      ${settingsHeader("Dashboard")}
      <div class="view-body">
        ${group("In a chat", CHAT_CARDS, sections)}
        ${group("On a project's page", PROJECT_CARDS, sections)}
      </div>
    </div>
  `, root);

  // The input ids keep the "chatDefaults" prefix they had on Chat defaults.
  for (const id of Object.keys(SECTION_DEFAULTS)) {
    root.querySelector<HTMLInputElement>(`#chatDefaultsSection-${id}`)?.addEventListener("change", (e) => {
      const box = e.currentTarget as HTMLInputElement;
      const checked = box.checked;
      void writeSetting(SECTIONS_KEY, { [id]: checked })
        .then(() => document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED)))
        .catch((err) => {
          console.error("[dashboard-settings] saving a dashboard card failed", err);
          box.checked = !checked;
          showToast("Couldn't save that card - it was left as it was.");
        });
    });
  }
  return () => { /* nothing to tear down */ };
}
