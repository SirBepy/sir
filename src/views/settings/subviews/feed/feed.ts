import { html, render } from "lit-html";
import { getSettings } from "../../../../shared/state";
import { attachTooltips } from "../../../../shared/row-tooltip";
import {
  FEED_KINDS, FEED_KIND_LABELS, LOCKED, choicesOf, feedKindsOf, placement, projectFeedKindsOf,
  type FeedKind, type FeedPlacement,
} from "../../../../shared/chat/dashboard/feed-contract";
import { MARK_OF_CONTRACT, markOf } from "../../../../shared/chat/dashboard/feed-kind-marks";
import { INHERIT, writeFeedKind } from "../../../sessions/chat-dashboard/feed-kind-write";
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

/** The kind's icon with its hover tip (the same words and example the card's own mark shows). */
function markOfKind(k: FeedKind) {
  const m = markOf(MARK_OF_CONTRACT[k]);
  return html`<i class=${`ph ${m.icon} fd-set-mark`} data-tip-name=${m.word} data-tip-meaning=${m.meaning} data-tip-example=${m.example ?? ""} data-tip-after=".kit-row-label" aria-hidden="true"></i>`;
}

/** A project's own choice for a kind, listed under the kind's row with a way to clear it (the card menu's "this project only"). */
function overridesOf(k: FeedKind) {
  const rows = (getSettings().projects ?? []).flatMap((p) => {
    const v = projectFeedKindsOf(getSettings(), p.id)?.[k];
    return v === "feed" || v === "history" || v === "hidden" ? [{ id: p.id, name: p.name, place: v as FeedPlacement }] : [];
  });
  return rows.map((r) => html`
    <div class="fd-set-over" data-kind=${k} data-project=${r.id}>
      <span class="fd-set-over-t">In ${r.name}: ${PLACE_LABEL[r.place]}</span>
      <button type="button" class="fd-set-over-x" data-act="clear-override" data-kind=${k} data-project=${r.id}>Use the choice above</button>
    </div>`);
}

function template() {
  const stored = feedKindsOf(getSettings());
  return html`
    <div class="view view-settings-feed">
      ${settingsHeader("Feed")}
      <div class="view-body">

        <div class="kit-section" data-tip-list>
          <div class="kit-section-title">Always in the Feed</div>
          ${LOCKED_KINDS.map((k) => html`
            <div class="kit-row fd-set-locked" data-kind=${k}>
              ${markOfKind(k)}
              <span class="kit-row-label">${FEED_KIND_LABELS[k]}</span>
              <i class="ph ph-lock fd-set-lock" title="These need you, so they always stay in the Feed" aria-label="Always in the Feed"></i>
            </div>`)}
          <p class="fd-set-hint">These need you, so no setting moves them.</p>
        </div>

        <div class="kit-section" data-tip-list>
          <div class="kit-section-title">You choose</div>
          ${CHOOSABLE_KINDS.map((k) => html`
            <div class="kit-row" data-kind=${k}>
              ${markOfKind(k)}
              <span class="kit-row-label">${FEED_KIND_LABELS[k]}</span>
              <cc-select id=${`feedKind-${k}`} data-kind=${k}>
                ${choicesOf(k).map((p) => html`<option value=${p} ?selected=${p === placement(k, stored)}>${PLACE_LABEL[p]}</option>`)}
              </cc-select>
            </div>
            ${overridesOf(k)}`)}
          <p class="fd-set-hint">History keeps a card out of the Feed but still lists it. Hidden drops it. A card's right-click menu can change a kind for one project only.</p>
        </div>

      </div>
    </div>
  `;
}

export async function renderFeedSettingsView(root: HTMLElement): Promise<() => void> {
  render(template(), root);
  attachTooltips(root, { placement: "below" });

  for (const kind of CHOOSABLE_KINDS) {
    root.querySelector<HTMLElement & { value: string }>(`#feedKind-${kind}`)?.addEventListener("change", (e) => {
      const value = (e.currentTarget as HTMLElement & { value: string }).value;
      void writeFeedKind(kind, value as FeedPlacement, null)
        .catch((err) => console.error("[settings-feed] saving a Feed choice failed", err));
    });
  }
  root.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act='clear-override']");
    const kind = b?.dataset.kind as FeedKind | undefined;
    const project = b?.dataset.project;
    if (!kind || !project) return;
    void writeFeedKind(kind, INHERIT, project)
      .then(() => render(template(), root))
      .catch((err) => console.error("[settings-feed] clearing a project's Feed choice failed", err));
  });
  return () => { /* nothing to tear down */ };
}
