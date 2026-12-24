import { html, render } from "lit-html";
import { getSettings } from "../../../../shared/state";
import { updateSettings } from "../../../../shared/settings-update";
import { isRemote } from "../../../../shared/transport";
import {
  EFFORTS, modelDisplayLabel, readGlobalDefault, readModels,
} from "../../../../shared/effort-presets";
import { settingsData } from "../../../sessions/new-session-cache";
import { settingsHeader, toggleRow } from "../../ui";
import { JARVIS_LOOKS, JARVIS_LOOK_KEY, JARVIS_VIEWS, JARVIS_VIEW_KEY, readJarvisLook, readJarvisView, saveJarvisChoice } from "../../../sessions/chat-dashboard/jarvis-pref";
import { CHAT_VIEW_CHANGED, OPEN_SUB_KEY, SECTIONS_KEY, readChatView, readOpenSubAs, readSections, saveChatView, type ChatView, type OpenSubAs } from "../../../sessions/chat-dashboard/chat-view-pref";
import type { AutoCompact } from "../../../../shared/auto-compact";
import { SECTION_DEFAULTS, sectionOn } from "../../../../shared/chat/dashboard/dashboard-model";
import { kToTokens, readAutoCompact, tokensToK, withAutoCompact } from "../../../../shared/auto-compact";
import { AUTO_OPEN_PREVIEW_KEY, autoOpenPreviewOn } from "../../../sessions/permission-modal/related-preview";
import { CHAT_DETAIL_KEY, readChatDetail, type ChatDetailView } from "../../../../shared/chat/chat-detail-pref";
import "./chat-defaults.css";

/** Parse a comma-separated models string into a trimmed, deduped, non-empty list. */
function parseModels(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const t = part.trim();
    if (t && !out.includes(t)) out.push(t);
  }
  return out;
}

/** Dashboard cards Joe can switch off or on. The rest (the Feed, Plan) always draw. */
const DASHBOARD_SECTIONS: ReadonlyArray<{ id: string; label: string; tooltip: string }> = [
  { id: "links", label: "Attachments", tooltip: "One card with tabs: the links the chat produced and the files it touched, with the Bigger plan, Decided and Project memory buttons. Switch it off and the Previews and Images tabs go with it." },
  { id: "preview", label: "Previews tab", tooltip: "A Previews tab in the Attachments card: a live miniature of each preview the chat made, opening the preview panel." },
  { id: "images", label: "Images tab", tooltip: "An Images tab in the Attachments card: the images the chat produced or was sent, opening the same gallery as the Messages view." },
  { id: "picks", label: "Autopilot picks", tooltip: "The choices Claude made by itself while you were away, with Agree and Overrule on each. Only shows once a chat recorded one." },
  { id: "tests", label: "Tests", tooltip: "Live pass and fail counts, with the failing tests' names, for a test run started through scripts/test-progress.mjs. Only shows once a run reported." },
  { id: "changes", label: "Changes", tooltip: "The files the chat edited since your last message. Off unless you turn it on." },
];

/** Settings key of the offload switch; the daemon reads the same key (`subchats::remote::offload`). Off until set. */
export const OFFLOAD_KEY = "offloadReadOnlySubs";

/** Settings key of the idle-hide switch; the daemon reads the same key (`Settings::auto_hide_idle_chats`). On until turned off. */
export const AUTO_HIDE_KEY = "autoHideIdleChats";

/** Settings key of the brain switch; the daemon reads the same key (`daemon::brain::SETTING_KEY`). Off until set. */
export const BRAIN_KEY = "brainEnabled";

/** Settings key of the vault sync switch; the daemon reads the same key (`daemon::brain::vault_commit::SETTING_KEY`). Off until set. */
export const BRAIN_VAULT_SYNC_KEY = "brainVaultSync";

/** Settings key of the session-review switch; the daemon reads the same key (`daemon::brain::review::SETTING_KEY`). Off until set. */
export const BRAIN_REVIEW_KEY = "brainReview";

/** Settings key of the daily digest switch; the daemon reads the same key (`daemon::brain::digest::SETTING_KEY`). Off until set. */
export const BRAIN_DIGEST_KEY = "brainDigest";

