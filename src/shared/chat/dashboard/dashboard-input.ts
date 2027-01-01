// The inputs of the chat dashboard's derive (dashboard-model.ts): the rows and sources a derive reads, and the context one pass computes.

import type { RenderedMessage } from "../chat-classifiers";
import type { DashboardPlan } from "./plan-record";
import type { MessageDraft, PreviewMeta, RodgeDraftPointer } from "../../../types/ipc.generated";
import type { AnswerSide } from "./answers-model";
import type { FeedMarks } from "./feed-model";
import type { FeedKindSettings } from "./feed-contract";
import type { SubCardItem } from "./subs-model";
import type { DoneSubRecord } from "./features-model";
import type { ChatKind } from "../chat-kinds";
import type { TestProgressSide } from "./test-progress-model";
import type { TinySide } from "./tiny-model";
import type { ReminderSide } from "./reminder-model";
import type { DraftStoreSide } from "./drafts-model";
import type { SubCardEntry } from "../subchat-cards";
import type { JarvisSide } from "./jarvis-model";
import type { ProjectFeed } from "./jarvis-feed";
import type { ProjectScope, ProjectStatsSide } from "./project-scope";
import type { SubBrief } from "./sub-view-model";

export interface DashboardInput {
  messages: readonly RenderedMessage[];
  /** Every plan of the chat, oldest first. */
  plans: readonly DashboardPlan[];
  /** Test seam: overrides `JOIN_DRAFT_NOTES` (dashboard-feed.ts) for one call. */
  joinDraftNotes?: boolean;
  /** A turn is running (the status line's own busy state): the Plan card's empty state then
   *  says no plan yet instead of nothing planned. */
  busy?: boolean;
  /** What the daemon remembers for the Feed's answers, once loaded. */
  answers?: AnswerSide;
  /** What running tests reported to the daemon, as the Test progress card last heard (test-progress-card.ts). */
  testProgress?: TestProgressSide;
  /** This chat's subs, read from the instance list (subs-source.ts); absent
   *  while that list does not hold this chat yet. */
  subs?: SubCardItem[];
  /** A main chat's project's other open chats that are not its subs (a chat Jarvis started there, a second chat Joe
   *  opened), as Jarvis's Projects card lists them under it (subs-source.ts `projectChatItems`). The Plan card lists
   *  them with the subs, so the project screen shows what Jarvis counts; the Feed's sub rules never read them. */
  projectChats?: SubCardItem[];
  /** Joe's per-kind Feed placement (`Settings.feed_kinds`, feed-contract.ts `placement`); any key or value may be wrong. */
  feedKinds?: FeedKindSettings;
  /** The chat's own project's per-kind choices (`ProjectConfig.feed_kinds`): they beat `feedKinds` for this chat's Feed. */
  projectFeedKinds?: FeedKindSettings;
  /** Clock for the derive; tests pass their own. */
  now?: number;
  /** The family's previews (list_previews scoped to the main chat: it and its
   *  subs), newest first, once loaded. The Previews tab splits them by
   *  `session_id` against `sessionId`. */
  previews?: readonly PreviewMeta[];
  /** Every image of the chat as the Messages gallery lists them (attachment-images.ts),
   *  once the renderer has rows. The Images tab of the Attachments card draws these. */
  images?: readonly DashImage[];
  /** The chat this dashboard belongs to (a sub's own id when read in place). */
  sessionId?: string | null;
  /** That chat has ended, so a question card left open in it can no longer be answered. */
  ended?: boolean;
  /** The drafts store, once read (drafts-model.ts). */
  draftStore?: DraftStoreSide;
  /** The Jarvis chat only: the drafts stores of the projects its draft asks name (a Jarvis sub writes into the project it runs in), so a
   *  sub's answer joins the draft it wrote there. Never a source of draft cards of its own. */
  foreignDrafts?: readonly MessageDraft[];
  /** rodge's waiting Gmail drafts as pointer rows, once read (rodge-drafts-model.ts); empty while rodge is closed or signed out. */
  rodgeDrafts?: readonly RodgeDraftPointer[];
  /** The tiny yes/no questions waiting in this chat's Feed (and the ones Joe just answered), once read (tiny-source.ts). */
  tiny?: TinySide;
  /** The reminders the daemon's clock turned into cards for this chat, once read (reminder-source.ts). */
  reminders?: ReminderSide;
  /** Joe's per-section overrides (Settings > Chat defaults), by zone id. */
  sections?: Readonly<Record<string, boolean>>;
  /** The question card open by the message box for this chat, if any: the Plan card's
   *  question lines leave it out, so a question shows only where it is answered. */
  openCard?: OpenCardRef | null;
  /** What Joe dismissed or restored in the Feed, daemon-side per chat (feed-card.ts). */
  feed?: FeedMarks;
  /** The chat's first history page or Joe's Feed marks have not been read yet: an empty Feed is not known to be empty. */
  feedLoading?: boolean;
  /** Every sub card of this main chat the renderer fetched (ChatRenderer.subCardPool),
   *  including ones older than the loaded transcript pages: the dashboard hides the
   *  transcript, so its older pages never load and their cards would never show. */
  subCards?: readonly SubCardEntry[];
  /** This chat is a project's main chat (the Subchats mode is on, or it still has subs): its Plan card lists
   *  the subs as features (features-model.ts) and it draws no Attachments card. A sub's own dashboard
   *  leaves this off. */
  mainChat?: boolean;
  /** The kind the daemon stored on each sub's brief, by sub id, once read (`get_sub_brief`); a sub
   *  not listed is drawn as the kind its name suggests. */
  subKinds?: ReadonlyMap<string, ChatKind>;
  /** The feature the main chat named on each sub's brief, by sub id, once read (`get_sub_brief`); the
   *  Plan card draws every sub with the same one as one line. */
  subFeatures?: ReadonlyMap<string, string>;
  /** Subs whose brief (kind, feature) is not read yet, by sub id. A feature line is keyed on the
   *  feature a brief names, so a sub listed here is left out of the Plan card's lines: grouped now, it
   *  would be drawn on its own line and merged into its feature a moment later. */
  subsWaiting?: ReadonlySet<string>;
  /** Present only on a sub's own dashboard (pc-2054): it draws the Brief, Changes and Checks cards. `brief` is null until the
   *  stored brief is read, and stays null where it cannot be (a paired machine's sub). */
  sub?: { brief: SubBrief | null };
  /** The finished subs the daemon still knows (done-history.ts), once read: a main chat's Done lines
   *  keep a sub whose chat was dismissed or auto-closed. */
  doneHistory?: readonly DoneSubRecord[] | null;
  /** `doneHistory` may not be all of it: the daemon holds older records. */
  doneHistoryMore?: boolean;
  /** The Jarvis chat's screen (jarvis-model.ts): every project's chats and the queue of asks. Present only for the
   *  Jarvis chat; any other chat's dashboard draws none of its three cards. */
  jarvis?: JarvisSide;
  /** Only the Jarvis chat: every other project's own Feed rows (jarvis-feed.ts `projectFeedCandidates`). */
  projectFeeds?: readonly ProjectFeed[];
  /** Only the Jarvis chat while Joe is on a project's page (project-scope.ts): the Feed keeps the project's rows, the Plan card
   *  is drawn with the project's work, and the Projects and Usage cards are not. */
  projectScope?: ProjectScope;
  /** Only a project's page: the project's own daemon snapshot, once read (project-scope-source.ts); the Todos chart draws from it. */
  projectStats?: ProjectStatsSide;
}

/** The prompt id and question strings of the answer card on screen. */
export interface OpenCardRef {
  id: string;
  questions: readonly string[];
}

/** Context every derive gets, computed once per derive pass. */
export interface DeriveCtx {
  input: DashboardInput;
  /** Index of Joe's latest own message, -1 when he has sent none. */
  lastJoe: number;
}

/** One image of the chat for the Images tab. No bytes: the gallery collection
 *  (chat-image-gallery-data.ts) owns them and the view points each thumbnail at
 *  them after the draw, so the card's HTML stays small and its change check cheap. */
export interface DashImage {
  /** Index in the gallery collection, the number the gallery opens at. */
  index: number;
  title: string;
  /** Who it came from, "You attached" or "Main agent". */
  label: string;
  /** Changes when the bytes behind `index` change, so a swapped image redraws. */
  size: number;
}

