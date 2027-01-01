import { html, render } from "lit-html";
import { getSettings } from "../../../../shared/state";
import { writeSetting } from "../../../../shared/setting-write";
import { showToast } from "../../../../shared/toast";
import { settingsHeader, toggleRow } from "../../ui";
import { CHAT_VIEW_CHANGED, OPEN_SUB_KEY, readChatView, readOpenSubAs, saveChatView, type ChatView, type OpenSubAs } from "../../../sessions/chat-dashboard/chat-view-pref";
import type { AutoCompact } from "../../../../shared/auto-compact";
import { AUTO_COMPACT_KEY, kToTokens, readAutoCompact, tokensToK } from "../../../../shared/auto-compact";
import { AUTO_OPEN_PREVIEW_KEY, autoOpenPreviewOn } from "../../../sessions/permission-modal/related-preview";
import { CHAT_DETAIL_KEY, readChatDetail, type ChatDetailView } from "../../../../shared/chat/chat-detail-pref";
import "./chat-defaults.css";

// This page is "Chats" in the Settings list (its route and folder keep the old Chat defaults name).
// The dashboard cards are the Dashboard page, the four brain switches the Brain page and the offload
// switch sits on Remote access, each with the behaviour it changes.

/** Settings key of the idle-hide switch; the daemon reads the same key (`Settings::auto_hide_idle_chats`). On until turned off. */
export const AUTO_HIDE_KEY = "autoHideIdleChats";

function template(chips: boolean, view: ChatView, compact: AutoCompact, autoHide: boolean, openPreview: boolean, detail: ChatDetailView, openSubAs: OpenSubAs) {
  return html`
    <div class="view view-settings-chat-defaults">
      ${settingsHeader("Chats")}
      <div class="view-body">

        <div class="kit-section">
          <div class="kit-section-title">Chat window</div>
          <div class="kit-row">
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
        </div>

        <div class="kit-section">
          <div class="kit-section-title">Housekeeping</div>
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
          ${toggleRow({
            label: "Quick reply chips",
            inputId: "chatDefaultsNextChips",
            checked: chips,
            tooltip: "After a chat finishes a turn, offer one-click replies above the message box, like /commit. Click fills the box; Shift+click sends.",
          })}
        </div>

        <div class="kit-section">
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

      </div>
    </div>
  `;
}

/** A write the daemon refused or that never arrived leaves the control showing the old value, so put it back and say so. */
function failed(what: string, err: unknown, restore: () => void): void {
  console.error(`[chat-defaults] saving ${what} failed`, err);
  restore();
  showToast(`Couldn't save ${what} - it was left as it was.`);
}

export async function renderChatDefaultsView(root: HTMLElement): Promise<() => void> {
  // Default on: an absent key resolves to true.
  render(template(getSettings().nextActionChips !== false, readChatView(getSettings()), readAutoCompact(getSettings(), null), getSettings()[AUTO_HIDE_KEY] !== false, autoOpenPreviewOn(getSettings()), readChatDetail(getSettings()), readOpenSubAs(getSettings())), root);

  root.querySelector<HTMLElement & { value: string }>("#chatDefaultsChatView")?.addEventListener("change", (e) => {
    const sel = e.currentTarget as HTMLElement & { value: string };
    const value: ChatView = sel.value === "messages" ? "messages" : "dashboard";
    void saveChatView(value)
      .catch((err) => failed("the chat view", err, () => { sel.value = readChatView(getSettings()); }));
  });

  root.querySelector<HTMLElement & { value: string }>("#chatDefaultsOpenSubAs")?.addEventListener("change", (e) => {
    const sel = e.currentTarget as HTMLElement & { value: string };
    const value: OpenSubAs = sel.value === "line" ? "line" : "window";
    // An open dashboard redraws and follows the new way at once.
    void writeSetting(OPEN_SUB_KEY, value)
      .then(() => document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED)))
      .catch((err) => failed("how a sub opens", err, () => { sel.value = readOpenSubAs(getSettings()); }));
  });

  root.querySelector<HTMLElement & { value: string }>("#chatDefaultsChatDetail")?.addEventListener("change", (e) => {
    const sel = e.currentTarget as HTMLElement & { value: string };
    const value: ChatDetailView = sel.value === "normal" ? "normal" : "detailed";
    void writeSetting(CHAT_DETAIL_KEY, value)
      .catch((err) => failed("the chat detail", err, () => { sel.value = readChatDetail(getSettings()); }));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsCompactOn")?.addEventListener("change", (e) => {
    const box = e.currentTarget as HTMLInputElement;
    const on = box.checked;
    void writeSetting(AUTO_COMPACT_KEY, { on })
      .catch((err) => failed("the compaction switch", err, () => { box.checked = !on; }));
  });

  const compactK = root.querySelector<HTMLInputElement>("#chatDefaultsCompactK");
  compactK?.addEventListener("change", () => {
    const tokens = kToTokens(compactK.value);
    if (tokens === null) {
      // Not a number the daemon would accept: show what is in force instead.
      compactK.value = String(tokensToK(readAutoCompact(getSettings(), null).tokens));
      return;
    }
    void writeSetting(AUTO_COMPACT_KEY, { tokens })
      .catch((err) => failed("the compaction size", err, () => { compactK.value = String(tokensToK(readAutoCompact(getSettings(), null).tokens)); }));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsAutoHide")?.addEventListener("change", (e) => {
    const box = e.currentTarget as HTMLInputElement;
    const checked = box.checked;
    void writeSetting(AUTO_HIDE_KEY, checked)
      .catch((err) => failed("the idle-hide switch", err, () => { box.checked = !checked; }));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsOpenPreview")?.addEventListener("change", (e) => {
    const box = e.currentTarget as HTMLInputElement;
    const checked = box.checked;
    void writeSetting(AUTO_OPEN_PREVIEW_KEY, checked)
      .catch((err) => failed("the open-preview switch", err, () => { box.checked = !checked; }));
  });

  root.querySelector<HTMLInputElement>("#chatDefaultsNextChips")?.addEventListener("change", (e) => {
    const box = e.currentTarget as HTMLInputElement;
    const checked = box.checked;
    void writeSetting("nextActionChips", checked)
      .catch((err) => failed("quick reply chips", err, () => { box.checked = !checked; }));
  });

  return () => { /* nothing to tear down */ };
}