function template(models: string[], def: { model: string; effort: string }, chips: boolean, view: ChatView, sections: Record<string, boolean>, compact: AutoCompact, offload: boolean, autoHide: boolean, openPreview: boolean, detail: ChatDetailView, brain: boolean, brainSync: boolean, brainReview: boolean, brainDigest: boolean, openSubAs: OpenSubAs) {
  return html`
    <div class="view view-settings-chat-defaults">
      ${settingsHeader("Chat defaults")}
      <div class="view-body">

        ${isRemote()
          ? ""
          : html`<div class="kit-section">
              <div class="kit-section-title">New chats</div>
              <div class="kit-row">
                <span class="kit-row-label">Default model</span>
                <cc-select id="chatDefaultsModel">
                  ${models.map((m) => html`<option value=${m} ?selected=${m === def.model}>${modelDisplayLabel(m)}</option>`)}
                </cc-select>
              </div>
              <div class="kit-row">
                <span class="kit-row-label">Default effort</span>
                <cc-select id="chatDefaultsEffort">
                  ${EFFORTS.map((e) => html`<option value=${e} ?selected=${e === def.effort}>${e}</option>`)}
                </cc-select>
              </div>
              <p class="cd-hint">What a new chat opens on. A project can set its own in its project settings.</p>
            </div>`}

        <div class="kit-section">
          <div class="kit-section-title">Behavior</div>
          ${isRemote()
            ? ""
            : html`<div class="kit-row">
                <span class="kit-row-label">Chat view</span>
                <cc-select id="chatDefaultsChatView">
                  <option value="dashboard" ?selected=${view === "dashboard"}>Dashboard</option>
                  <option value="messages" ?selected=${view === "messages"}>Messages</option>
                </cc-select>
              </div>
              <p class="cd-hint">Dashboard shows a chat's feed and plan as cards. Messages shows the full transcript.</p>
              <div class="kit-row">
                <span class="kit-row-label">Chat detail</span>
                <cc-select id="chatDefaultsChatDetail">
                  <option value="detailed" ?selected=${detail === "detailed"}>Detailed</option>
                  <option value="normal" ?selected=${detail === "normal"}>Normal</option>
                </cc-select>
              </div>
              <p class="cd-hint">Detailed shows what Claude types and hides the message cards it already said. Normal shows the cards only, as your phone always does.</p>
              <div class="kit-row">
                <span class="kit-row-label">Open a sub as</span>
                <cc-select id="chatDefaultsOpenSubAs">
                  <option value="window" ?selected=${openSubAs === "window"}>Window</option>
                  <option value="line" ?selected=${openSubAs === "line"}>Under its line</option>
                </cc-select>
              </div>
              <p class="cd-hint">Window opens a sub from the Plan card in a window you can move (a flick snaps it to a free spot, a slow drag leaves it where you let go), and several can be open. Under its line opens one box straight under the line you clicked. A phone always uses one sheet from the bottom.</p>
              <div class="kit-row">
                <span class="kit-row-label">Jarvis view</span>
                <cc-select id="chatDefaultsJarvisView">
                  ${JARVIS_VIEWS.map((v) => html`<option value=${v.id} ?selected=${v.id === readJarvisView(getSettings())}>${v.label}</option>`)}
                </cc-select>
              </div>
              <p class="cd-hint">How the Jarvis chat shows what needs you. A lists every ask with its project's icon. B gives each project its own tile with its asks and what runs.</p>
              <div class="kit-row">
                <span class="kit-row-label">Jarvis projects card</span>
                <cc-select id="chatDefaultsJarvisLook">
                  ${JARVIS_LOOKS.map((v) => html`<option value=${v.id} ?selected=${v.id === readJarvisLook(getSettings())}>${v.label}</option>`)}
                </cc-select>
              </div>
              <p class="cd-hint">What each project shows in view A. P1 gives every project a row of seven chat icons. P2 is a strip of project icons with a status circle on each. P3 is the same strip with a work bar under each icon.</p>
              ${DASHBOARD_SECTIONS.map((sec) => toggleRow({
                label: `Dashboard: ${sec.label}`,
                inputId: `chatDefaultsSection-${sec.id}`,
                checked: sectionOn(sections, sec.id),
                tooltip: sec.tooltip,
              }))}`}
          ${isRemote()
            ? ""
            : toggleRow({
                label: "Offload research and test subs",
                inputId: "chatDefaultsOffload",
                checked: offload,
                tooltip: "A read-only sub the main chat marks as research or test starts on a paired machine that is awake and has 15 GB free, so it spares this PC's memory. Research runs in an empty folder. A test runs in a throwaway copy of the project that is deleted when it finishes; projects with Rust, submodules or git filters stay here. Every other sub runs here. Off until you turn it on.",
              })}
          ${toggleRow({
            label: "Hide idle chats",
            inputId: "chatDefaultsAutoHide",
            checked: autoHide,
            tooltip: "A chat moves into the hidden window by itself after 10 quiet minutes, so the heads show only chats that are working or waiting on you. Idle means it and its subs are not working, no card is open, nothing waits on you, you have seen its latest result, and it holds no unsent draft. It comes back when a new turn, card or sub starts. A chat you hide or show by hand is never overruled.",
          })}
          ${toggleRow({
            label: "Open the related preview when a question appears",
            inputId: "chatDefaultsOpenPreview",
            checked: openPreview,
            tooltip: "When a question card comes from a chat that has a preview, the preview panel opens on that page by itself, once per card, and the keyboard stays on the card. Off by default: the card's Preview button opens the same page whenever you want it. Skipped while the preview is popped out into its own window.",
          })}
          ${isRemote()
            ? ""
            : toggleRow({
                label: "Brain replaces Auto Memory",
                inputId: "chatDefaultsBrain",
                checked: brain,
                tooltip: "In a chat where the brain plugin is on, Claude's own Auto Memory is switched off, so the brain is the only place a chat saves what you decide. A chat without the brain keeps Auto Memory as before. Takes effect when a chat next starts. Off until you turn it on.",
              })}
          ${isRemote()
            ? ""
            : toggleRow({
                label: "Brain saves its notes to your vault's git",
                inputId: "chatDefaultsBrainVaultSync",
                checked: brainSync,
                tooltip: "Obsidian never runs, so Conductor commits the brain's notes (the Brain folder in your vault) and pushes the vault on its own, once the notes have been quiet for two minutes. Only the Brain folder is committed. The push sends every commit of the vault that is not pushed yet, including the ones chats made, and it skips the checks a chat runs before it pushes. It never forces, and it waits while a chat is committing or a merge is open. Needs the brain switch above. Off until you turn it on.",
              })}
          ${isRemote()
            ? ""
            : toggleRow({
                label: "Brain reviews a chat when it goes quiet",
                inputId: "chatDefaultsBrainReview",
                checked: brainReview,
                tooltip: "About ten minutes after a chat goes quiet, Conductor makes one Sonnet call on your subscription. It reads what you typed since the last review, saves what the chat left unsaved, and checks it against your saved rules; a rule it finds broken becomes a keep-or-drop card. The same call also notes ideas you floated, details you added to them and up to 5 journal bullets about you, only from your own typed words, kept as notes that are recalled and never enforced. It makes at most 8 calls a day, one at a time, and stops itself after repeated failures. Skips subs, Jarvis and chats still working. Needs the brain switch above. Off until you turn it on.",
              })}
          ${isRemote()
            ? ""
            : toggleRow({
                label: "Brain writes a daily summary of your notes",
                inputId: "chatDefaultsBrainDigest",
                checked: brainDigest,
                tooltip: "Once a day, after the brain has written yesterday's day note, Conductor makes one Sonnet call on your subscription. It reads what you typed yesterday and the notes you saved, and writes a short summary per topic (with a one-line summary per note) so a later chat can read a few lines instead of every note. Summaries are recall only, never rules, and stay on this PC. Client repositories and folders that map to no repository are never read. The tokens each call used are logged and shown on the brain's health line. At most 2 tries a day. Needs the brain switch above. Off until you turn it on.",
              })}
          ${toggleRow({
            label: "Quick reply chips",
            inputId: "chatDefaultsNextChips",
            checked: chips,
            tooltip: "After a chat finishes a turn, offer one-click replies above the message box, like /commit. Click fills the box; Shift+click sends.",
          })}
        </div>

        ${isRemote()
          ? ""
          : html`<div class="kit-section">
              <div class="kit-section-title">Compaction</div>
              ${toggleRow({
                label: "Compact main chats automatically",
                inputId: "chatDefaultsCompactOn",
                checked: compact.on,
                tooltip: "A main chat (Use subchats on) that is idle and past the size below is compacted in place: the conversation is summarized and the chat goes on. A project can set its own in its project settings.",
              })}
              <div class="kit-row">
                <span class="kit-row-label">Compact at (K tokens)</span>
                <input type="number" id="chatDefaultsCompactK" class="kit-select cd-compact-k" min="1" max="10000" step="1" .value=${String(tokensToK(compact.tokens))}>
              </div>
            </div>
            <div class="kit-section">
              <div class="kit-section-title">Models</div>
              <input
                type="text"
                class="cd-models-input"
                id="chatDefaultsModels"
                .value=${models.join(", ")}
                placeholder="haiku, sonnet, opus"
              >
              <p class="cd-hint">Models offered in the New session picker, comma-separated.</p>
            </div>`}

      </div>
    </div>
  `;
}

