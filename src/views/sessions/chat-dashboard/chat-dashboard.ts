// The chat dashboard for one chat window (docs/chat-dashboard-design.md):
// mounted beside the transcript, never inside it. The ChatRenderer keeps
// building its transcript exactly as in Messages view (hidden by CSS while the
// dashboard shows), so switching views is instant and nothing that reads the
// transcript (pagination, the image gallery, Code mode, the statusbar) changes.
// After every flush the renderer fires onFlushed; this re-derives the zones
// (dashboard-model.ts) and redraws only the zones whose HTML changed.

import type { ChatRenderer } from "../../../shared/chat/chat-renderer";
import { QUESTION_SETTLED_EVENT, QuestionLiveness, isLapsed } from "./question-liveness";
import { reopenQuestionCard } from "../question-reopen";
import { QUESTION_LINE_PREFIX } from "./plan-card";
import { cardQuestionTexts } from "../../../shared/chat/question-texts";
import { AUQ_SKIPPED_TEXT } from "../../../shared/chat/chat-event-to-message";
import { flushRenderNow } from "../../../shared/chat/flush-scheduler";
import { feedKindsOf, projectFeedKindsOf } from "../../../shared/chat/dashboard/feed-contract";
import { attachTabOf, deriveDashboard, deriveStrip, isOpenQuestion, sectionOn, type DashboardInput, type DashboardState, type ZoneId } from "../../../shared/chat/dashboard/dashboard-model";
import { HistoryPrefixSource } from "./history-prefix-source";
import { chatSheetOn } from "./chat-sheet-gate";
import { StatusIcon } from "./status-icon";
import { ChatSheet } from "./chat-sheet";
import { SheetNowLine } from "./sheet-now-line";
import { SubRows } from "./sub-rows";
import { SubSplit } from "./sub-split";
import { CHAT_KIND_INFO, guessKind, normalizeKind } from "../../../shared/chat/chat-kinds";
import type { DashboardRows } from "../../../shared/chat/dashboard/history-prefix";
import { handleAttachmentClick, handleCopyClick, handlePastedLogClick, handleSlashClick, handleTableFullscreen } from "../../../shared/chat/chat-click-handlers";
import { createHandleBlockImageClick } from "../../../shared/chat/chat-renderer-click-handlers";
import { handleCommitRefClick, handleCommitRefKeydown, resolveCommitRefs } from "../../../shared/chat/commit-refs";
import { linkifyTickets } from "../../../shared/chat/ticket-refs";
import { hydrateAttachments } from "../../../shared/chat/attachment-hydrator";
import { clampUserMessages } from "../../../shared/chat/turn-collapse";
import { state, type ParkedDraft } from "../state";
import { loadDraft } from "../../../shared/chat/composer-persistence";
import { handleDrillAnchorClick, handleDrillClick, linkifyDrillRefs } from "../../../shared/chat/drill-links";
import { handleFileRefClick, handleFileRefContextMenu, handleFileRefKeydown, linkifyFilePaths } from "../../../shared/chat/file-refs";
import { createShownBadlyContextMenu } from "../../../shared/chat/shown-badly";
import { highlightCodeBlocks, highlightInlineCode } from "../../../shared/chat/code-highlighter";
import { scrollToBottom } from "../../../shared/chat/chat-dom-renderer";
import { initialUi, renderStrip, renderZone, type DashUi, type QuickViewId } from "./dashboard-zones";
import { filterPlanList, idleLine, syncPlanListFade } from "./plan-card";
import type { PlanState } from "../../../shared/chat/dashboard/dashboard-model";
import { AnswersSource } from "./answers-side";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { FeedCard } from "./feed-card";
import { TinySource } from "./tiny-source";
import { ReminderSource } from "./reminder-source";
import { mergedSubs, planReply, replyLead, replyTargetFor, subReachable } from "./feed-reply";
import { WAITS_IN_ITS_CHAT } from "../../../shared/chat/dashboard/jarvis-feed";
import { sendToSub } from "./sub-composer";
import { buildRevisionPrompt, sendRevision } from "../drafts-revise";
import { askInstruction, askRoute, buildCheckPrompt } from "../../../shared/chat/dashboard/draft-ask-model";
import { handleOf } from "../../../shared/message-draft-utils";
import { PicksCard } from "./picks-card";
import { fillRunAges, TestProgressCard } from "./test-progress-card";
import { UsageCard } from "./usage-card";
import { FeaturesCard } from "./features-card";
import { featuresDeps } from "./features-wiring";
import { inCardTranscript, outsideCardTranscript } from "./chat-card-transcript";
import type { FeaturesDeps } from "./features-card";
import { fillShortAgo } from "./features-html";
import { DoneHistory } from "./done-history";
import { SubKinds } from "./sub-kinds";
import { showsSubs } from "../main-chat";
import { collectSubItems, projectChatItems, scopedSubItems } from "./subs-source";
import { loadHiddenSessions } from "../sessions-helpers";
import { fetchSubCards } from "../../../shared/chat/subchat-cards";
import type { SubCardItem } from "../../../shared/chat/dashboard/subs-model";
import { CHAT_VIEW_CHANGED, dashboardLayout, readOpenSubAs, readSections, type DashLayout } from "./chat-view-pref";
import { PHONE_VIEW, PhonePages } from "./phone-pages";
import { waitsOnJoe } from "../../../shared/chat/dashboard/phone-counts";
import { onSubchatsChange } from "../permission-modal/gating";
import { isMobileViewport, onMobileViewportChange } from "../../../shared/mobile-viewport";
import { PreviewTiles } from "./preview-tiles";
import { AttachmentImages } from "./attachment-images";
import { ATTACHMENT_SETTLED_EVENT } from "../../../shared/chat/attachment-hydrator";
import { handleFileRowEvent } from "./file-row-preview";
import { QuickViews } from "./quick-views";
import { invoke } from "../../../shared/ipc";
import { getSettings } from "../../../shared/state";
import { getTransport, isRemote } from "../../../shared/transport";
import { PREVIEW_OPEN_EVENT } from "../../../shared/chat/chat-preview-card";
import type { MessageDraft, RodgeDraftPointer } from "../../../types/ipc.generated";
import { readRodgeDrafts } from "./rodge-list";
import { draftIdsOf, type DraftStoreSide } from "../../../shared/chat/dashboard/drafts-model";
import { ACTIVE_QUESTION_EVENT, activeCardFor } from "../permission-modal/question-state";
import { feedPending, markFeedUploaded } from "./feed-legacy-marks";
import { attachSubHover } from "./sub-hover";
import { JarvisSource } from "./jarvis-source";
import { ProjectFeeds } from "./project-feeds";
import { ProjectsCardPops } from "./projects-card-pops";
import { openProject, pickAndOpenProject } from "./open-project";
import { onRetainedChatDropped } from "../chat-pane-cache";
import type { JarvisParkedDraft, ProjectsState } from "../../../shared/chat/dashboard/jarvis-model";
import { hydrateProjectTechIcons } from "../../../shared/projects";
import { scopeOf } from "./project-scope-source";
import { renderScopeHead } from "./project-scope-head";
import { leaveProjectPage, PROJECT_PAGE_EVENT } from "../project-page";
import type { ProjectScope } from "../../../shared/chat/dashboard/project-scope";
import "./chat-dashboard.css";
import "./dashboard-extras.css";
import "./project-scope-head.css";

/** How often the Plan card's age text is re-read; a label changes once a minute, so a quarter
 *  minute keeps "now" from lingering past its minute. */
const AGO_TICK_MS = 15_000;

/** Set on the pane while the dashboard shows; on "dashboard" the CSS hides the transcript off it. */
export const DASH_ATTR = "data-chat-view";

/** The chat is a project's main chat, not a sub: its Plan card lists the subs as features. */
function isDashboardMainChat(sid: string | null | undefined): boolean {
  if (!sid) return false;
  const inst = state.sessions.find((x) => x.session_id === sid);
  return !inst?.subchat_of && showsSubs(sid, state.sessions);
}

/** This window's put-aside new-chat drafts as the Jarvis Feed's cards read them. */
function parkedDraftsOf(list: readonly ParkedDraft[]): JarvisParkedDraft[] {
  return list.map((d) => ({ id: d.placeholderId, projectName: d.projectName, text: loadDraft(d.placeholderId), at: d.parkedAt ?? 0 }));
}

/** The chat is the Jarvis chat: it draws the Projects card (jarvis-model.ts) and every project's asks in its Feed (jarvis-feed.ts). */
function isJarvisChat(sid: string | null | undefined): boolean {
  return !!sid && !!state.sessions.find((x) => x.session_id === sid)?.jarvis;
}

/** `chatId` is a listed chat that is neither `rootId` nor one of its subs at any depth. */
function outsideTree(chatId: string, rootId: string | null | undefined): boolean {
  let inst = state.sessions.find((s) => s.session_id === chatId);
  if (!inst) return false;
  // The seen set stops a sub cycle a broken list could hold.
  for (const seen = new Set<string>(); inst && !seen.has(inst.session_id); ) {
    if (inst.session_id === rootId) return false;
    seen.add(inst.session_id);
    const parent: string | null | undefined = inst.subchat_of;
    inst = parent ? state.sessions.find((s) => s.session_id === parent) : undefined;
  }
  return true;
}

