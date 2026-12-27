import { html } from "lit-html";
import { menuLead } from "../../shared/menu-lead";
import { isRemote } from "../../shared/transport";

export function template() {
  return html`
    <div class="view view-sessions">
      <!--
        The desktop has no top bar: the window is always this view, Jarvis is the home, and
        the right rail carries the menu and the when-done countdown (Joe 2026-12-27). The phone
        keeps the band only as the source mobile-header-merge.ts moves its dials and ⋮ from.
      -->
      ${isRemote() ? html`<div class="view-header">
        ${menuLead()}
        <h2>Jarvis</h2>
        <span class="usage-dial-row" id="usage-dial-host" hidden></span>
        <button
          class="icon-btn more-btn"
          id="viewMoreBtn"
          title="More options"
        >
          <i class="ph ph-dots-three-vertical"></i>
        </button>
      </div>` : ""}
      <!--
        Never shown: the New chat button the view binds by id at mount, which
        the end-to-end helper clicks to start a chat (e2e/helpers/new-chat.js).
      -->
      <div id="view-more-host" hidden>
        <button
          class="smore-item"
          id="newSessionBtn"
          title="Loading..."
          disabled
        >
          <i class="ph ph-plus"></i>New chat
        </button>
      </div>
      <div id="rate-limit-banner-host" class="rate-limit-banner-host" hidden></div>
      <div class="view-body sessions-layout">
        <main class="session-pane" id="session-pane">
          <div class="session-empty session-empty--setup"><i class="ph ph-spinner"></i><span>Setting up...</span></div>
        </main>
      </div>
    </div>
  `;
}

/**
 * Detached-window pane shell. Renders ONLY the chat pane (no sidebar, no
 * header). Used when the URL hash starts with `#detached?session=...`.
 */
export function detachedTemplate(sessionId: string) {
  return html`
    <div class="view view-sessions detached">
      <div class="view-body sessions-layout detached-layout">
        <main class="session-pane" id="session-pane" data-session-id=${sessionId}>
          <div class="session-empty">Loading...</div>
        </main>
      </div>
    </div>
  `;
}