export async function renderChatDefaultsView(root: HTMLElement): Promise<() => void> {
  let models = readModels(getSettings());
  // The default model may not be in the offered list (a removed custom model): keep it selectable.
  const def = readGlobalDefault(getSettings());
  if (!models.includes(def.model)) models = [...models, def.model];

  // Default on: an absent key resolves to true.
  render(template(models, def, getSettings().nextActionChips !== false, readChatView(getSettings()), readSections(getSettings()), readAutoCompact(getSettings(), null), getSettings()[OFFLOAD_KEY] === true, getSettings()[AUTO_HIDE_KEY] !== false, autoOpenPreviewOn(getSettings()), readChatDetail(getSettings()), getSettings()[BRAIN_KEY] === true, getSettings()[BRAIN_VAULT_SYNC_KEY] === true, getSettings()[BRAIN_REVIEW_KEY] === true, getSettings()[BRAIN_DIGEST_KEY] === true, readOpenSubAs(getSettings())), root);

  for (const id of Object.keys(SECTION_DEFAULTS)) {
    root.querySelector<HTMLInputElement>(`#chatDefaultsSection-${id}`)?.addEventListener("change", (e) => {
      const checked = (e.currentTarget as HTMLInputElement).checked;
      void updateSettings((fresh) => ({ ...fresh, [SECTIONS_KEY]: { ...readSections(fresh as Record<string, unknown>), [id]: checked } }))
        .then(() => document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED)))
        .catch((err) => console.error("[chat-defaults] saving a dashboard section failed", err));
    });
  }

  root.querySelector<HTMLElement & { value: string }>("#chatDefaultsChatView")?.addEventListener("change", (e) => {
    const value: ChatView = (e.currentTarget as HTMLElement & { value: string }).value === "messages" ? "messages" : "dashboard";
    void saveChatView(value)
      .catch((err) => console.error("[chat-defaults] saving the chat view failed", err));
  });

  root.querySelector<HTMLElement & { value: string }>("#chatDefaultsOpenSubAs")?.addEventListener("change", (e) => {
    const value: OpenSubAs = (e.currentTarget as HTMLElement & { value: string }).value === "line" ? "line" : "window";
    // The same event as a section switch: an open dashboard redraws and follows the new way at once.
    void updateSettings((fresh) => ({ ...fresh, [OPEN_SUB_KEY]: value }))
      .then(() => document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED)))
      .catch((err) => console.error("[chat-defaults] saving how a sub opens failed", err));
  });

  // `JARVIS_*_KEY` are the only keys these two write, so a stray value never lands in settings.json.
  for (const [id, key] of [["#chatDefaultsJarvisView", JARVIS_VIEW_KEY], ["#chatDefaultsJarvisLook", JARVIS_LOOK_KEY]] as const) {
    root.querySelector<HTMLElement & { value: string }>(id)?.addEventListener("change", (e) => {
      void saveJarvisChoice(key, (e.currentTarget as HTMLElement & { value: string }).value)
        .catch((err) => console.error("[chat-defaults] saving a Jarvis screen choice failed", err));
    });
  }

  root.querySelector<HTMLElement & { value: string }>("#chatDefaultsChatDetail")?.addEventListener("change", (e) => {
    const value: ChatDetailView = (e.currentTarget as HTMLElement & { value: string }).value === "normal" ? "normal" : "detailed";
    void updateSettings((fresh) => ({ ...fresh, [CHAT_DETAIL_KEY]: value }))
      .catch((err) => console.error("[chat-defaults] saving the chat detail failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsCompactOn")?.addEventListener("change", (e) => {
    const on = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => withAutoCompact(fresh, null, { on }))
      .catch((err) => console.error("[chat-defaults] saving the compaction switch failed", err));
  });

  const compactK = root.querySelector<HTMLInputElement>("#chatDefaultsCompactK");
  compactK?.addEventListener("change", () => {
    const tokens = kToTokens(compactK.value);
    if (tokens === null) {
      // Not a number the daemon would accept: show what is in force instead.
      compactK.value = String(tokensToK(readAutoCompact(getSettings(), null).tokens));
      return;
    }
    void updateSettings((fresh) => withAutoCompact(fresh, null, { tokens }))
      .catch((err) => console.error("[chat-defaults] saving the compaction size failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsOffload")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => ({ ...fresh, [OFFLOAD_KEY]: checked }))
      .catch((err) => console.error("[chat-defaults] saving the offload switch failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsAutoHide")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => ({ ...fresh, [AUTO_HIDE_KEY]: checked }))
      .catch((err) => console.error("[chat-defaults] saving the idle-hide switch failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsBrain")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => ({ ...fresh, [BRAIN_KEY]: checked }))
      .catch((err) => console.error("[chat-defaults] saving the brain switch failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsBrainVaultSync")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => ({ ...fresh, [BRAIN_VAULT_SYNC_KEY]: checked }))
      .catch((err) => console.error("[chat-defaults] saving the vault sync switch failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsBrainReview")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => ({ ...fresh, [BRAIN_REVIEW_KEY]: checked }))
      .catch((err) => console.error("[chat-defaults] saving the session review switch failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsBrainDigest")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => ({ ...fresh, [BRAIN_DIGEST_KEY]: checked }))
      .catch((err) => console.error("[chat-defaults] saving the daily digest switch failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsOpenPreview")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => ({ ...fresh, [AUTO_OPEN_PREVIEW_KEY]: checked }))
      .catch((err) => console.error("[chat-defaults] saving the open-preview switch failed", err));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsNextChips")?.addEventListener("change", (e) => {
    const checked = (e.currentTarget as HTMLInputElement).checked;
    void updateSettings((fresh) => ({ ...fresh, nextActionChips: checked }))
      .catch((err) => console.error("[chat-defaults] saving quick reply chips failed", err));
  });

  for (const [id, key] of [["#chatDefaultsModel", "defaultModel"], ["#chatDefaultsEffort", "defaultEffort"]] as const) {
    root.querySelector<HTMLElement & { value: string }>(id)?.addEventListener("change", (e) => {
      const value = (e.currentTarget as HTMLElement & { value: string }).value;
      // Fresh-read inside updateSettings, so a concurrent daemon-owned write is kept.
      void updateSettings((fresh) => ({ ...fresh, [key]: value }))
        // The new-chat draft reads settings from a stale-while-revalidate cache.
        .then(() => settingsData().ready.catch(() => {}))
        .catch((err) => console.error("[chat-defaults] saving the default failed", err));
    });
  }

  function readModelsField(): string[] {
    const raw = root.querySelector<HTMLInputElement>("#chatDefaultsModels")?.value ?? "";
    const parsed = parseModels(raw);
    return parsed.length > 0 ? parsed : models;
  }

  // Autosave: the models input persists on its own input event (no Save
  // button). Fresh-read + retry: building from the frontend's own
  // settings cache could revert a concurrent daemon-owned write.
  async function persist(): Promise<void> {
    models = readModelsField();
    await updateSettings((fresh) => ({ ...fresh, models }));
  }

  let debounceTimer: ReturnType<typeof setTimeout> | undefined;
  function persistDebounced(): void {
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => { void persist(); }, 400);
  }

  const modelsInput = root.querySelector<HTMLInputElement>("#chatDefaultsModels");
  if (modelsInput) modelsInput.addEventListener("input", () => persistDebounced());

  return () => {
    if (debounceTimer) clearTimeout(debounceTimer);
  };
}