export class ChatDashboard {
  /** How long after a failed drafts store read the next one may run. A static
   *  so a test can shorten it. */
  static draftRetryMs = 5000;
  readonly el: HTMLElement;
  /** The project page's head (project-scope-head.ts); hidden while the dashboard shows Jarvis's own screen. */
  private readonly scopeEl: HTMLElement;
  private readonly stripEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  /** The overlay Plan card windows open in: over the body, inside the dashboard's own box. */
  private readonly stageEl: HTMLElement;
  private readonly leftEl: HTMLElement;
  private readonly rightEl: HTMLElement;
  private readonly zoneEls = new Map<ZoneId, { el: HTMLElement; html: string }>();
  private stripHtml = "";
  private ui: DashUi = initialUi();
  /** The Plan zone's last derive: the pager steps through its jobs. */
  private plan: PlanState | null = null;
  /** When this view saw the last turn end: live rows can carry no stamp, so
   *  the idle footer's "since" comes from here when it is later. */
  private idleAt: number | null = null;
  /** A main chat's resting line ("Idle since 04:20 PM"), drawn above the message box (placeIdle). */
  private idleEl: HTMLElement | null = null;
  /** The chat sheet's status icon, in the message box while the setting is on (status-icon.ts). */
  private statusIcon: StatusIcon | null = null;
  /** The chat sheet that holds the live transcript while the setting is on (chat-sheet.ts). */
  private sheet: ChatSheet | null = null;
  /** The status line in the open sheet's foot; it holds the thinking bar while the sheet is up. */
  private nowLine: SheetNowLine | null = null;
  /** The "Started sub" rows the open sheet draws in the transcript (sub-rows.ts). */
  private subRows: SubRows | null = null;
  /** The sub pane beside the open sheet and the click that opens it (sub-split.ts). */
  private subSplit: SubSplit | null = null;
  /** How many subs run right now: the phone's tab counts them. */
  private subsWorking = 0;
  private wasBusy = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private barObserver: MutationObserver | null = null;
  /** The chat's status line, and where it lives when the Plan card is not drawn. Both belong to the
   *  pane's chrome, which is rebuilt on every open, so a kept dashboard finds them again (adopt). */
  private bar: HTMLElement | null;
  private barHome: HTMLElement | null;
  private disposed = false;
  /** Off screen but alive (park): the sources keep reading, nothing draws until adopt. */
  private parked = false;
  /** Scroll offsets inside the dashboard when it was parked, put back when it is adopted. */
  private parkedScroll: { n: HTMLElement; top: number; left: number }[] = [];
  /** Patches the Plan card's ages in place; no redraw, so no motion replays. */
  private agoTimer: ReturnType<typeof setInterval> | null = null;
  /** What the daemon remembers for the chat's answers, read by the Feed's derive (answers-side.ts). */
  private readonly answers: AnswersSource;
  /** The Feed zone keeps its rows inside its own host (feed-card.ts). */
  private readonly feed: FeedCard;
  private readonly tiny: TinySource;
  /** The reminder cards the daemon's clock wrote (reminder-source.ts). */
  private readonly reminders: ReminderSource;
  /** The Autopilot picks card (picks-card.ts). */
  private readonly picks: PicksCard;
  /** The Test progress card (test-progress-card.ts). */
  private readonly tests: TestProgressCard;
  /** The Jarvis chat's desktop Usage card (usage-card.ts): fills the zone's host while it is drawn. */
  private readonly usage = new UsageCard();
  /** A main chat's feature lines in the Plan card (features-card.ts), the finished subs the daemon still
   *  knows (done-history.ts) and the kinds it stored on the subs. */
  private readonly features: FeaturesCard;
  private readonly featureDeps: FeaturesDeps;
  private readonly doneHistory: DoneHistory;
  private readonly subKinds: SubKinds;
  private lastInput: DashboardInput | null = null;
  /** The Jarvis chat's queue of asks (jarvis-source.ts); made on the first draw of a Jarvis chat, never for another. */
  private jarvis: JarvisSource | null = null;
  /** Every other project's own Feed rows, read from its main chat's transcript (project-feeds.ts); the Jarvis chat's only. */
  private projectFeeds: ProjectFeeds | null = null;
  /** The desktop Projects card's panels, wired to its slot while the slot lives. */
  private projectPops: ProjectsCardPops | null = null;
  /** The phone's two swipe pages (phone-pages.ts); null on the desktop. */
  private readonly phone: PhonePages | null = null;
  /** The rows from above the loaded history page (history-prefix-source.ts). */
  private readonly history: HistoryPrefixSource;
  /** Settles open question cards no daemon prompt answers for (question-liveness.ts). */
  private readonly liveness: QuestionLiveness;
  /** When each sub last finished, from the main chat's finish cards. */
  private finishedAt: ReadonlyMap<string, number> = new Map();
  private finishedSig = "";
  /** The Previews tab's list and tiles (preview-tiles.ts). */
  private readonly previews: PreviewTiles;
  /** The Images tab's gallery collection and thumbnails (attachment-images.ts). */
  private readonly images: AttachmentImages;
  /** The quick-view buttons (quick-views.ts). */
  private readonly quickViews: QuickViews;
  /** The drafts store as last read, for the Feed's draft rows (drafts-model.ts). */
  private draftStore: DraftStoreSide | undefined;
  /** The draft ids the chat's rows named at the last read: a new one reads again.
   *  Null until the first read, which runs even with no draft row in view, since
   *  the chat's drafts can sit on an older history page. */
  private draftSig: string | null = null;
  /** After a failed read, when to try again (a read is cheap, a loop is not). */
  private draftRetryAt = 0;
  /** Reads failed in a row. A chat the daemon does not know (a paired
   *  machine's mirrored one) fails every time, so retries stop after a few. */
  private draftFails = 0;
  /** Numbers each store read, so an older read that answers late never
   *  replaces a newer one. */
  private draftReq = 0;
  private unlistenDrafts: (() => void) | null = null;
  private draftsTimer: ReturnType<typeof setTimeout> | null = null;
  /** The Jarvis Feed's draft cards of other projects: the drafts store is per project, so each writing chat's store is read for them. */
  private foreignDrafts: MessageDraft[] = [];
  private foreignChats: string[] = [];
  private foreignSig = "";
  private foreignReq = 0;
  private foreignRetryAt = 0;
  /** rodge's waiting Gmail drafts as pointer rows, for the Feed's rodge cards (rodge-drafts-model.ts). */
  private rodgeList: RodgeDraftPointer[] = [];
  /** The window got its focus back: rodge's list is read again, since a draft may have been sent or written in Gmail meanwhile. */
  private readonly onWindowFocus = (): void => void this.loadRodge(false);
  private readonly onFlushed = (): void => this.schedule();
  /** A card settled by a click on it (sessions.ts): drop it from the derive now, whichever page of history holds its row. */
  private readonly onSettled = (e: Event): void => {
    const d = (e as CustomEvent<{ sessionId?: string; id?: string }>).detail;
    if (!d?.id || d.sessionId !== this.renderer.sessionId) return;
    this.liveness.settled.add(d.id);
    this.schedule();
  };
  private readonly onDocClick = (e: MouseEvent): void => {
    if (this.parked) return;
    // A project's lines close on a click anywhere but the Projects card's own controls and lines.
    if (this.ui.jvOpen !== null && !(e.target as Element).closest?.(".jv-open, [data-act^='jv-']")) {
      this.ui.jvOpen = null;
      this.render();
    }
    const strip = (e.target as Element).closest?.<HTMLElement>(".cdash-strip");
    if (!this.ui.earlierOpen || (strip && strip === this.stripEl)) return;
    this.ui.earlierOpen = false;
    this.render();
  };
  private readonly onKey = (e: KeyboardEvent): void => {
    if (this.parked) return;
    if (e.key === "Escape" && this.ui.earlierOpen) {
      this.ui.earlierOpen = false;
      this.render();
    } else if (e.key === "Escape" && this.ui.planList && this.ownsFocus()) {
      // Only Esc meant for the dashboard: not one pressed in the composer or a
      // modal. A window holds one dashboard (attachChatDashboard disposes the
      // last), so no hidden chat's list closes with it.
      this.act("plan-list", this.el);
    }
  };

  /** The pane this dashboard draws into. A kept Jarvis dashboard moves to the new pane when the Sessions view is
   *  rebuilt around it (adopt), so everything that needs the pane reads it from here, never a captured copy. */
  pane: HTMLElement;

