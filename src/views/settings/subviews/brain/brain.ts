import { html, render } from "lit-html";
import { getSettings } from "../../../../shared/state";
import { updateSettings } from "../../../../shared/settings-update";
import { isRemote } from "../../../../shared/transport";
import { onlyOnPcView, settingsHeader, toggleRow } from "../../ui";

/** Settings key of the brain switch; the daemon reads the same key (`daemon::brain::SETTING_KEY`). Off until set. */
export const BRAIN_KEY = "brainEnabled";

/** Settings key of the vault sync switch; the daemon reads the same key (`daemon::brain::vault_commit::SETTING_KEY`). Off until set. */
export const BRAIN_VAULT_SYNC_KEY = "brainVaultSync";

/** Settings key of the session-review switch; the daemon reads the same key (`daemon::brain::review::SETTING_KEY`). Off until set. */
export const BRAIN_REVIEW_KEY = "brainReview";

/** Settings key of the daily digest switch; the daemon reads the same key (`daemon::brain::digest::SETTING_KEY`). Off until set. */
export const BRAIN_DIGEST_KEY = "brainDigest";

// The input ids keep the "chatDefaults" prefix they had when these rows lived on Chat defaults.
const SWITCHES: ReadonlyArray<{ key: string; id: string; label: string; tooltip: string }> = [
  {
    key: BRAIN_KEY,
    id: "chatDefaultsBrain",
    label: "Brain replaces Auto Memory",
    tooltip: "In a chat where the brain plugin is on, Claude's own Auto Memory is switched off, so the brain is the only place a chat saves what you decide. A chat without the brain keeps Auto Memory as before. Takes effect when a chat next starts. Off until you turn it on.",
  },
  {
    key: BRAIN_VAULT_SYNC_KEY,
    id: "chatDefaultsBrainVaultSync",
    label: "Brain saves its notes to your vault's git",
    tooltip: "Obsidian never runs, so Conductor commits the brain's notes (the Brain folder in your vault) and pushes the vault on its own, once the notes have been quiet for two minutes. Only the Brain folder is committed. The push sends every commit of the vault that is not pushed yet, including the ones chats made, and it skips the checks a chat runs before it pushes. It never forces, and it waits while a chat is committing or a merge is open. Needs the brain switch above. Off until you turn it on.",
  },
  {
    key: BRAIN_REVIEW_KEY,
    id: "chatDefaultsBrainReview",
    label: "Brain reviews a chat when it goes quiet",
    tooltip: "About ten minutes after a chat goes quiet, Conductor makes one Sonnet call on your subscription. It reads what you typed since the last review, saves what the chat left unsaved, and checks it against your saved rules; a rule it finds broken becomes a keep-or-drop card. The same call also notes ideas you floated, details you added to them and up to 5 journal bullets about you, only from your own typed words, kept as notes that are recalled and never enforced. It makes at most 8 calls a day, one at a time, and stops itself after repeated failures. Skips subs, Jarvis and chats still working. Needs the brain switch above. Off until you turn it on.",
  },
  {
    key: BRAIN_DIGEST_KEY,
    id: "chatDefaultsBrainDigest",
    label: "Brain writes a daily summary of your notes",
    tooltip: "Once a day, after the brain has written yesterday's day note, Conductor makes one Sonnet call on your subscription. It reads what you typed yesterday and the notes you saved, and writes a short summary per topic (with a one-line summary per note) so a later chat can read a few lines instead of every note. Summaries are recall only, never rules, and stay on this PC. Client repositories and folders that map to no repository are never read. The tokens each call used are logged and shown on the brain's health line. At most 2 tries a day. Needs the brain switch above. Off until you turn it on.",
  },
];

function template() {
  const s = getSettings();
  return html`
    <div class="view view-settings-brain">
      ${settingsHeader("Brain")}
      <div class="view-body">
        <div class="kit-section">
          <div class="kit-section-title">Brain</div>
          ${SWITCHES.map((sw) => toggleRow({ label: sw.label, inputId: sw.id, checked: s[sw.key] === true, tooltip: sw.tooltip }))}
        </div>
      </div>
    </div>
  `;
}

export async function renderBrainView(root: HTMLElement): Promise<() => void> {
  // The brain reads this PC's vault and commits to its git: a phone has no say in that.
  if (isRemote()) {
    render(onlyOnPcView("Brain", "The brain reads and commits the notes in this PC's vault, so its switches live there."), root);
    return () => { /* nothing to tear down */ };
  }
  render(template(), root);
  for (const sw of SWITCHES) {
    root.querySelector<HTMLInputElement>(`#${sw.id}`)?.addEventListener("change", (e) => {
      const checked = (e.currentTarget as HTMLInputElement).checked;
      void updateSettings((fresh) => ({ ...fresh, [sw.key]: checked }))
        .catch((err) => console.error(`[brain] saving ${sw.key} failed`, err));
    });
  }
  return () => { /* nothing to tear down */ };
}
