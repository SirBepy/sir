import { html, render } from "lit-html";
import { getSettings, setSettings } from "../../../../shared/state";
import { invoke } from "../../../../shared/ipc";
import { isRemote } from "../../../../shared/transport";
import { updateSettings } from "../../../../shared/settings-update";
import {
  FEED_KINDS, FEED_KIND_LABELS, LOCKED, choicesOf, feedKindsOf, placement,
  type FeedKind, type FeedPlacement,
} from "../../../../shared/chat/dashboard/feed-contract";
import { CHAT_VIEW_CHANGED } from "../../../sessions/chat-dashboard/chat-view-pref";
import { settingsHeader } from "../../ui";
import "./feed.css";

/** What each place is called to Joe. */
const PLACE_LABEL: Readonly<Record<FeedPlacement, string>> = {
  feed: "In the Feed",
  history: "Only in History",
  hidden: "Hidden",
};

const LOCKED_KINDS = FEED_KINDS.filter((k) => LOCKED.has(k));
const CHOOSABLE_KINDS = FEED_KINDS.filter((k) => !LOCKED.has(k));

function template() {
  const stored = feedKindsOf(getSettings());
  return html`
    <div class="view view-settings-feed">
      ${settingsHeader("Feed")}
      <div class="view-body">

        <div class="kit-section">
          <div class="kit-section-title">Always in the Feed</div>
          ${LOCKED_KINDS.map((k) => html`
            <div class="kit-row fd-set-locked" data-kind=${k}>
              <span class="kit-row-label">${FEED_KIND_LABELS[k]}</span>
              <i class="ph ph-lock fd-set-lock" title="These need you, so they always stay in the Feed" aria-label="Always in the Feed"></i>
            </div>`)}
          <p class="fd-set-hint">These need you, so no setting moves them.</p>
        </div>

        <div class="kit-section">
          <div class="kit-section-title">You choose</div>
          ${CHOOSABLE_KINDS.map((k) => html`
            <div class="kit-row" data-kind=${k}>
              <span class="kit-row-label">${FEED_KIND_LABELS[k]}</span>
              <cc-select id=${`feedKind-${k}`} data-kind=${k}>
                ${choicesOf(k).map((p) => html`<option value=${p} ?selected=${p === placement(k, stored)}>${PLACE_LABEL[p]}</option>`)}
              </cc-select>
            </div>`)}
          <p class="fd-set-hint">History keeps a card out of the Feed but still lists it. Hidden drops it.</p>
        </div>

      </div>
    </div>
  `;
}

export async function renderFeedSettingsView(root: HTMLElement): Promise<() => void> {
  render(template(), root);

  for (const kind of CHOOSABLE_KINDS) {
    root.querySelector<HTMLElement & { value: string }>(`#feedKind-${kind}`)?.addEventListener("change", (e) => {
      const value = (e.currentTarget as HTMLElement & { value: string }).value;
      void saveKind(kind, value as FeedPlacement)
        .catch((err) => console.error("[settings-feed] saving a Feed choice failed", err));
    });
  }
  return () => { /* nothing to tear down */ };
}

/** Fresh-read inside updateSettings so a concurrent write is kept; the open dashboard redraws at once. */
async function saveKind(kind: FeedKind, value: FeedPlacement): Promise<void> {
  if (isRemote()) {
    // The phone is refused save_settings: its one write is this narrow method, so the page keeps its own copy in step.
    await invoke("set_feed_kind", { kind, value });
    setSettings({ ...getSettings(), feed_kinds: { ...(feedKindsOf(getSettings()) ?? {}), [kind]: value } });
  } else {
    await updateSettings((fresh) => ({
      ...fresh,
      feed_kinds: { ...(feedKindsOf(fresh) ?? {}), [kind]: value },
    }));
  }
  document.dispatchEvent(new CustomEvent(CHAT_VIEW_CHANGED));
}