  constructor(pane: HTMLElement, readonly renderer: ChatRenderer, readonly layout: DashLayout = "desktop") {
    this.pane = pane;
    this.el = document.createElement("div");
    this.el.className = "cdash";
    this.el.innerHTML = `<div class="cdash-scope" hidden></div><div class="cdash-strip" hidden></div><div class="cdash-body"><div class="cdash-grid"><div class="cdash-col cdash-left"></div><div class="cdash-col cdash-right"></div></div></div>`;
    this.scopeEl = this.el.querySelector(".cdash-scope")!;
    this.stripEl = this.el.querySelector(".cdash-strip")!;
    this.bodyEl = this.el.querySelector(".cdash-body")!;
    // The overlay a Plan card line's window opens in (open-sub-windows.ts); it follows the lines as the body scrolls.
    this.stageEl = document.createElement("div");
    this.stageEl.className = "cdash-fwstage";
    this.el.appendChild(this.stageEl);
    this.bodyEl.addEventListener("scroll", () => this.features.reposition(), { passive: true });
    this.leftEl = this.el.querySelector(".cdash-left")!;
    this.rightEl = this.el.querySelector(".cdash-right")!;
    this.bar = pane.querySelector<HTMLElement>(".session-thinking");
    this.answers = new AnswersSource({ sessionId: () => renderer.sessionId, onChange: () => this.schedule() });
    this.tiny = new TinySource({
      sessionId: () => renderer.sessionId ?? null,
      // The Jarvis chat's Feed holds every project's asks, so it reads every chat's yes/no questions too.
      everyChat: () => isJarvisChat(renderer.sessionId),
      schedule: () => this.schedule(),
      unsent: (id) => this.feed.restoreTiny(id),
    });
    this.reminders = new ReminderSource({ sessionId: () => renderer.sessionId ?? null, schedule: () => this.schedule(), unsent: (key) => this.feed.restoreReminder(key) });
    this.feed = new FeedCard({
      tiny: this.tiny,
      reminders: this.reminders,
      sessionId: () => renderer.sessionId ?? null,
      projectId: () => state.sessions.find((s) => s.session_id === renderer.sessionId)?.project_id ?? null,
      jarvis: () => isJarvisChat(renderer.sessionId),
      parkedDrafts: {
        open: (id) => void import("../pending-flow").then((m) => m.openParkedDraft(this.pane, id)),
        discard: (id) => void import("../pending-flow").then((m) => { m.discardParkedDraft(id); this.schedule(); }),
      },
      task: (id) => this.subKinds.tasks.get(id) ?? "",
      previews: () => this.previews.list,
      openSub: async (subId) => {
        // On the Jarvis chat a card can come from another project's chat (a tiny yes/no it asked): that opens as a chat.
        // Jarvis's own subs, at any depth, and a sub not listed yet still open as subs.
        if (isJarvisChat(renderer.sessionId) && outsideTree(subId, renderer.sessionId)) {
          const { openChatById } = await import("../session-controls");
          openChatById(subId);
          return;
        }
        const { subchatNavFor } = await import("../active-session");
        await subchatNavFor(this.pane).open(subId);
      },
      schedule: () => this.schedule(),
      decorate: (root) => this.decorate(root),
      mountPreviews: () => this.previews.mount(this.el),
      reply: (row, sent, answer) => this.replyToRow(row, sent, answer),
      legacy: (sid) => ({ keys: feedPending(sid), done: () => markFeedUploaded(sid) }),
      drafts: () => this.cardDrafts(),
      refreshDrafts: () => this.refreshDrafts(),
      askDraft: {
        hint: (card) => askRoute(card.draft.origin_session_id, renderer.sessionId ?? "", state.sessions).hint,
        send: (card, note, body) => {
          const here = renderer.sessionId ?? "";
          // A writer that is closed leaves the ask to this chat: the prompt carries the whole text, so either can act on it.
          const route = askRoute(card.draft.origin_session_id, here, state.sessions);
          const text = buildRevisionPrompt(
            { topic: card.draft.topic, handle: handleOf(card.variant), version: card.version || 1, body, selection: "" },
            askInstruction(note),
          );
          return sendRevision(route.to, here, text);
        },
        check: (card, body, thenSend) => {
          const here = renderer.sessionId ?? "";
          const route = askRoute(card.draft.origin_session_id, here, state.sessions);
          const text = buildCheckPrompt({ topic: card.draft.topic, handle: handleOf(card.variant), version: card.version || 1, body }, thenSend);
          return sendRevision(route.to, here, text);
        },
      },
      rodgeDrafts: () => this.rodgeList,
      refreshRodge: () => void this.loadRodge(true),
    });
    this.picks = new PicksCard({
      sessionId: () => renderer.sessionId ?? null,
      schedule: () => this.schedule(),
      // The owner twice: a gone owner must not fall back to a sub, which cannot act on a pick.
      send: (text, ownerId) => sendRevision(ownerId, ownerId, text),
    });
    this.tests = new TestProgressCard({ sessionId: () => renderer.sessionId ?? null, schedule: () => this.schedule() });
    this.previews = new PreviewTiles({ sessionId: () => renderer.sessionId ?? null, schedule: () => this.schedule() });
    this.subKinds = new SubKinds(() => this.schedule());
    this.featureDeps = featuresDeps({
      pane: () => this.pane,
      renderer,
      previews: () => this.previews.list,
      drawn: () => this.previews.mount(this.el),
      input: () => this.lastInput,
      openAs: () => readOpenSubAs(getSettings()),
      stage: () => this.stageEl,
      sheet: () => this.layout === "pages" || isMobileViewport(),
      mount: (root) => this.previews.mount(root),
      // `tasks` has an entry once the sub's read landed: before that the card says nothing, after it a refused read (a paired machine) is "none here".
      firstMessage: (id) => (this.subKinds.tasks.has(id) ? this.subKinds.messages.get(id) ?? null : undefined),
    });
    this.features = new FeaturesCard(this.featureDeps);
    this.doneHistory = new DoneHistory({ sessionId: () => renderer.sessionId ?? null, changed: () => this.schedule() });
    this.images = new AttachmentImages(renderer);
    this.quickViews = new QuickViews({ sessionId: () => renderer.sessionId ?? null, schedule: () => this.schedule() });
    this.barHome = this.bar?.parentElement ?? null;
    this.history = new HistoryPrefixSource(renderer, () => this.schedule());
    this.liveness = new QuestionLiveness({
      sessionId: () => renderer.sessionId ?? null,
      mirrored: () => !!state.sessions.find((s) => s.session_id === renderer.sessionId)?.machine,
      peerOnline: () => state.sessions.find((s) => s.session_id === renderer.sessionId)?.machine?.online === true,
      onScreenId: () => (renderer.sessionId ? activeCardFor(renderer.sessionId)?.id ?? null : null),
      skipMarksPendingSince: () => renderer.sidesPendingSince,
      settle: async (card) => {
        const sid = renderer.sessionId;
        if (!sid || !card.id) return;
        const { settleQuestionCard } = await import("../permission-modal/dismiss-open-questions");
        if (await settleQuestionCard(renderer, sid, card.id, cardQuestionTexts(card), card.id)) flushRenderNow(renderer);
      },
      changed: () => this.schedule(),
    });

    // The cards are the transcript's own, so they get the transcript's own
    // click handlers for what they carry: copy buttons, detail links, file refs,
    // tables, commit refs, and the chips in Joe's own message. The Plan card's Chat view is left out:
    // it holds another chat's transcript, whose own renderer already handles these.
    const onCards = <K extends "click" | "keydown" | "contextmenu">(type: K, handle: (e: HTMLElementEventMap[K]) => void): void =>
      this.el.addEventListener(type, (e) => {
        if (!inCardTranscript(e.target)) handle(e);
      });
    onCards("click", handleCopyClick);
    onCards("click", handleAttachmentClick);
    onCards("click", handlePastedLogClick);
    onCards("click", handleSlashClick);
    onCards("click", handleCommitRefClick);
    onCards("keydown", handleCommitRefKeydown);
    onCards("click", handleDrillClick);
    onCards("click", handleDrillAnchorClick);
    // Before the shared handlers: a Links and files row opens in the Preview panel.
    onCards("click", (e) => handleFileRowEvent(e, () => renderer.sessionId ?? null));
    onCards("keydown", (e) => handleFileRowEvent(e, () => renderer.sessionId ?? null));
    onCards("click", handleFileRefClick);
    onCards("contextmenu", handleFileRefContextMenu);
    // Its cards are the transcript's rows, so "Shown badly" finds them in the same list.
    onCards("contextmenu", createShownBadlyContextMenu(() => this.renderer));
    onCards("keydown", handleFileRefKeydown);
    onCards("click", handleTableFullscreen);
    // An image in a card opens the chat-wide gallery, like one in the transcript.
    onCards("click", createHandleBlockImageClick(renderer));
    onCards("click", (e) => this.onClick(e));
    // On an earlier plan the Plan card's foot is the way back. The chat's own
    // status line may sit inside it, and its click would open its detail
    // block, so this runs first, on the way down.
    this.el.addEventListener("click", (e) => {
      const away = (e.target as HTMLElement).closest<HTMLElement>(".cdash-status.is-away");
      if (!away) return;
      e.stopPropagation();
      e.preventDefault();
      this.act("plan-current", away);
    }, true);
    this.el.addEventListener("input", (e) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement) || !t.closest(".cdash-pl-search")) return;
      this.ui.planSearch = t.value;
      const card = t.closest<HTMLElement>(".cdash-plan");
      if (card) {
        filterPlanList(card, t.value);
        syncPlanListFade(card);
      }
    });
    this.el.addEventListener("scroll", (e) => {
      const t = e.target as HTMLElement;
      if (t.classList?.contains("cdash-pl")) syncPlanListFade(t.closest<HTMLElement>(".cdash-plan") ?? t);
    }, true);
    this.el.addEventListener("keydown", (e) => {
      const t = e.target as HTMLElement;
      if ((e.key === "Enter" || e.key === " ") && t.matches(".cdash-status.is-away")) {
        e.preventDefault();
        this.act("plan-current", t);
      } else if ((e.key === "Enter" || e.key === " ") && t.matches("[data-act='strip-expand']")) {
        e.preventDefault();
        this.act("strip-expand", t);
      } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key) && t.matches(".cdash-ltab")) {
        this.tabKey(e, t);
      } else if ((e.key === "Enter" || e.key === " ") && t.matches(".pf-row")) {
        // The feature line is a div with a button's role: Enter and Space open it, and Space is not typed into the composer.
        e.preventDefault();
        e.stopPropagation();
        this.act(t.dataset.act ?? "pf-feat", t);
      } else if (e.key === " " && t.matches(".cdash-links button, .cdash-plan .pf-host button")) {
        // Space presses the focused feature line or Attachments tab and row; stopping it here keeps the composer's stray-input
        // relay (a document listener) from typing the space into the message box and cancelling the click.
        e.stopPropagation();
      }
    });
    document.addEventListener("click", this.onDocClick, true);
    document.addEventListener("keydown", this.onKey);
    window.addEventListener(ACTIVE_QUESTION_EVENT, this.onFlushed);
    window.addEventListener(QUESTION_SETTLED_EVENT, this.onSettled);
    window.addEventListener(ATTACHMENT_SETTLED_EVENT, this.onFlushed);
    window.addEventListener(PROJECT_PAGE_EVENT, this.onFlushed);

    const msgs = pane.querySelector<HTMLElement>(".session-messages");
    if (msgs) msgs.before(this.el);
    else pane.appendChild(this.el);
    pane.setAttribute(DASH_ATTR, layout === "pages" ? PHONE_VIEW : "dashboard");
    if (layout === "pages") {
      this.phone = new PhonePages({
        pane, dash: this.el, left: this.leftEl, right: this.rightEl,
        onDropped: () => { if (current?.dash === this) detachChatDashboard(); else this.dispose(); },
      });
    }

    this.observeBar();
    renderer.onFlushed = this.onFlushed;
    this.startAgoTimer();
    // The phone hides the transcript too until the sheet takes it over (phone-pages.css).
    builtHidden.add(renderer);
    void this.previews.subscribe();
    void this.picks.subscribe();
    void this.tests.subscribe();
    void this.subscribeDrafts();
    window.addEventListener("focus", this.onWindowFocus);
    void this.loadRodge(false);
    this.render();
  }

  private startAgoTimer(): void {
    if (this.agoTimer !== null) clearInterval(this.agoTimer);
    this.agoTimer = setInterval(() => {
      fillShortAgo(this.el);
      fillRunAges(this.el);
    }, AGO_TICK_MS);
  }

  private observeBar(): void {
    this.barObserver?.disconnect();
    this.barObserver = null;
    if (!this.bar || typeof MutationObserver === "undefined") return;
    // The status line shows and hides itself (session-thinking-bar.ts); a
    // running turn with no plan yet still gets a Plan card to host it.
    // Its Stop button's `hidden` also flips when messages get held, which
    // decides whether the line may leave the composer (see barMayMove). Its
    // `busy` class is what the foot reads (see barBusy).
    this.barObserver = new MutationObserver(() => this.schedule());
    this.barObserver.observe(this.bar, { attributes: true, attributeFilter: ["hidden", "class"], subtree: true });
  }

  /** The Jarvis chat's dashboard, desktop or phone, outlives a visit to another chat or a project page
   *  (park, then adopt on the way back): rebuilding it re-reads the queue and replays every
   *  project's transcript, which was the second Joe waited on each return (2026-12-28, and the phone's
   *  again 2026-12-29: its project page is the stats page, which takes the pane). */
  keepable(): boolean {
    return !this.disposed && isJarvisChat(this.renderer.sessionId);
  }

  /** Takes the dashboard off screen without stopping it. Its sources stay subscribed, so the
   *  return draws from live data at once; the pieces tied to the pane's chrome (the sheet, the
   *  status icon, the idle line) go, because that chrome is rebuilt for the next chat. */
  park(): void {
    if (this.parked || this.disposed) return;
    // Read while still on screen: a detached element reports no scroll.
    if (this.el.isConnected) {
      this.parkedScroll = [this.el, ...this.el.querySelectorAll<HTMLElement>("*")]
        .filter((n) => n.scrollTop > 0 || n.scrollLeft > 0)
        .map((n) => ({ n, top: n.scrollTop, left: n.scrollLeft }));
    }
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    // Nothing on screen to tick: adopt starts the ages again, and the Usage card's countdowns wait for a hover.
    if (this.agoTimer !== null) clearInterval(this.agoTimer);
    this.agoTimer = null;
    this.usage.stopTick();
    this.parked = true;
    // Its panels hang off the document, beside the card, so they would stay up over the next chat.
    this.projectPops?.close();
    this.dropChromeParts();
    this.barObserver?.disconnect();
    this.barObserver = null;
    if (this.renderer.onFlushed === this.onFlushed) this.renderer.onFlushed = null;
    // The phone's dashboard lives inside the pages' body, which leaves with it.
    if (this.phone) this.phone.park();
    else this.el.remove();
    if (!this.pane.querySelector(".cdash")) this.pane.removeAttribute(DASH_ATTR);
    if (current?.dash === this) current = { ...current, dash: null };
    if (kept && kept !== this) kept.dispose();
    kept = this;
    watchKeptRendererDrops();
  }

  /** Whether this parked dashboard can be put into `pane`: its own pane, or (desktop only; the phone's pages hold
   *  the old pane's body) a new one after the Sessions view was rebuilt and the old pane left the document. */
  canAdoptInto(pane: HTMLElement): boolean {
    return this.pane === pane || (this.phone === null && !this.pane.isConnected);
  }

  /** Puts a parked dashboard back into its pane, whose chrome was just rebuilt for the chat, or into the
   *  `into` pane that replaced it (see canAdoptInto). */
  adopt(into: HTMLElement = this.pane): void {
    if (!this.parked || this.disposed) return;
    this.parked = false;
    this.pane = into;
    this.bar = this.pane.querySelector<HTMLElement>(".session-thinking");
    this.barHome = this.bar?.parentElement ?? null;
    this.observeBar();
    if (this.phone) this.phone.adopt();
    else {
      const msgs = this.pane.querySelector<HTMLElement>(".session-messages");
      if (msgs) msgs.before(this.el);
      else this.pane.appendChild(this.el);
    }
    this.pane.setAttribute(DASH_ATTR, this.layout === "pages" ? PHONE_VIEW : "dashboard");
    this.renderer.onFlushed = this.onFlushed;
    builtHidden.add(this.renderer);
    this.startAgoTimer();
    this.render();
    for (const s of this.parkedScroll) {
      if (!this.el.contains(s.n)) continue;
      s.n.scrollTop = s.top;
      s.n.scrollLeft = s.left;
    }
    this.parkedScroll = [];
  }

  /** The pieces that live in the pane's chrome rather than in the dashboard: dispose and park drop them. */
  private dropChromeParts(): void {
    this.nowLine?.dispose();
    this.nowLine = null;
    this.sendBarHome();
    this.idleEl?.remove();
    this.idleEl = null;
    this.subSplit?.dispose();
    this.subSplit = null;
    this.subRows?.dispose();
    this.subRows = null;
    this.sheet?.dispose();
    this.sheet = null;
    this.statusIcon?.dispose();
    this.statusIcon = null;
    this.pane.removeAttribute("data-chat-sheet");
  }

  /** Coalesces a burst of flushes into one derive. setTimeout, not rAF, for the
   *  same reason as flush-scheduler.ts: rAF stalls in a hidden window. */
  schedule(): void {
    // A parked dashboard draws once, on adopt, from whatever its sources hold by then.
    if (this.timer !== null || this.disposed || this.parked) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.render();
    }, 0);
  }

  /** The status line is up and says a turn runs. session-thinking-bar.ts decides
   *  (its `busy` class) and is the one authority: the foot's resting line and this
   *  flag read the same fact, so the foot never says "idle" beside a running line.
   *  The line is also up, not busy, to anchor held messages ("Waiting to send");
   *  that is no status, so the foot keeps its own line then. */
  private barBusy(): boolean {
    return !!this.bar && !this.bar.hasAttribute("hidden") && this.bar.classList.contains("busy");
  }

  /** The running line may sit in the Plan card. Held messages pin it above the
   *  message box: their list opens out of the line itself (held-messages-render.ts)
   *  and belongs by the composer they are sent from. The foot then draws nothing,
   *  so one status line shows, not two. */
  private barMayMove(): boolean {
    if (!this.bar || this.bar.hasAttribute("hidden")) return false;
    return !state.heldMessages?.hasItemsForActive();
  }

  render(): void {
    if (this.disposed || this.parked) return;
    // The pane was rebuilt for another chat (selectSession wipes it): this
    // dashboard is gone with it, so stop listening. The Jarvis one is kept for the way back.
    if (!this.el.isConnected) {
      if (this.keepable()) this.park();
      else this.dispose();
      return;
    }
    // A history replay flushes once per chunk; drawing those half-built states
    // would flash zones the finished replay drops. Its last flush lands after
    // `hydrating` clears, so nothing is missed.
    if (this.renderer.hydrating) return;
    const busy = this.barBusy();
    const now = Date.now();
    if (this.wasBusy && !busy) this.idleAt = now;
    this.wasBusy = busy;
    // The zones read the chat's whole history (older rows rebuilt from the
    // transcript's digest); Joe's strip keeps to the loaded rows, whose pasted
    // images are whole, where the digest's large ones are elided.
    const rows = this.history.rows();
    this.ensureDrafts(rows.messages);
    // A card nothing can answer any more is settled, and read as skipped at once, and a card old on arrival
    // draws only once its read says it is held (question-liveness.ts): check first, so apply knows the cards.
    this.liveness.check(this.unreachableOpenCards(rows.messages, now), now);
    const messages = this.liveness.apply(rows.messages, AUQ_SKIPPED_TEXT, now);
    // A project's page: Jarvis's dashboard showing only that project's cards (project-scope.ts). The phone keeps Jarvis's own screen.
    const scope = this.projectScope();
    renderScopeHead(this.scopeEl, scope, { back: leaveProjectPage, stats: () => this.openStats() });
    const subItems = scope
      ? scopedSubItems(state.sessions, scope.chatIds, this.renderer.sessionId ?? "", this.finishedAt)
      : collectSubItems(this.renderer.sessionId ?? "", state.sessions, this.finishedAt);
    // A project's main chat always draws the merged Plan card, its Doing and its Done lines, whether or
    // not a sub is still going. So does a project's page.
    const mainChat = isDashboardMainChat(this.renderer.sessionId) || !!scope;
    if (mainChat) {
      this.subKinds.ensure(subItems.map((i) => i.id), new Set(subItems.filter((i) => i.planLine?.key).map((i) => i.id)));
      this.doneHistory.ensure(subItems.filter((i) => i.kind === "finished").map((i) => `${i.id}:${i.finishedAt ?? ""}`).sort().join(","));
    }
    let jarvis: DashboardInput["jarvis"];
    let projectFeeds: DashboardInput["projectFeeds"];
    if (isJarvisChat(this.renderer.sessionId)) {
      this.jarvis ??= new JarvisSource(() => this.schedule());
      this.jarvis.ensure();
      jarvis = { ...this.jarvis.side(state.sessions, this.phone !== null), parked: parkedDraftsOf(state.parkedDrafts) };
      this.ensureForeignDrafts(jarvis.asks);
      // The transcripts are on this PC: a phone window (or a paired machine's) reads none and keeps the queue's asks only.
      if (!isRemote() && this.phone === null) {
        this.projectFeeds ??= new ProjectFeeds(this.renderer.constructor as new (el: HTMLElement) => ChatRenderer, () => this.schedule());
        projectFeeds = this.projectFeeds.sync(jarvis.projects, this.renderer.sessionId);
      }
    } else {
      // This dashboard now shows another chat: stop reading the queue and the projects for it.
      this.jarvis?.dispose();
      this.jarvis = null;
      this.projectFeeds?.dispose();
      this.projectFeeds = null;
      this.ensureForeignDrafts(undefined);
    }
    const subsWaiting = mainChat ? this.subKinds.waiting(subItems.map((i) => i.id)) : undefined;
    this.subsWorking = subItems.filter((i) => i.kind === "working").length;
    this.refreshFinishTimes(subItems);
    this.feed.ensureLoaded();
    this.tiny.ensure();
    this.reminders.ensure();
    const input: DashboardInput = {
      tiny: this.tiny.side(),
      reminders: this.reminders.side(),
      messages,
      plans: rows.plans,
      // No status line here: whether a turn runs is unknown, which the Feed reads as still running.
      busy: this.bar ? busy : undefined,
      answers: this.answers.sideData(),
      // Not loaded yet is not "no subs": the Feed would call every handed-off sub gone.
      subs: state.sessions.some((s) => s.session_id === this.renderer.sessionId) ? subItems : undefined,
      projectChats: mainChat ? (scope ? projectChatItems("", state.sessions, loadHiddenSessions(), scope.key) : projectChatItems(this.renderer.sessionId ?? "", state.sessions, loadHiddenSessions())) : undefined,
      now,
      previews: this.previews.list,
      // Reading the gallery's collection walks every message, so a chat that switched the tab off skips it.
      images: sectionOn(readSections(getSettings()), "images") ? this.images.collect() : [],
      picks: this.picks.sideData(),
      testProgress: this.tests.sideData(),
      sessionId: this.renderer.sessionId,
      ended: !!state.sessions.find((s) => s.session_id === this.renderer.sessionId)?.ended_at,
      draftStore: this.draftStore,
      foreignDrafts: this.foreignDrafts,
      rodgeDrafts: this.rodgeList,
      sections: readSections(getSettings()),
      // Read with the same cached settings as `sections`, so the Feed's first draw already has Joe's placement.
      feedKinds: feedKindsOf(getSettings()),
      projectFeedKinds: projectFeedKindsOf(getSettings(), state.sessions.find((s) => s.session_id === this.renderer.sessionId)?.project_id),
      openCard: this.renderer.sessionId ? activeCardFor(this.renderer.sessionId) : null,
      feed: this.feed.marks(),
      // On the Jarvis chat the queue's first read is part of the Feed: before it, no asks is not "nothing needs Joe".
      feedLoading: !!this.renderer.sessionId && (this.renderer.historyPending || !this.feed.marksKnown() || !!jarvis?.loading || !!this.projectFeeds?.loading()),
      subCards: this.renderer.subCardPool,
      mainChat,
      jarvis,
      projectFeeds,
      projectScope: scope ?? undefined,
      doneHistory: mainChat ? this.doneHistory.data() : null,
      doneHistoryMore: mainChat && this.doneHistory.more(),
      subKinds: this.subKinds.kinds,
      subFeatures: this.subKinds.features,
      subsWaiting,
    };
    this.lastInput = input;
    const derived = deriveDashboard(input);
    if (rows.messages !== this.renderer.messages) derived.strip = deriveStrip({ messages: this.renderer.messages, plans: [] });
    this.applyUiRules(derived);
    const sheet = this.sheetOn();
    this.renderStripPart(derived, sheet);
    this.renderZones(derived, busy);
    this.renderFeed(derived);
    this.renderPicks(derived);
    this.renderTests(derived);
    this.renderUsage(derived);
    this.renderFeatures(derived);
    // The status icon replaces the status line above the box and the Plan card's foot, on the phone
    // too: the open sheet carries the line at its foot.
    this.placeBar(!this.phone && !sheet && this.barMayMove());
    this.placeIdle(derived, busy || sheet);
    this.syncStatusIcon(sheet, derived);
    this.syncSubRows(sheet, subItems);
    this.phone?.setCounts(waitsOnJoe(derived, input, this.feed.marksKnown()), this.subsWorking);
    this.phone?.drawn();
    const planEl = this.zoneEls.get("plan")?.el;
    if (planEl) syncPlanListFade(planEl);
    this.previews.ensureLoaded();
    this.picks.ensureLoaded();
    this.previews.mount(this.el);
    this.images.mount(this.el);
    this.quickViews.ensure(derived);
  }

  /** The project this Jarvis dashboard is scoped to, or null on Jarvis's own screen and for any other chat. */
  private projectScope(): ProjectScope | null {
    const page = state.projectPage;
    if (!page || this.phone !== null || isRemote() || !isJarvisChat(this.renderer.sessionId)) return null;
    return scopeOf(page, state.sessions, loadHiddenSessions());
  }

  /** The old project page, kept for the todos, ship state, usage and charts that have no place on the new one yet. */
  private openStats(): void {
    const page = state.projectPage;
    if (!page) return;
    void import("../project-dashboard/dashboard-page").then((m) => m.openDashboardPage(page.cwd, page.projectId));
  }

  /** The open question cards a click cannot bring back: reopening rebuilds a card from the
   *  loaded transcript, so only a card above the loaded page (a row of the history prefix)
   *  is out of reach once the daemon holds no prompt for it. A card past the lapse (question-liveness.ts
   *  `LAPSED_AFTER_MS`) is judged wherever it sits: nothing is left to answer it. */
  private unreachableOpenCards(messages: DashboardRows["messages"], now: number): DashboardRows["messages"] {
    const open = messages.filter(isOpenQuestion);
    if (open.length === 0) return open;
    const loaded = new Set(this.renderer.messages.filter((m) => m.kind === "question").map((m) => m.id));
    return open.filter((m) => !loaded.has(m.id) || isLapsed(m, now));
  }

  /** Joe's Dismiss on a stale missed-question line. The line goes at once (the same `settled` set a
   *  liveness verdict fills, so the Feed and the counts drop it too); the Skip mark follows. A paired
   *  machine's chat is hidden here only: its daemon, not this one, holds the prompt and writes the mark. */
  private async dismissQuestion(feat: string): Promise<void> {
    const r = this.renderer;
    const sid = r.sessionId;
    const id = feat.slice(QUESTION_LINE_PREFIX.length);
    if (!sid || !id) return;
    const card = this.history.rows().messages.find((m) => m.kind === "question" && m.id === id);
    this.liveness.settled.add(id);
    this.schedule();
    if (state.sessions.find((s) => s.session_id === sid)?.machine) return;
    const { dismissQuestionCardById } = await import("../permission-modal/dismiss-open-questions");
    if (await dismissQuestionCardById(r, sid, id, card ? cardQuestionTexts(card) : [])) flushRenderNow(r);
  }

  // ---- Draft rows of the Feed ----------------------------------------------------------

  /** Reads the drafts store whenever the chat names a draft the last read did
   *  not know, so a new draft shows the store's own version label at once. */
  private ensureDrafts(messages: DashboardRows["messages"]): void {
    const sid = this.renderer.sessionId;
    if (!sid) return;
    // Every row the Feed's draft rows read, those above the loaded page too: a draft
    // deleted from the store is told apart by its id being asked for.
    const ids = draftIdsOf(messages);
    const sig = ids.join(",");
    if (sig === this.draftSig || Date.now() < this.draftRetryAt) return;
    this.draftSig = sig;
    void this.loadDrafts(ids);
  }

  private async loadDrafts(ids: readonly string[]): Promise<void> {
    const sid = this.renderer.sessionId;
    if (!sid) return;
    const req = ++this.draftReq;
    try {
      const view = await invoke<{ drafts: MessageDraft[] }>("list_message_drafts", { sessionId: sid }, { background: true });
      if (this.disposed || req !== this.draftReq) return;
      this.draftFails = 0;
      this.draftStore = { drafts: Array.isArray(view?.drafts) ? view.drafts : [], ids: [...ids], sessionId: sid };
      this.schedule();
    } catch (err) {
      console.warn("[chat-dashboard] list_message_drafts failed", err);
      if (req !== this.draftReq || ++this.draftFails >= 3) return;
      const delay = ChatDashboard.draftRetryMs * 2 ** (this.draftFails - 1);
      this.draftSig = null;
      this.draftRetryAt = Date.now() + delay;
      setTimeout(() => this.schedule(), delay + 50);
    }
  }

  /** The drafts the Feed's cards look up: this chat's store, then the other projects' drafts the Jarvis Feed shows (its own copy of an id wins). */
  private cardDrafts(): readonly MessageDraft[] {
    const own = this.draftStore?.drafts ?? [];
    if (this.foreignDrafts.length === 0) return own;
    const have = new Set(own.map((d) => d.id));
    return [...own, ...this.foreignDrafts.filter((d) => !have.has(d.id))];
  }

  /** A card edit landed: this chat's store and, on the Jarvis Feed, the writing chats' stores are read again. */
  private refreshDrafts(): void {
    void this.loadDrafts(draftIdsOf(this.history.rows().messages));
    void this.loadForeignDrafts();
    this.projectFeeds?.refreshDrafts();
  }

  /** The Jarvis chat's queue names drafts of other projects: their stores are read when that set changes. */
  private ensureForeignDrafts(asks: readonly { kind: string; chatId: string; storeChat?: string; sourceId: string }[] | null | undefined): void {
    const own = this.renderer.sessionId;
    // A draft this chat's own sub wrote in another project sits in that project's store, read through `storeChat`.
    const storeOf = (a: { chatId: string; storeChat?: string }): string => a.storeChat ?? a.chatId;
    const drafts = (asks ?? []).filter((a) => a.kind === "draft" && a.sourceId && a.chatId && storeOf(a) && storeOf(a) !== own);
    const sig = drafts.map((a) => `${storeOf(a)}:${a.sourceId}`).sort().join(",");
    if (sig === this.foreignSig || (sig !== "" && Date.now() < this.foreignRetryAt)) return;
    this.foreignSig = sig;
    this.foreignChats = [...new Set(drafts.map(storeOf))];
    if (this.foreignChats.length === 0) this.foreignDrafts = [];
    else void this.loadForeignDrafts();
  }

  private async loadForeignDrafts(): Promise<void> {
    const chats = this.foreignChats;
    if (chats.length === 0) return;
    const req = ++this.foreignReq;
    const reads = await Promise.all(chats.map((sessionId) =>
      invoke<{ drafts: MessageDraft[] }>("list_message_drafts", { sessionId }, { background: true }).then((v) => (Array.isArray(v?.drafts) ? v.drafts : []), () => null)));
    if (this.disposed || req !== this.foreignReq) return;
    // A chat whose store could not be read keeps its earlier drafts; the next derive after the pause reads again.
    if (reads.some((r) => r === null)) {
      this.foreignSig = "";
      this.foreignRetryAt = Date.now() + ChatDashboard.draftRetryMs;
    }
    const fresh = reads.flatMap((r) => r ?? []);
    const older = reads.some((r) => r === null) ? this.foreignDrafts.filter((d) => !fresh.some((f) => f.id === d.id)) : [];
    this.foreignDrafts = [...fresh, ...older];
    this.schedule();
  }

  /** Reads rodge's waiting drafts (rodge-list.ts shares the call between chat windows). The Feed draws again only when the rows changed. */
  private async loadRodge(force: boolean): Promise<void> {
    let list = await readRodgeDrafts(force);
    if (this.disposed) return;
    // An unreadable rodge leaves no cards, except the ones open right now: words typed in one are not taken away
    // by a failed refresh, and its own Save or Send says what rodge answered.
    if (list === null) {
      const open = new Set(this.feed.openRodgeIds());
      list = this.rodgeList.filter((p) => open.has(p.id));
    }
    if (JSON.stringify(list) === JSON.stringify(this.rodgeList)) return;
    this.rodgeList = list;
    this.schedule();
  }

  /** A copy, a card edit or a later revise changes the store: read it again.
   *  Kebab, not the snake_case name the daemon publishes (see chat-draft-card.ts). */
  private async subscribeDrafts(): Promise<void> {
    try {
      const un = await getTransport().listen("message-drafts-changed", () => {
        if (this.draftsTimer !== null) return;
        this.draftsTimer = setTimeout(() => {
          this.draftsTimer = null;
          this.refreshDrafts();
        }, 150);
      });
      if (this.disposed) un();
      else this.unlistenDrafts = un;
    } catch (err) {
      console.warn("[chat-dashboard] listen(message-drafts-changed) failed", err);
    }
  }

  /** The Done lines of every day (done-history-modal.ts): the phone menu's History. */
  openHistory(): void {
    this.featureDeps.openHistory();
  }

  /** The instance list changed (sessions-wiring.ts's syncInstances): a sub's
   *  state, model or pin may have moved. */
  onSessionsChanged(): void {
    this.schedule();
  }

  /** Finish times come from the main chat's finish cards (the log outlives a
   *  restart), fetched again only when the set of finished subs changes. */
  private refreshFinishTimes(items: readonly SubCardItem[]): void {
    const sig = items.filter((i) => i.kind === "finished").map((i) => i.id).sort().join(",");
    if (sig === this.finishedSig) return;
    this.finishedSig = sig;
    const sid = this.renderer.sessionId;
    if (!sid || sig === "") return;
    void fetchSubCards(sid).then((cards) => {
      if (this.disposed) return;
      const times = new Map<string, number>();
      for (const c of cards) if (c.kind === "finish" && c.sub_id) times.set(c.sub_id, Math.max(times.get(c.sub_id) ?? 0, c.ts));
      this.finishedAt = times;
      this.schedule();
    });
  }

  private renderPicks(state: DashboardState): void {
    const zone = state.left.find((z) => z.id === "picks");
    const host = this.zoneEls.get("picks")?.el.querySelector<HTMLElement>(".pk-host") ?? null;
    if (zone && zone.id === "picks" && host) this.picks.update(host, zone.state);
    else this.picks.detach();
  }

  private renderTests(state: DashboardState): void {
    const zone = state.right.find((z) => z.id === "tests");
    const host = this.zoneEls.get("tests")?.el.querySelector<HTMLElement>(".tp-host") ?? null;
    if (zone && zone.id === "tests" && host) this.tests.update(host, zone.state);
    else this.tests.detach();
  }

  private renderUsage(state: DashboardState): void {
    const drawn = state.right.some((z) => z.id === "usage");
    const host = this.zoneEls.get("usage")?.el.querySelector<HTMLElement>(".ug-host") ?? null;
    if (drawn && host) this.usage.update(host);
    else this.usage.detach();
  }

  private renderFeatures(state: DashboardState): void {
    const zone = state.right.find((z) => z.id === "plan");
    const features = zone && zone.id === "plan" ? zone.state.features : null;
    const el = this.zoneEls.get("plan")?.el;
    if (el && features && !features.pending) this.features.update(el, features);
    else this.features.detach();
  }

  /** UI state that a new derive invalidates. */
  private applyUiRules(state: DashboardState): void {
    const plan = state.right.find((z) => z.id === "plan");
    this.plan = plan && plan.id === "plan" ? plan.state : null;
    const earlier = this.plan?.earlier ?? [];
    // An earlier plan that is gone (a reload of a shorter page) falls back to the current one.
    if (this.ui.planSel !== null && !earlier.some((j) => j.key === this.ui.planSel)) this.ui.planSel = null;
    if (earlier.length === 0) this.ui.planList = false;
    const count = state.strip?.messages.length ?? 0;
    if (this.ui.stripPick !== null && this.ui.stripPick >= count) this.ui.stripPick = null;
  }

  private renderStripPart(state: DashboardState, sheet: boolean): void {
    // The phone draws no strip: its chat opens as the chat sheet from the status icon, so the element stays hidden.
    if (this.phone) return;
    // The chat sheet shows Joe's messages (the whole transcript), so the strip is not drawn.
    const html = sheet ? "" : renderStrip(state.strip, this.ui);
    if (html === this.stripHtml) return;
    this.stripHtml = html;
    this.stripEl.hidden = html === "";
    this.stripEl.innerHTML = html;
    this.decorate(this.stripEl);
  }

  /** This chat's id and name, for the Plan card's missed-question lines. */
  private chatRef(): { id: string; name: string } | null {
    const sid = this.renderer.sessionId;
    return sid ? { id: sid, name: state.sessions.find((s) => s.session_id === sid)?.name ?? "" } : null;
  }

  private renderZones(state: DashboardState, busy: boolean): void {
    const ctx = { ui: this.ui, busy, quick: this.quickViews.has, idleAt: this.idleAt, previewOwner: this.previews.ownerName, chat: this.chatRef() };
    const live = new Set<ZoneId>();
    for (const [col, zones] of [[this.leftEl, state.left], [this.rightEl, state.right]] as const) {
      zones.forEach((z, i) => {
        live.add(z.id);
        const html = renderZone(z.id, z.state as never, ctx);
        let entry = this.zoneEls.get(z.id);
        if (!entry) {
          const el = document.createElement("div");
          el.className = "cdash-slot";
          el.dataset.zone = z.id;
          entry = { el, html: "" };
          this.zoneEls.set(z.id, entry);
          // A line's trail icons carry the chat menu's id; the hover card hangs on them. The slot
          // outlives its redraws, so it is wired once per slot.
          if (z.id === "plan") attachSubHover(el, this.features.hoverOf, { selector: ".pf-host .pf-ti[data-chat-menu-id]", idOf: (n) => n.dataset.chatMenuId });
          // A Feed card of a sub: its kind mark and its "From <sub>" link name the sub the same way.
          // A card of the chat's own, or of a sub with no Plan row, resolves to nothing and draws none.
          if (z.id === "jarvisProjects") {
            this.projectPops?.dispose();
            this.projectPops = new ProjectsCardPops(el);
          }
          if (z.id === "feed") attachSubHover(el, this.features.hoverOf, { selector: ".fd-row[data-chat-menu-id] .fd-kind, .fd-from[data-chat-menu-id]", idOf: (n) => n.closest<HTMLElement>("[data-chat-menu-id]")?.dataset.chatMenuId });
        }
        // A project's chats can change while its row's figures do not, so the panels read every pass's rows.
        if (z.id === "jarvisProjects") this.projectPops?.setRows((z.state as ProjectsState).rows);
        if (entry.html !== html) {
          // The Projects list scrolls inside its card and its rows take focus: a redraw keeps both.
          const keepProjects = z.id === "jarvisProjects" ? this.projectPops?.keep() : undefined;
          // Lift the status line out first: replacing the Plan card's HTML would
          // otherwise drop it from the document along with the old card.
          if (this.bar && entry.el.contains(this.bar)) this.sendBarHome();
          // A redraw mid-typing must not take the plan search box from under Joe.
          const active = document.activeElement;
          const caret = active instanceof HTMLInputElement && entry.el.contains(active) ? active.selectionStart : null;
          // The Links and files list scrolls inside its card: a redraw of the same tab
          // keeps Joe's place in it instead of jumping back to the top.
          const list = entry.el.querySelector<HTMLElement>(".cdash-llist");
          const listAt = list ? { tab: list.dataset.tab, top: list.scrollTop } : null;
          // The feature lines patch their own DOM inside a fixed host, so a redraw of the Plan card
          // carries it over: rebuilding it would drop an open line and a hover.
          const hosts = z.id === "plan" ? [".pf-host"].map((sel) => ({ sel, host: entry!.el.querySelector<HTMLElement>(sel) })) : [];
          const hostFocus = hosts.some((h) => h.host?.contains(active)) ? (active as HTMLElement) : null;
          // Moving a node out of the document resets the scroll offsets inside it.
          const hostScroll = hosts.flatMap((h) => [...(h.host?.querySelectorAll<HTMLElement>("*") ?? [])])
            .filter((n) => n.scrollTop > 0 || n.scrollLeft > 0)
            .map((n) => ({ n, top: n.scrollTop, left: n.scrollLeft }));
          entry.el.innerHTML = html;
          entry.html = html;
          for (const { sel, host } of hosts) {
            const fresh = host ? entry.el.querySelector<HTMLElement>(sel) : null;
            if (host && fresh) fresh.replaceWith(host);
          }
          for (const s of hostScroll) {
            s.n.scrollTop = s.top;
            s.n.scrollLeft = s.left;
          }
          hostFocus?.focus({ preventScroll: true });
          const redrawn = listAt && entry.el.querySelector<HTMLElement>(".cdash-llist");
          if (redrawn && redrawn.dataset.tab === listAt.tab) redrawn.scrollTop = listAt.top;
          this.decorate(entry.el);
          // The project icons arrive after the draw, as in the sidebar's list.
          if (z.id.startsWith("jarvis")) void hydrateProjectTechIcons(entry.el);
          // The rows were replaced: an open panel moves to its project's new row.
          keepProjects?.();
          if (z.id === "jarvisProjects") this.projectPops?.sync();
          if (z.id === "plan") {
            // The lines carry their age as data-ms: filled now, the tick keeps it current.
            fillShortAgo(entry.el);
            fillRunAges(entry.el);
            filterPlanList(entry.el, this.ui.planSearch);
            const input = entry.el.querySelector<HTMLInputElement>(".cdash-pl-search input");
            if (input && caret !== null) {
              input.focus();
              input.setSelectionRange(caret, caret);
            }
          }
        }
        if (col.children[i] !== entry.el) col.insertBefore(entry.el, col.children[i] ?? null);
      });
    }
    for (const [id, entry] of this.zoneEls) {
      if (live.has(id)) continue;
      if (this.bar && entry.el.contains(this.bar)) this.sendBarHome();
      if (id === "jarvisProjects") {
        this.projectPops?.dispose();
        this.projectPops = null;
      }
      entry.el.remove();
      this.zoneEls.delete(id);
    }
  }

  private renderFeed(state: DashboardState): void {
    const zone = state.left.find((z) => z.id === "feed");
    const host = this.zoneEls.get("feed")?.el.querySelector<HTMLElement>(".fd-host") ?? null;
    if (zone && zone.id === "feed" && host) this.feed.update(host, zone.state);
    else this.feed.detach();
  }

  /** Reply on a Feed row: the message box quotes it, and the next send goes where the row's writer
   *  is (feed-reply.ts): this chat, the sub alone, or this chat when the sub is closed or gone. */
  private replyToRow(row: FeedRow, sent: () => void, answer?: (text: string) => void): void {
    const composer = state.composer;
    const mainId = this.renderer.sessionId;
    if (!composer || !mainId) return;
    if (answer) {
      // A tiny yes/no is answered by its own channel (the answer reaches the asking chat through respond_tiny_question),
      // so the typed words are the card's answer and not a second message to the chat.
      const base = replyTargetFor(row, { to: "own", lead: "" }, { sendToSub: async () => {}, onSent: () => {} });
      composer.setReply({
        ...base, note: null, lead: null,
        sendTo: async (blocks) => {
          const text = blocks.map((b) => (b.type === "text" ? b.text : "")).join("\n").trim();
          if (!text) throw new Error("Type an answer first");
          answer(text);
        },
      });
      return;
    }
    const ask = row.ask;
    if (ask && !row.tiny) {
      // Another project's ask (the Jarvis chat's Feed): a question, permission or secret card is offered in this window
      // too, so Reply brings it up here; without it (not on screen, held behind another chat's slot) it opens that chat.
      // Anything else is a message to that chat, quoted the way a reply to this chat is.
      if (WAITS_IN_ITS_CHAT.has(ask.kind)) {
        void import("../permission-modal").then((p) => {
          if (ask.promptId && p.bringUpPrompt(ask.promptId)) return;
          void import("../session-controls").then((m) => m.openChatById(ask.chatId));
        });
        return;
      }
      const lead = replyLead(row.verdict || row.text);
      const base = replyTargetFor(row, { to: "sub", subId: ask.chatId, name: ask.projectName }, { sendToSub: async () => {}, onSent: sent });
      composer.setReply({
        ...base, note: `to ${ask.projectName}`,
        sendTo: (blocks) => {
          const [first, ...rest] = blocks;
          const quoted = first?.type === "text" ? [{ ...first, text: `${lead}\n\n${first.text}` }, ...rest] : [{ type: "text" as const, text: lead }, ...blocks];
          const cwd = String(state.sessions.find((s) => s.session_id === ask.chatId)?.cwd ?? (ask.cwd || "."));
          return sendToSub(ask.chatId, cwd, quoted, () => `${ask.projectName} is mid-turn. Your message goes out when it finishes.`);
        },
      });
      return;
    }
    const reachable = (id: string): boolean => subReachable(state.sessions.find((s) => s.session_id === id), mainId, mergedSubs(this.renderer.subCardPool).has(id));
    const plan = planReply(row, reachable);
    composer.setReply(replyTargetFor(row, plan, {
      sendToSub: async (subId, blocks) => {
        // The sub can close or merge between the click and the send: a send then would wake it. The strip
        // is re-planned (now falling back to this chat) and the text goes back to the box for another Enter.
        if (!reachable(subId)) {
          this.replyToRow(row, sent);
          throw new Error("The sub is no longer open");
        }
        const name = plan.to === "sub" ? plan.name : "That sub";
        const cwd = String(state.sessions.find((s) => s.session_id === subId)?.cwd ?? this.renderer.paginator.cwdHint ?? ".");
        return sendToSub(subId, cwd, blocks, () => `${name} is mid-turn. Your message goes out when it finishes.`);
      },
      onSent: sent,
    }));
  }

  /** The status line sits at the foot of the Plan card while that card is
   *  drawn, and back above the message box otherwise. Moving the node keeps its
   *  own listeners (Stop, the detail block) and session-thinking-bar.ts finds it
   *  in the pane wherever it is. */
  private placeBar(mayMove: boolean): void {
    if (!this.bar) return;
    const slot = this.el.querySelector<HTMLElement>("[data-slot='status']");
    // The earlier-plans list hides the foot; a running turn's line (and its
    // Stop) then waits above the message box instead of vanishing with it.
    if (slot && mayMove && !slot.hidden) {
      if (this.bar.parentElement !== slot) slot.appendChild(this.bar);
    } else {
      this.sendBarHome();
    }
  }

  /** A main chat's Plan card is only its lines, so its resting line lives above the message box, where
   *  a running turn's status line also sits (Joe, 2026-11-24). It shows while no turn runs and the
   *  status line (or its held messages) is not up; any other chat keeps the line in its Plan card. */
  private placeIdle(state: DashboardState, busy: boolean): void {
    const home = this.barHome;
    if (!home) return;
    const zone = state.right.find((z) => z.id === "plan");
    const plan = zone && zone.id === "plan" ? zone.state : null;
    const barUp = !!this.bar && !this.bar.hasAttribute("hidden");
    const html = plan?.features && !busy && !barUp ? idleLine(plan.status, this.idleAt) : "";
    if (!html) {
      if (this.idleEl) this.idleEl.hidden = true;
      return;
    }
    if (!this.idleEl) {
      this.idleEl = document.createElement("div");
      this.idleEl.className = "cdash-idle";
    }
    const el = this.idleEl;
    const composer = home.querySelector(".session-composer");
    if (el.parentElement !== home) home.insertBefore(el, composer);
    if (el.innerHTML !== html) el.innerHTML = html;
    el.hidden = false;
  }

  /** The chat sheet's pieces draw on this chat (chat-sheet-gate.ts). */
  private sheetOn(): boolean {
    const sid = this.renderer.sessionId;
    const isSub = !!state.sessions.find((s) => s.session_id === sid)?.subchat_of;
    return chatSheetOn(this.layout, isSub);
  }

  /** What the sheet and its scrim are drawn over: the dashboard on the desktop, the phone's tabs and
   *  pages together (the dashboard there is a two-page-wide strip inside a scroller). */
  private sheetHost(): HTMLElement {
    return this.phone?.body ?? this.el;
  }

  /** `data-chat-sheet` on the pane is the one switch every sheet style hangs off; the icon follows it. */
  private syncStatusIcon(on: boolean, derived: DashboardState): void {
    if (!on) {
      this.nowLine?.dispose();
      this.nowLine = null;
      this.subSplit?.dispose();
      this.subSplit = null;
      this.sheet?.dispose();
      this.sheet = null;
      this.statusIcon?.dispose();
      this.statusIcon = null;
      this.pane.removeAttribute("data-chat-sheet");
      return;
    }
    this.pane.setAttribute("data-chat-sheet", "");
    if (!this.statusIcon && this.barHome) this.statusIcon = new StatusIcon(this.barHome, () => this.sheet?.toggle());
    const messages = this.renderer.container;
    if (!this.sheet && this.pane.contains(messages)) {
      this.sheet = new ChatSheet({
        pane: this.pane,
        host: this.sheetHost(),
        messages,
        sessionId: () => this.renderer.sessionId ?? null,
        // The Plan card's list closes before the sheet (onKey above), when focus is in it.
        yieldEscape: () => (this.ui.planList && this.ownsFocus() && this.el.contains(document.activeElement)) || !!this.subSplit?.panel.listOpen,
        onChange: (open) => {
          this.statusIcon?.setOpen(open);
          this.nowLine?.setOpen(open);
        },
        onSplit: (open) => this.subSplit?.onSplit(open),
      });
    }
    if (!this.subSplit && this.sheet) this.subSplit = this.newSubSplit(this.sheet);
    if (!this.nowLine && this.sheet && this.bar) {
      const bar = this.bar;
      this.nowLine = new SheetNowLine({ host: this.sheet.nowHost, bar, sendHome: () => this.sendBarHome(), whenShut: (fn) => this.sheet!.whenShut(fn) });
      if (this.sheet.isOpen) this.nowLine.setOpen(true);
    }
    this.sheet?.relayout();
    const zone = derived.right.find((z) => z.id === "plan");
    const since = zone && zone.id === "plan" ? zone.state.status.since ?? 0 : 0;
    const idleAt = Math.max(since, this.idleAt ?? 0) || null;
    this.statusIcon?.setIdleAt(idleAt);
    this.nowLine?.setIdleAt(idleAt);
  }

  /** The sheet's "Started sub" rows follow the sub list; without the sheet there are none. */
  private syncSubRows(on: boolean, subs: SubCardItem[]): void {
    if (!on) {
      this.subRows?.dispose();
      this.subRows = null;
      return;
    }
    this.subRows ??= new SubRows({ renderer: this.renderer, mainId: () => this.renderer.sessionId ?? null, hover: this.features.hoverOf });
    this.subRows.sync(subs);
    this.subSplit?.sync(subs);
  }

  /** The sub pane's own wiring; the pane never draws the main chat's data. */
  private newSubSplit(sheet: ChatSheet): SubSplit {
    return new SubSplit({
      host: this.sheetHost(),
      sheet,
      rows: () => this.subRows,
      mainId: () => this.renderer.sessionId ?? null,
      instance: (id) => state.sessions.find((x) => x.session_id === id),
      cwd: () => this.renderer.paginator.cwdHint ?? null,
      kindIcon: (sub) => CHAT_KIND_INFO[this.subKinds.kinds.get(sub.id) ?? normalizeKind(sub.subKind) ?? guessKind(sub.name)].icon,
      answer: (subId, cardId) => void reopenQuestionCard(subId, cardId),
      openSub: (subId) => {
        void import("../active-session").then(({ subchatNavFor }) => subchatNavFor(this.pane).open(subId));
      },
    });
  }

  /** Focus is in this dashboard, or nowhere in particular. */
  private ownsFocus(): boolean {
    if (!this.el.isConnected) return false;
    const a = document.activeElement;
    return !a || a === document.body || this.el.contains(a);
  }

  private sendBarHome(): void {
    // While the sheet holds it, only the line itself sends it home (after the exit has finished).
    if (!this.bar || !this.barHome || this.bar.parentElement === this.barHome || this.nowLine?.holding) return;
    this.barHome.insertBefore(this.bar, this.barHome.querySelector(".session-composer"));
  }

  /** The passes the transcript runs on a freshly built row (chat-dom-renderer.ts). */
  private decorate(root: HTMLElement): void {
    const cwd = this.renderer.paginator.cwdHint;
    for (const part of outsideCardTranscript(root)) {
      void highlightCodeBlocks(part);
      highlightInlineCode(part);
      linkifyDrillRefs(part, part);
      linkifyFilePaths(part);
      void resolveCommitRefs(part, cwd);
      void linkifyTickets(part, cwd);
      if (part.querySelector(".attachment-chip[data-attachment-path]")) void hydrateAttachments(part, this.renderer.sessionId);
    }
  }

  private onClick(e: MouseEvent): void {
    const t = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
    if (!t || !this.el.contains(t)) return;
    // A link or chip inside Joe's message keeps its own click.
    if (t.dataset.act === "strip-expand" && (e.target as HTMLElement).closest("a, button, .attachment-chip")) return;
    this.act(t.dataset.act!, t);
  }

  private act(name: string, t: HTMLElement): void {
    const ui = this.ui;
    const shownTab = this.el.querySelector<HTMLElement>(".cdash-ltab.on")?.dataset.tab;
    if (name.startsWith("pf-")) {
      this.features.act(name, t);
      return;
    }
    if (name === "pq-open") {
      // A missed question's line brings the answerable card back, as a click on its transcript card does.
      const sid = this.renderer.sessionId;
      const id = (t.dataset.feat ?? "").slice(QUESTION_LINE_PREFIX.length);
      if (sid && id) void reopenQuestionCard(sid, id);
      return;
    }
    if (name === "pq-dismiss") {
      void this.dismissQuestion(t.dataset.feat ?? "");
      return;
    }
    // These two open something else and change nothing drawn here.
    if (name === "quick-view") {
      void this.quickViews.open(t.dataset.view as QuickViewId);
      return;
    }
    if (name === "jv-chat") {
      // An ask, a chat slot or a chat's line of an open project: opens that chat, as the sidebar's list does.
      const id = t.dataset.id;
      if (id) void import("../session-controls").then((m) => m.openChatById(id));
      return;
    }
    if (name === "jv-project") {
      const d = t.dataset;
      openProject({ cwd: d.cwd ?? "", projectId: d.project ?? null, machineId: d.machine ?? null, openId: d.id ?? "" });
      return;
    }
    if (name === "jv-all") {
      // The card shows only projects with a chat open; this is the way to any other one, a put-away one included.
      void pickAndOpenProject();
      return;
    }
    if (name === "jv-open") {
      const key = t.dataset.key ?? null;
      ui.jvOpen = ui.jvOpen === key ? null : key;
      this.render();
      return;
    }
    if (name === "open-image") {
      this.images.open(Number(t.dataset.index));
      return;
    }
    if (name === "open-preview") {
      window.dispatchEvent(new CustomEvent(PREVIEW_OPEN_EVENT, { detail: { slug: t.dataset.slug ?? "", ...(t.dataset.id ? { id: t.dataset.id } : {}) } }));
      return;
    }
    switch (name) {
      case "strip-expand":
        ui.stripExpanded = !ui.stripExpanded;
        break;
      case "strip-earlier": ui.earlierOpen = !ui.earlierOpen; break;
      case "strip-pick": ui.stripPick = Number(t.dataset.i); ui.earlierOpen = false; ui.stripExpanded = true; break;
      case "strip-latest": ui.stripPick = null; ui.stripExpanded = false; break;
      case "pv-others": ui.pvOthersOpen = !ui.pvOthersOpen; break;
      case "links-tab": ui.linksTab = attachTabOf(t.dataset.tab); break;
      case "step": ui.openStep = ui.openStep === t.dataset.step ? null : (t.dataset.step ?? null); break;
      case "plan-prev":
      case "plan-next":
      case "plan-pick":
      case "plan-list":
      case "plan-current":
        this.planNav(name, t);
        return;
      default: return;
    }
    // The redraw replaces the control that was used; keyboard users keep their place.
    const hadFocus = document.activeElement === t;
    const home: HTMLElement = (name === "strip-pick" ? t.closest<HTMLElement>(".cdash-strip") : null) ?? this.el;
    const key = name === "strip-pick" ? "[data-act='strip-expand']" : t.dataset.step !== undefined
      ? `[data-act='step'][data-step="${t.dataset.step.replace(/["\\]/g, "\\$&")}"]`
      // The two tabs share one action, so the picked one is found by its tab id.
      : name === "links-tab" ? `[data-act='links-tab'][data-tab="${ui.linksTab}"]` : `[data-act='${name}']`;
    this.render();
    if (hadFocus) home.querySelector<HTMLElement>(key)?.focus({ preventScroll: this.phone !== null });
    // The redraw is a new element, so the incoming list plays its one-shot fade here, not from the
    // card's HTML (which would differ on the next draw and replace the card for nothing).
    if (name === "links-tab" && t.dataset.tab !== shownTab) this.playTabIn();
  }

  /** Fades the Attachments list in after a tab switch; the class leaves at `animationend` so no later
   *  class change replays it. */
  private playTabIn(): void {
    const list = this.el.querySelector<HTMLElement>(".cdash-links .cdash-llist");
    if (!list) return;
    list.classList.add("is-in");
    list.addEventListener("animationend", () => list.classList.remove("is-in"), { once: true });
  }

  /** Arrow keys, Home and End move between the Attachments tabs the way a tab list does. */
  private tabKey(e: KeyboardEvent, t: HTMLElement): void {
    const tabs = [...(t.closest(".cdash-ltabs")?.querySelectorAll<HTMLElement>(".cdash-ltab") ?? [])];
    const at = tabs.indexOf(t);
    if (at < 0) return;
    const to = e.key === "ArrowRight" ? tabs[(at + 1) % tabs.length] : e.key === "ArrowLeft" ? tabs[(at - 1 + tabs.length) % tabs.length] : e.key === "Home" ? tabs[0] : tabs[tabs.length - 1];
    if (!to || to === t) return;
    e.preventDefault();
    to.focus();
    this.act("links-tab", to);
  }

  /** The Plan card's pager: older, newer, a pick from the list, the list itself
   *  (a toggle back to what it was opened over), and back to the current plan.
   *  The body slides the way Joe moved. */
  private planNav(name: string, t: HTMLElement): void {
    const ui = this.ui;
    const earlier = this.plan?.earlier ?? [];
    const idx = ui.planSel === null ? earlier.length : earlier.findIndex((j) => j.key === ui.planSel);
    let dir: "in-l" | "in-r" = "in-r";
    switch (name) {
      case "plan-prev":
        if (idx <= 0) return;
        ui.planSel = earlier[idx - 1]!.key;
        dir = "in-l";
        break;
      case "plan-next":
        ui.planSel = idx + 1 < earlier.length ? earlier[idx + 1]!.key : null;
        break;
      case "plan-pick":
        ui.planSel = t.dataset.key ?? null;
        ui.planList = false;
        break;
      case "plan-list":
        if (ui.planList) {
          ui.planList = false;
          ui.planSel = ui.planListFrom;
          dir = "in-l";
        } else {
          if (earlier.length === 0) return;
          ui.planListFrom = ui.planSel;
          ui.planList = true;
        }
        break;
      case "plan-current":
        ui.planSel = null;
        ui.planList = false;
        dir = "in-l";
        break;
    }
    ui.openStep = null;
    const hadFocus = document.activeElement === t;
    this.render();
    const body = this.el.querySelector<HTMLElement>(".cdash-plan .cdash-pbody");
    if (body) {
      body.classList.remove("in-l", "in-r");
      void body.offsetWidth;
      body.classList.add(dir);
    }
    if (ui.planList) this.el.querySelector<HTMLInputElement>(".cdash-pl-search input")?.focus();
    else if (hadFocus) {
      const keep = name === "plan-prev" || name === "plan-next" ? name : "plan-list";
      this.el.querySelector<HTMLElement>(`.cdash-plan [data-act='${keep}']:not([disabled])`)?.focus();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    if (this.agoTimer !== null) clearInterval(this.agoTimer);
    this.agoTimer = null;
    this.barObserver?.disconnect();
    this.answers.dispose();
    this.tiny.dispose();
    this.reminders.dispose();
    this.feed.dispose();
    this.picks.dispose();
    this.tests.dispose();
    this.usage.detach();
    this.features.dispose();
    this.jarvis?.dispose();
    this.projectFeeds?.dispose();
    this.projectPops?.dispose();
    this.doneHistory.dispose();
    this.subKinds.dispose();
    this.liveness.dispose();
    this.previews.dispose();
    this.quickViews.dispose();
    this.history.dispose();
    window.removeEventListener("focus", this.onWindowFocus);
    this.unlistenDrafts?.();
    this.unlistenDrafts = null;
    if (this.draftsTimer !== null) clearTimeout(this.draftsTimer);
    this.draftsTimer = null;
    // A parked dashboard dropped its chrome on park; the pane now shows another chat, whose sheet attribute is not ours to take.
    if (!this.parked) this.dropChromeParts();
    // After the sheet: it returns the transcript to the pane beside the phone's body, which must still be there.
    this.phone?.dispose();
    document.removeEventListener("click", this.onDocClick, true);
    document.removeEventListener("keydown", this.onKey);
    window.removeEventListener(ACTIVE_QUESTION_EVENT, this.onFlushed);
    window.removeEventListener(QUESTION_SETTLED_EVENT, this.onSettled);
    window.removeEventListener(ATTACHMENT_SETTLED_EVENT, this.onFlushed);
    window.removeEventListener(PROJECT_PAGE_EVENT, this.onFlushed);
    if (this.renderer.onFlushed === this.onFlushed) this.renderer.onFlushed = null;
    this.el.remove();
    if (!this.pane.querySelector(".cdash")) this.pane.removeAttribute(DASH_ATTR);
    if (current?.dash === this) current = { ...current, dash: null };
    if (kept === this) kept = null;
  }

  /** Test seam: the body element the zones scroll in. */
  get body(): HTMLElement {
    return this.bodyEl;
  }
}

/** The chat window the dashboard currently belongs to (one per app window). */
let current: { pane: HTMLElement; renderer: ChatRenderer; sessionId: string | null; dash: ChatDashboard | null; transcriptOnly: boolean } | null = null;

/** The parked Jarvis dashboard (ChatDashboard.park), waiting for the Jarvis chat to open again. */
let kept: ChatDashboard | null = null;
let watchingDrops = false;

/** Set on the first park, not at module load: the Jarvis transcript let go from the pane cache (the chat
 *  ended, a reload) leaves its parked dashboard nothing to come back to. */
function watchKeptRendererDrops(): void {
  if (watchingDrops) return;
  watchingDrops = true;
  onRetainedChatDropped((renderer) => {
    if (kept?.renderer === renderer) disposeKeptChatDashboard();
  });
}

/** The dashboard on screen goes away: the Jarvis one is parked, any other is disposed. */
function releaseCurrent(): void {
  if (current?.dash?.keepable()) current.dash.park();
  else current?.dash?.dispose();
}

/** The chat pane is about to be rebuilt for another chat: park the Jarvis dashboard while it is
 *  still on screen, so its scroll offsets can be read. Any other dashboard is left to attach. */
export function parkChatDashboard(): void {
  if (current?.dash?.keepable()) current.dash.park();
}

/** The chat pane was emptied (no chat open): the dashboard goes with it, the Jarvis one parked. */
export function detachChatDashboard(): void {
  releaseCurrent();
  current = null;
}

/** A parked dashboard is let go for good (its transcript was dropped, or another chat replaced it). */
export function disposeKeptChatDashboard(): void {
  kept?.dispose();
  kept = null;
}

/** Test seam: the parked Jarvis dashboard, if any. */
export function keptChatDashboard(): ChatDashboard | null {
  return kept;
}

/** Which dashboard the open chat gets, null for plain Messages. */
function layoutFor(chat: NonNullable<typeof current>): DashLayout | null {
  return chat.transcriptOnly ? null : dashboardLayout(isDashboardMainChat(chat.renderer.sessionId ?? chat.sessionId) || isJarvisChat(chat.renderer.sessionId ?? chat.sessionId));
}

/** Called whenever a renderer is pointed at a pane (active-session-mount.ts's
 *  wireRenderer): draws the dashboard there when the setting says so, or the
 *  phone's two pages on a main chat. In Messages view nothing is added to the pane. */
export function attachChatDashboard(pane: HTMLElement, renderer: ChatRenderer, opts: { sessionId?: string; transcriptOnly?: boolean } = {}): ChatDashboard | null {
  releaseCurrent();
  // The previous chat's renderer may be retained off-screen; it must not keep
  // driving a dashboard that is no longer on screen.
  if (current && current.renderer !== renderer && current.renderer.onFlushed) current.renderer.onFlushed = null;
  // A read-only external or automated session talks in plain transcript text,
  // with no send_message cards for the zones to read, so it keeps Messages.
  // A cold open wires the renderer before it is attached, so it names no chat yet.
  current = { pane, renderer, sessionId: opts.sessionId ?? null, dash: null, transcriptOnly: !!opts.transcriptOnly };
  const layout = layoutFor(current);
  // The way back to Jarvis: the same transcript in the same pane gets its parked dashboard back. A new
  // renderer (the transcript was reloaded, or a new Jarvis chat) or another view setting builds anew.
  if (kept && kept.renderer === renderer && kept.canAdoptInto(pane) && kept.layout === layout) {
    const back = kept;
    kept = null;
    current.dash = back;
    back.adopt(pane);
    return back;
  }
  if (kept && (kept.renderer === renderer || isJarvisChat(renderer.sessionId ?? opts.sessionId))) disposeKeptChatDashboard();
  if (!layout) {
    showTranscript(renderer);
    return null;
  }
  current.dash = new ChatDashboard(pane, renderer, layout);
  return current.dash;
}

/** The dashboard on screen, if any. */
export function currentChatDashboard(): ChatDashboard | null {
  return current?.dash ?? null;
}

/** The chat list changed: the open dashboard redraws. On the phone it may also only
 *  now be known that the open chat is a main chat, which is what draws the pages. */
export function chatDashboardSessionsChanged(): void {
  applyPhoneLayout();
  current?.dash?.onSessionsChanged();
}

/** Re-applies the setting to the open chat after a change in Settings. */
export function applyChatViewSetting(): void {
  // The pane outlives its chat (a dismount leaves the empty state in it), so
  // the transcript being on screen is what says the chat is still open.
  if (!current || !current.renderer.container.isConnected) return;
  const want = layoutFor(current);
  if (current.dash && current.dash.layout !== want) {
    current.dash.dispose();
    if (!want) showTranscript(current.renderer);
  }
  if (want && !current.dash) current.dash = new ChatDashboard(current.pane, current.renderer, want);
  // The same event carries a section switch: redraw so it shows or hides at once.
  else if (want) current.dash?.schedule();
}

/** Renderers that built rows while the dashboard hid their transcript. */
const builtHidden = new WeakSet<ChatRenderer>();

/** Readies a transcript built while hidden for being seen. A long user message
 *  is measured to decide its "Show more" clamp, and a hidden row measures 0, so
 *  those rows are measured again (a row already clamped keeps its clamp). The
 *  transcript also never kept its place at the bottom. */
export function showTranscript(renderer: ChatRenderer): void {
  if (!builtHidden.has(renderer)) return;
  builtHidden.delete(renderer);
  renderer.messages.forEach((m, i) => {
    const el = renderer.messageEls[i];
    if (m.kind === "user" && el && !el.classList.contains("has-clamp")) delete el.dataset.clampChecked;
  });
  clampUserMessages(renderer.messages, renderer.messageEls);
  scrollToBottom(renderer);
}

/** The phone's pages depend on the chat being a main chat and on the window being
 *  phone-sized, and either can change under an open chat. The desktop's depends on neither. */
function applyPhoneLayout(): void {
  if (isRemote()) applyChatViewSetting();
}

if (typeof document !== "undefined") {
  document.addEventListener(CHAT_VIEW_CHANGED, applyChatViewSetting);
  onSubchatsChange(applyPhoneLayout);
  onMobileViewportChange(applyPhoneLayout);
}
