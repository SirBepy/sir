// The chat dashboard's data model (docs/chat-dashboard-design.md). Pure: it
// reads the rows the ChatRenderer already derived from the chat's events
// (send_message cards, question cards, report_turn_status calls, Joe's own
// messages) plus every write_plan call of the chat, and says what each zone shows.
// Nothing here touches the DOM, so the transcript renderer never learns the
// dashboard exists and every rule below is testable on plain arrays.
//
// Adding a card: add its derive function and one entry to ZONES below, then
// its renderer in src/views/sessions/chat-dashboard/dashboard-zones.ts (the
// view's registry is typed against ZoneId, so a zone with no renderer fails
// typecheck). A derive returns null when the zone has nothing to show, and the
// view then draws nothing for it.

import type { RenderedMessage } from "../chat-classifiers";
import { headlineOf } from "../chat-message-kinds";
import { isOwnMessage, isReport, messageKindOf, stepFinished, type DashboardPlan, type PlanStep } from "./plan-record";
import type { CardView, DueSummary, PlanItem, PreviewMeta, RepoShip, ScheduledRow, ServerRow, TodoStats } from "../../../types/ipc.generated";
import { plainUserText } from "./answers-model";
import { type SubCardItem } from "./subs-model";
import { buildDoneFeatures, buildFeatures, type DoneSubRecord, type FeatureSource, type FeaturesState } from "./features-model";
import { normalizeKind, type ChatKind } from "../chat-kinds";
import { deriveTestProgress, type TestProgressState } from "./test-progress-model";
import { changedFiles, extractFiles, extractLinks, type ChangedFile, type FileItem, type LinkItem } from "./links-model";
import { cardQuestionTexts, findOpenCardForPrompt } from "../question-texts";
import { isJoeMessage, isOpenQuestion, lastIndexWhere, poolRow, reportClosed, rowMs, turnStatusOf } from "./dashboard-rows";
import { deriveFeed } from "./dashboard-feed";
import type { DashboardInput, DashImage, DeriveCtx } from "./dashboard-input";
import { deriveJarvisProjects } from "./jarvis-model";
import { deriveChecksOf, type ChecksState, type SubBrief } from "./sub-view-model";

export { TURN_STATUS_TOOL } from "./plan-record";
export { isJoeMessage, isOpenQuestion, rowMs } from "./dashboard-rows";
export { deriveFeed, draftRows, feedCandidates, previewSlugOf, waitingKey } from "./dashboard-feed";
export type { DashboardInput, DashImage, DeriveCtx, OpenCardRef } from "./dashboard-input";

export {
  isOwnMessage, isReport, messageKindOf, recordPlan, stepFinished, turnCounts, TURN_ACTIONS_MAX,
  type DashboardPlan, type PlanStep, type PlanStepStatus, type TurnAction,
} from "./plan-record";

/** Zones Joe can switch off or on in Settings. The value is the default when he
 *  has not chosen: Changes is off for him ("i know i wont be caring about
 *  them", 2026-11-10), the others are on. Any other zone always draws. */
export const SECTION_DEFAULTS: Readonly<Record<string, boolean>> = { links: true, preview: true, images: true, tests: true, todos: true, previews: true, ship: true, cards: true, due: true, nextUp: true, running: true, changes: false };

export function sectionOn(sections: Readonly<Record<string, boolean>> | undefined, id: string): boolean {
  return sections?.[id] ?? SECTION_DEFAULTS[id] ?? true;
}

// ---- Joe's message strip -------------------------------------------------------

export interface StripState {
  /** Joe's own messages, oldest first. */
  messages: RenderedMessage[];
}

export function deriveStrip(input: DashboardInput): StripState | null {
  const messages = input.messages.filter(isJoeMessage);
  return messages.length > 0 ? { messages } : null;
}

// ---- Plan ------------------------------------------------------------------------

/** One job of the chat as the Plan card draws it: a plan with the messages
 *  around it, or a report that came with no plan. */
export interface PlanJob {
  /** Stable while the job lives: the Plan card keys its open step and its
   *  picked earlier plan on it. */
  key: string;
  plan: DashboardPlan | null;
  steps: PlanStep[];
  /** The latest `plan`-kind message of this job: its text leads the card. */
  lead: RenderedMessage | null;
  /** The job's report, once the turn that sent it closed. */
  result: RenderedMessage | null;
  /** One line naming the job in the earlier-plans list. */
  title: string;
  /** When it started (ms), null when nothing says. */
  startedAt: number | null;
  /** The job has ended (a closed report, or a `done` turn status after its
   *  plan's latest call): a step still pending or active was left open, not
   *  running, and the card draws it so (Opus and Sonnet both leave a third of
   *  finished plans open, daemon/plan_close.rs). */
  ended: boolean;
}

/** What the card's foot says while no turn runs. */
export type IdleStatus =
  | { kind: "wait"; since: number | null }
  | { kind: "idle"; since: number | null };

export interface PlanState {
  /** empty: no job yet. current: the job in hand, running or just ended. last:
   *  Joe wrote after it ended and no new plan came, so it stays, dimmed, as the
   *  last job until one does (Joe, 2026-11-10: the plan never vanishes). */
  mode: "empty" | "current" | "last";
  job: PlanJob | null;
  /** Jobs before `job`, oldest first. */
  earlier: PlanJob[];
  status: IdleStatus;
  /** The shown job's steps, finished count, lead and report (empty when none). */
  steps: PlanStep[];
  done: number;
  lead: RenderedMessage | null;
  result: RenderedMessage | null;
  /** A main chat's subs as one line per feature, going and done (features-model.ts); null on any other
   *  chat. A main chat's Plan card draws only these lines; its own plan is derived but not drawn. */
  features: FeaturesState | null;
  /** The question cards of this chat still waiting for an answer that are not the one open by the
   *  message box (a missed one), oldest first: a line each on the Plan card. A card nothing can
   *  answer any more (question-liveness.ts) reads as skipped before this derive, so it is not here. */
  questions: PlanQuestion[];
}

/** One missed question as a Plan card line. */
export interface PlanQuestion {
  /** The question card's id: what a click reopens. */
  id: string;
  /** The first question's text, with how many more the card asks. */
  title: string;
  /** When it was asked (ms), null when the row has no stamp. */
  at: number | null;
}

/** The open question cards that are not on screen as the floating card, oldest first. */
export function derivePlanQuestions(input: DashboardInput): PlanQuestion[] {
  const msgs = input.messages;
  // The one transcript card the answer popover stands for: by id, else (a prompt from before the
  // ids matched) the newest open card asking the same.
  const onScreen = input.openCard ? findOpenCardForPrompt(msgs, input.openCard.id, input.openCard.questions) : -1;
  const out: PlanQuestion[] = [];
  msgs.forEach((m, i) => {
    // A card with no id cannot be reopened, so a line for it would be a dead button.
    if (!m.id || !isOpenQuestion(m) || i === onScreen) return;
    const texts = cardQuestionTexts(m);
    const first = (texts[0] ?? "").replace(/\s+/g, " ").trim() || "A question";
    out.push({ id: m.id, title: texts.length > 1 ? `${first} (+${texts.length - 1} more)` : first, at: rowMs(m) || null });
  });
  return out;
}


const TITLE_MAX = 90;

function jobTitle(lead: RenderedMessage | null, joe: RenderedMessage | null, steps: readonly PlanStep[]): string {
  const raw = lead?.text ? headlineOf(lead.text) : joe ? plainUserText(joe) : steps[0]?.label ?? "";
  const t = raw.replace(/[*_`#>]/g, "").trim();
  return t.length > TITLE_MAX ? `${t.slice(0, TITLE_MAX - 1)}…` : t;
}

/** The job a plan stands for, and the row its rows stop at. They run from the
 *  plan's first call up to the Joe message that started the next plan (the next
 *  job's own plan message comes after it), and never past the first Joe message
 *  after the job's own report: a later report answers a follow-up, not this job.
 *  Its lead is a plan message after the Joe message that started it (later Joe
 *  messages answered its questions). */
function jobFor(msgs: readonly RenderedMessage[], plan: DashboardPlan, next: DashboardPlan | undefined, busy?: boolean): { job: PlanJob; end: number } {
  const at = Math.min(plan.at, msgs.length);
  let stop = msgs.length;
  if (next) {
    stop = Math.min(next.at, msgs.length);
    const nextAsk = lastIndexWhere(msgs, isJoeMessage, stop - 1);
    if (nextAsk >= at) stop = nextAsk;
  }
  const first = msgs.findIndex((m, i) => i >= at && i < stop && isReport(m) && reportClosed(msgs, i, busy));
  if (first >= 0) {
    const after = msgs.findIndex((m, i) => i > first && i < stop && isJoeMessage(m));
    if (after >= 0) stop = after;
  }
  const joeAt = lastIndexWhere(msgs, isJoeMessage, at - 1);
  const leadAt = lastIndexWhere(msgs, (m, i) => i > joeAt && isOwnMessage(m) && messageKindOf(m) === "plan", stop - 1);
  const r = lastIndexWhere(msgs, (m, i) => i >= at && isReport(m), stop - 1);
  const lead = leadAt >= 0 ? msgs[leadAt]! : null;
  const result = r >= 0 && reportClosed(msgs, r, busy) ? msgs[r]! : null;
  // A done counts once its result has landed: until then the daemon may still refuse it (open plan steps).
  const doneAfter = msgs.some((m, i) => i >= plan.lastAt && i < stop && turnStatusOf(m) === "done"
    && msgs.some((res, j) => j > i && res.kind === "tool_result" && res.tool_use_id === m.id));
  return { end: stop, job: {
    key: `p${plan.id}`,
    plan,
    steps: plan.steps,
    lead,
    result,
    title: jobTitle(lead, joeAt >= 0 ? msgs[joeAt]! : null, plan.steps),
    startedAt: plan.startedAt,
    ended: !!result || doneAfter,
  } };
}

/** A job with no write_plan, among the rows from `from` on: a report, or a
 *  plan message that came with no write_plan. A chat with no plan yet, or a
 *  follow-up after the last plan's job ended, is one. */
function planlessJob(msgs: readonly RenderedMessage[], lastJoe: number, from = 0, busy?: boolean): PlanJob | null {
  const r = lastIndexWhere(msgs, (m, i) => i >= from && isReport(m));
  const result = r >= 0 && reportClosed(msgs, r, busy) ? msgs[r]! : null;
  const leadAt = lastIndexWhere(msgs, (m, i) => i >= from && i > lastJoe && isOwnMessage(m) && messageKindOf(m) === "plan");
  const lead = leadAt >= 0 ? msgs[leadAt]! : null;
  if (!result && !lead) return null;
  const anchor = result ?? lead!;
  const joeAt = lastIndexWhere(msgs, isJoeMessage, msgs.indexOf(anchor) - 1);
  const startedAt = joeAt >= 0 ? rowMs(msgs[joeAt]!) || null : null;
  return { key: `r${anchor.id ?? msgs.indexOf(anchor)}`, plan: null, steps: [], lead, result, title: jobTitle(lead, joeAt >= 0 ? msgs[joeAt]! : null, []), startedAt, ended: !!result };
}

/** Waiting on Joe while a question card is open, otherwise idle since the
 *  chat's latest row. The view knows a live turn's end better than a row's
 *  stamp (live rows can carry none), so it may move `since` later. */
function idleStatus(msgs: readonly RenderedMessage[], plans: readonly DashboardPlan[]): IdleStatus {
  const q = lastIndexWhere(msgs, isOpenQuestion);
  if (q >= 0) return { kind: "wait", since: rowMs(msgs[q]!) || null };
  let since = 0;
  for (const m of msgs) since = Math.max(since, rowMs(m));
  // write_plan draws no row, so a step ticked after the last row counts too.
  for (const s of plans.at(-1)?.steps ?? []) since = Math.max(since, s.doneAt ?? 0, s.startedAt ?? 0);
  return { kind: "idle", since: since || null };
}

/** The Plan card is always drawn (docs/chat-dashboard-design.md "Plan card
 *  across a chat's life"). The latest job stays on it until a new plan
 *  replaces it; every job before that is one step back in its history. */
export function derivePlan({ input, lastJoe }: DeriveCtx): PlanState {
  const msgs = input.messages;
  const plans = input.plans;
  const built = plans.map((p, i) => jobFor(msgs, p, plans[i + 1], input.busy));
  const jobs = built.map((b) => b.job);
  // The last plan's job stops where a follow-up began; a report or plan message
  // after that is a planless job of its own, and the plan steps one back.
  const tailFrom = built.at(-1)?.end ?? 0;
  const tail = tailFrom < msgs.length ? planlessJob(msgs, lastJoe, tailFrom, input.busy) : null;
  const job = tail ?? jobs.at(-1) ?? null;
  const earlier = tail ? jobs : jobs.slice(0, -1);
  let mode: PlanState["mode"] = "empty";
  if (job) {
    const resultAt = job.result ? msgs.indexOf(job.result) : -1;
    const allDone = job.steps.length > 0 && job.steps.every(stepFinished);
    // Ended and Joe has written since: a report before his message, or (no
    // report) every step finished before he wrote.
    const movedOn = resultAt >= 0 ? lastJoe > resultAt : allDone && !!job.plan && lastJoe > job.plan.lastAt;
    mode = movedOn ? "last" : "current";
  }
  const steps = job?.steps ?? [];
  return {
    mode,
    job,
    earlier,
    status: idleStatus(msgs, plans),
    steps,
    done: steps.filter(stepFinished).length,
    lead: job?.lead ?? null,
    result: job?.result ?? null,
    // A main chat's card is the merged one even with no chat in progress: an empty list, not the old layout.
    features: input.mainChat ? mainFeatures(input) : null,
    questions: derivePlanQuestions(input),
  };
}

function mainFeatures(input: DashboardInput): FeaturesState {
  const f = deriveFeatures(input);
  // No Doing line only because a brief is still being read is not "no chats in progress".
  if (!f?.rows.length && (input.subs ?? []).some((s) => input.subsWaiting?.has(s.id))) return { rows: [], done: f?.done, pending: true };
  return f ?? { rows: [] };
}

/** A finished sub only the daemon's history still knows, as the card item the line builder reads. */
function goneItem(r: DoneSubRecord): SubCardItem {
  return { id: r.sub_id, name: r.name, model: r.model ?? "", effort: r.effort ?? "", kind: "finished", closing: false, progress: "", startedAt: r.started_at ? new Date(r.started_at).toISOString() : null, finishedAt: r.finished_at, ...(r.plan_line ? { planLine: r.plan_line } : {}) };
}

/** The main chat's subs as the sources of feature rows (`sources` the live ones, `history` the
 *  finished ones only the daemon still knows), and how a ticket id finds its address. */
/** How long after a finish a sub may go idle and still read as finished: the turn that closes the finish. */
const FINISH_IDLE_SLACK_MS = 5 * 60_000;

function featureSources(input: DashboardInput): { sources: FeatureSource[]; history: FeatureSource[]; ticketUrl: (t: { id: string; tracker: string }) => string | null } {
  const cards = latestFinishCards(input);
  const links = extractLinks(input.messages).filter((l) => l.kind === "ticket" && l.url);
  // The chat's own links name a ticket by its address: `/story/56709` is `sc-56709`, `/issue/ENG-9` is `ENG-9`.
  const ticketUrl = (t: { id: string; tracker: string }): string | null => {
    const key = t.id.toLowerCase();
    const num = key.replace(/^sc-/, "");
    return links.find((l) => (t.tracker === "shortcut" ? l.url!.includes(`/story/${num}`) : l.url!.toLowerCase().includes(`/${key}`)))?.url ?? null;
  };
  const source = (item: SubCardItem, verdict: string | null, kind: ChatKind | null, feature: string | null): FeatureSource =>
    ({ item, todoId: todoIdOf(item.name, verdict), title: taskTitle(item.name) || taskTitle(verdict ?? ""), storedKind: kind, storedFeature: feature, verdict });
  const records = new Map((input.doneHistory ?? []).map((r) => [r.sub_id, r] as const));
  const live = new Set((input.subs ?? []).map((s) => s.id));
  const sources = (input.subs ?? []).filter((s) => !input.subsWaiting?.has(s.id)).map((s) => {
    const rec = records.get(s.id);
    // A finish no loaded card dates is dated by the history, so the line lands on its day.
    let item = rec && s.kind === "finished" && s.finishedAt === null ? { ...s, finishedAt: rec.finished_at } : s;
    // Finished but its chat is still open: the sub finished (history or a finish card says so), then a
    // later turn ended without finishing again, so the row reads stopped. Its work is done, so the line
    // counts it as finished and does not hold under Running for as long as the chat lives. A stopped sub
    // with no finish on record stopped short and stays where it is, and so does one that went idle well
    // after its last finish (it worked again and stopped short); the slack covers the turn that ends
    // right behind the finish.
    const finishedAt = rec?.finished_at ?? cards.get(s.id)?.subCard?.ts ?? null;
    const idleAfterFinish = finishedAt !== null && s.idleSince != null && s.idleSince > finishedAt + FINISH_IDLE_SLACK_MS;
    if (s.kind === "stopped" && finishedAt !== null && !idleAfterFinish) item = { ...s, kind: "finished", progress: "finished", finishedAt };
    return source(item, cards.get(s.id)?.subCard?.verdict ?? (rec?.verdict || null), input.subKinds?.get(s.id) ?? normalizeKind(s.subKind) ?? null, input.subFeatures?.get(s.id) ?? null);
  });
  // The project's other open chats run beside the subs: lines of their own, never a finish or a history record.
  for (const c of input.projectChats ?? []) if (!live.has(c.id)) sources.push(source(c, null, normalizeKind(c.subKind) ?? null, null));
  const history = [...records.values()].filter((r) => !live.has(r.sub_id))
    .map((r) => ({ ...source(goneItem(r), r.verdict || null, (r.kind as ChatKind | null | undefined) ?? null, r.feature ?? null), gone: true }));
  return { sources, history, ticketUrl };
}

/** The main chat's subs grouped by todo, ticket or task name, with the kinds the daemon stored: the
 *  lines still going, and the finished ones by day. Null with neither. */
export function deriveFeatures(input: DashboardInput): FeaturesState | null {
  const { sources, history, ticketUrl } = featureSources(input);
  const rows = buildFeatures(sources, ticketUrl, history)?.rows ?? [];
  const done = buildDoneFeatures(sources, ticketUrl, history);
  const olderDone = input.doneHistoryMore === true;
  return rows.length === 0 && done.length === 0 && !olderDone ? null : { rows, done, ...(olderDone ? { olderDone } : {}) };
}


/** How long ago a test run was last seen: "just now", "20 min ago", "1 hr ago", "3 d ago",
 *  "1 mo ago". Whole units, rounded down. A time in the future (clock skew between the daemon and
 *  the app) reads as "just now". */
export function agoLabel(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.floor((now - ms) / 1000));
  if (s < 60) return "just now";
  const min = Math.floor(s / 60);
  if (min < 60) return `${min} min ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hr ago`;
  const d = Math.floor(hr / 24);
  if (d < 30) return `${d} d ago`;
  return `${Math.floor(d / 30)} mo ago`;
}

/** The latest finish card of each sub, from the loaded rows and the renderer's
 *  pool (a card older than the loaded pages lives only there). A row the
 *  transcript dropped stays dropped. */
function latestFinishCards(input: DashboardInput): Map<string, RenderedMessage> {
  const best = new Map<string, { ts: number; row: RenderedMessage }>();
  const keep = (sub: string | null | undefined, ts: number, row: RenderedMessage | null): void => {
    if (!sub || !row || (best.get(sub)?.ts ?? -1) >= ts) return;
    best.set(sub, { ts, row });
  };
  const rowIds = new Set<string>();
  for (const m of input.messages) {
    if (m.kind !== "message" || !m.subCard) continue;
    rowIds.add(m.subCard.id);
    if (m.failed || m.retracted || m.subCard.kind !== "finish") continue;
    keep(m.subCard.sub_id, m.subCard.ts, m);
  }
  for (const e of input.subCards ?? []) {
    if (e.kind !== "finish" || rowIds.has(e.id)) continue;
    keep(e.sub_id, e.ts, poolRow(e));
  }
  return new Map([...best].map(([sub, b]) => [sub, b.row]));
}

/** A todo id as the todo system writes it (`pc-0031`, `mac2-0007`), found inside a
 *  name or a verdict. Not part of a longer word; 4 or more digits keep `utf-8` and `gpt-4` out. */
// The label is a device kind plus an optional number (ai-todos-format.md: `pc`, `mac`, `pc2`).
// Any other word before four digits (`port-3000`, `iso-8601`, `audit-2026-11-16`) is a name, so
// no lookahead is needed to keep a short suffix (`pc-0031-2`) from hiding the id.
const TODO_ID_IN = /(?<![A-Za-z0-9])((?:pc|mac|linux)[0-9]*-[0-9]{4,})(?![0-9A-Za-z])/i;

/** The todo a sub worked on: the id its name carries, else the one its latest
 *  finish verdict leads with. Nothing else is read: a report text mentions other
 *  todos in passing, and a wrong group hides a task. */
export function todoIdOf(name: string, verdict: string | null | undefined): string | null {
  const hit = TODO_ID_IN.exec(name) ?? TODO_ID_IN.exec((verdict ?? "").slice(0, 40));
  return hit ? hit[1]!.toLowerCase() : null;
}

/** A sub name as a title: its todo id and the separators around it dropped, dashes
 *  and underscores read as spaces, first letter up. "" when nothing else is left. */
export function taskTitle(name: string): string {
  const plain = name.replace(TODO_ID_IN, " ").replace(/[-_]+/g, " ").replace(/^[\s:.,]+|[\s:.,]+$/g, "").replace(/\s+/g, " ");
  return plain ? plain[0]!.toUpperCase() + plain.slice(1) : "";
}

/** The tabs of the Attachments card, in the order they are drawn. */
export const ATTACH_TABS = ["previews", "images", "files", "links"] as const;
export type AttachTab = (typeof ATTACH_TABS)[number];

/** A tab id read off the DOM, or null for anything else. */
export function attachTabOf(id: string | undefined): AttachTab | null {
  return ATTACH_TABS.find((t) => t === id) ?? null;
}

export interface LinksState {
  links: LinkItem[];
  files: FileItem[];
  /** The chat's previews; null when it and its family made none or the Previews tab is off. */
  previews: PreviewWindowState | null;
  /** Newest first. */
  images: DashImage[];
  /** The tabs Joe has not switched off in Settings; Links and Files always draw. */
  tabs: AttachTab[];
}

/** Attachments (the Links and files card): what the chat produced (a ticket, a
 *  PR, a CI run, sources), the files it touched or showed, its previews and its
 *  images, as four tabs of one card. Links and files come from its own rows
 *  (links-model.ts), previews from the list_previews feed, images from the
 *  Messages gallery's own collection. It also hosts the three quick-view
 *  buttons, so it draws when it has anything, and also once the chat has a
 *  plan, which is a job rather than a one-question chat: those buttons are then
 *  worth having even before the first link. A quick one-question chat still
 *  collapses. */
export function deriveLinks(ctx: DeriveCtx): LinksState | null {
  const { input } = ctx;
  // A main chat's Plan card carries each feature's latest preview or image, and each sub keeps its own
  // Attachments card (Joe, 2026-11-23).
  if (input.mainChat || !sectionOn(input.sections, "links")) return null;
  const links = extractLinks(input.messages);
  const files = extractFiles(input.messages);
  const off: Record<AttachTab, boolean> = { previews: !sectionOn(input.sections, "preview"), images: !sectionOn(input.sections, "images"), files: false, links: false };
  const tabs = ATTACH_TABS.filter((t) => !off[t]);
  const previews = derivePreviewWindow(ctx);
  const images = tabs.includes("images") ? [...(input.images ?? [])].reverse() : [];
  if (links.length === 0 && files.length === 0 && !previews && images.length === 0 && input.plans.length === 0) return null;
  return { links, files, previews, images, tabs };
}

/** The previews one other chat of the family pushed, newest first. */
export interface PreviewGroup {
  owner: string;
  items: PreviewMeta[];
}

export interface PreviewWindowState {
  /** Every preview this chat pushed itself, newest first: the first is the big
   *  tile, the rest the strip under it. */
  own: PreviewMeta[];
  /** The rest of the family's previews, one group per chat, the group with the
   *  newest preview first. Behind a fold: they are not this chat's. */
  others: PreviewGroup[];
  /** How many previews `others` holds. */
  otherCount: number;
}

/** The Previews tab: the previews this chat pushed (never another
 *  chat's: Joe 2026-11-11, "maybe that chat didnt even have a preview"), plus
 *  a fold naming how many the rest of the family made. A preview's owner is
 *  whoever pushed its live version, so a slug another chat re-pushed moves to
 *  that chat. A comparison table is a preview like any other, so it lands here
 *  too instead of in a card of its own. */
export function derivePreviewWindow({ input }: DeriveCtx): PreviewWindowState | null {
  if (!sectionOn(input.sections, "preview")) return null;
  const sid = input.sessionId;
  if (!sid) return null;
  const own: PreviewMeta[] = [];
  const groups = new Map<string, PreviewMeta[]>();
  for (const m of input.previews ?? []) {
    if (!m.session_id) continue;
    if (m.session_id === sid) own.push(m);
    else {
      const g = groups.get(m.session_id);
      if (g) g.push(m);
      else groups.set(m.session_id, [m]);
    }
  }
  // The list is newest first, so Map insertion order is already newest group first.
  const others = [...groups].map(([owner, items]) => ({ owner, items }));
  const otherCount = others.reduce((n, g) => n + g.items.length, 0);
  if (own.length === 0 && otherCount === 0) return null;
  return { own, others, otherCount };
}

/** Test progress: the counts of a test run the chat started through scripts/test-progress.mjs,
 *  live while it runs and as it ended. Right column under Plan. Draws nothing until a run
 *  reported, and raises nothing (no Waiting-on-you item) even when a test failed. */
export function deriveTests({ input }: DeriveCtx): TestProgressState | null {
  return deriveTestProgress(input.testProgress, sectionOn(input.sections, "tests"), input.now ?? Date.now());
}

export interface ChangesState {
  files: ChangedFile[];
}

/** Changes: files the chat edited since Joe last wrote. Off unless Joe turns it on. A sub's own dashboard always draws it, for
 *  everything the sub changed (its only "Joe" is the main chat's brief), with the lines each file gained and lost. */
export function deriveChanges({ input, lastJoe }: DeriveCtx): ChangesState | null {
  if (!input.sub && !sectionOn(input.sections, "changes")) return null;
  const files = changedFiles(input.messages, input.sub ? 0 : lastJoe + 1);
  return files.length > 0 ? { files } : null;
}

/** A sub's Brief card: what the main chat asked of it, read from the stored brief. Draws nothing on any other chat, and
 *  nothing until the read lands or when the brief has no words. */
export interface BriefState {
  brief: SubBrief;
}

export function deriveBrief({ input }: DeriveCtx): BriefState | null {
  const brief = input.sub?.brief;
  return brief && (brief.task || brief.goal || brief.doneWhen) ? { brief } : null;
}

/** A sub's Checks card: the test, type-check, lint and build commands it ran and how each ended. */
export function deriveChecks({ input }: DeriveCtx): ChecksState | null {
  return input.sub ? deriveChecksOf(input.messages) : null;
}


/** The Jarvis chat's Usage card on a desktop (agreed picture docs/design/jarvis-home/4-usage-spot.png). Its dials draw
 *  from the window's shared usage source (usage-card.ts), so the zone only says where the card stands. */
export interface UsageZoneState {
  readonly jarvis: true;
}
const USAGE_ZONE: UsageZoneState = { jarvis: true };

/** Usage: only on the Jarvis chat. A desktop draws it as a card above Projects; the phone has no header dials any more
 *  (Joe, 2026-12-31) and draws it on Jarvis's Dashboard page. */
export function deriveUsage({ input }: DeriveCtx): UsageZoneState | null {
  return input.jarvis ? USAGE_ZONE : null;
}

/** Whether the project's page has the built-in card `id` hidden (Jarvis's `dashboard_card` `builtins` action, written when Joe asks
 *  for it in words). Nothing is hidden until the first read lands or for a project nobody set up, so every built-in card shows. */
function builtinHidden(input: DashboardInput, id: string): boolean {
  return input.projectStats?.hiddenBuiltins?.includes(id) === true;
}

/** A project's Todos chart: the daemon's per-day counts of the project's todo files (project_dashboard/todo_stats.rs). `stats` is
 *  null while the first read is out, which the card draws as a placeholder instead of leaving a gap. */
export interface TodosState {
  stats: TodoStats | null;
}

/** Todos: only on a project's page, as the old project page's chart card (Joe, 2026-12-30, "little charts for how many to-dos we
 *  have left"). A project with no todo files draws no card. Right column under the Plan card. */
export function deriveTodos({ input }: DeriveCtx): TodosState | null {
  if (!input.projectScope || !sectionOn(input.sections, "todos") || builtinHidden(input, "todo_chart")) return null;
  const side = input.projectStats;
  if (!side) return { stats: null };
  return side.todoStats?.days.length ? { stats: side.todoStats } : null;
}

/** A project's Previews card: the pages the project's chats pushed, newest first. */
export interface ProjectPreviewsState {
  items: PreviewMeta[];
}

/** Previews: only on a project's page (Joe, 2026-12-30: "little previews for what kind of previews we have"). The Jarvis chat's
 *  preview list is unscoped (every project's pages), so the card keeps the ones a chat homed in the project pushed. A project
 *  with none draws no card. Right column under the Todos card. */
export function deriveProjectPreviews({ input }: DeriveCtx): ProjectPreviewsState | null {
  const scope = input.projectScope;
  if (!scope || !sectionOn(input.sections, "previews")) return null;
  const items = (input.previews ?? []).filter((m) => !!m.session_id && scope.chatIds.has(m.session_id));
  return items.length > 0 ? { items } : null;
}

/** A project's Ship card: each repo's branch and what it has not shipped. `repos` is null while the first read is out. */
export interface ShipState {
  repos: RepoShip[] | null;
}

/** Ship: only on a project's page, as the old page's Ship state card in the mock's compact form (Joe, 2026-12-30). A placeholder
 *  until the project's snapshot lands, no card for a project with no git state. Right column under the Previews card. */
export function deriveShip({ input }: DeriveCtx): ShipState | null {
  if (!input.projectScope || !sectionOn(input.sections, "ship") || builtinHidden(input, "ship")) return null;
  const side = input.projectStats;
  if (!side) return { repos: null };
  return side.ship.length > 0 ? { repos: side.ship } : null;
}

/** The cards chats made for the project (the `dashboard_card` tool), each drawn as its own card under the Ship card. */
export interface CustomCardsState {
  cards: CardView[];
}

/** Chat-made cards: only on a project's page, as the old page's custom cards (Joe, 2026-12-30, mock "Project page additions").
 *  Disabled cards stay in the card config modal and never draw. Nothing draws until the project's first read lands or for a
 *  project with no enabled card: most projects have none, so a placeholder would flash a card that then vanishes. */
export function deriveCustomCards({ input }: DeriveCtx): CustomCardsState | null {
  if (!input.projectScope || !sectionOn(input.sections, "cards")) return null;
  const cards = (input.projectStats?.cards ?? []).filter((v) => v.config.enabled);
  return cards.length > 0 ? { cards } : null;
}

/** A project's Due card: the todos with a due date, five day counts and the missed. */
export interface DueState {
  due: DueSummary;
}

/** Due: only on a project's page, as the old page's Due card (Joe, 2026-12-30, Project page additions: Due and Next up). Nothing
 *  draws until the project's first read lands or while nothing is due soon or missed: a quiet project gains no empty card. */
export function deriveDue({ input }: DeriveCtx): DueState | null {
  if (!input.projectScope || !sectionOn(input.sections, "due") || builtinHidden(input, "due")) return null;
  const due = input.projectStats?.due;
  // The same rule as the old page's `dueVisible` (project-dashboard/due-model.ts), which a shared file cannot import.
  return due && due.missed_ids.length + due.days.reduce((n, d) => n + d.count, 0) > 0 ? { due } : null;
}

/** A project's Next up card: what PLAN.md says is next, then the scheduled items. */
export interface NextUpState {
  plan: PlanItem[];
  scheduled: ScheduledRow[];
}

/** Next up: only on a project's page, as the old page's Next up card. No card until the first read lands or when the project has
 *  neither a plan nor a scheduled item. */
export function deriveNextUp({ input }: DeriveCtx): NextUpState | null {
  if (!input.projectScope || !sectionOn(input.sections, "nextUp") || builtinHidden(input, "next_up")) return null;
  const side = input.projectStats;
  return side && (side.plan.length > 0 || side.scheduled.length > 0) ? { plan: side.plan, scheduled: side.scheduled } : null;
}

/** A project's Running card: the dev servers listening on a port in the project's folder. */
export interface RunningState {
  servers: ServerRow[];
}

/** Running: only on a project's page, as the old page's Running card. No card until the first read lands or while nothing runs. */
export function deriveRunning({ input }: DeriveCtx): RunningState | null {
  if (!input.projectScope || !sectionOn(input.sections, "running") || builtinHidden(input, "running")) return null;
  const servers = input.projectStats?.servers ?? [];
  return servers.length > 0 ? { servers } : null;
}

/** `dash` is the phone Jarvis's Dashboard page (phone-pages.ts); a desktop has no such column. */
export type Column = "left" | "right" | "dash";

interface ZoneDef<T> {
  /** Left = what Joe must look at, right = what stays put. A function picks per draw (the Usage card moves to `dash` on a phone). */
  column: Column | ((ctx: DeriveCtx) => Column);
  /** Sort order inside the column, lowest on top. Longer-lived cards sit higher. A function picks per draw (Changes leaves the
   *  bottom for a sub, where it sits with the Brief and Checks). */
  order: number | ((ctx: DeriveCtx) => number);
  derive(ctx: DeriveCtx): T | null;
}

function zone<T>(def: ZoneDef<T>): ZoneDef<T> {
  return def;
}

/** A project's page (project-scope.ts) no longer reads the Jarvis chat's own transcript: the zones that do (tests, picks,
 *  links, changes) and the two Jarvis cards stay off it. */
const unscoped = <T>(derive: (ctx: DeriveCtx) => T | null) => (ctx: DeriveCtx): T | null => (ctx.input.projectScope ? null : derive(ctx));

/** The project's Plan card: Jarvis's transcript holds no plan of the project's, so only the subs and chats it runs there draw. */
const scopedPlan = (ctx: DeriveCtx): ReturnType<typeof derivePlan> => derivePlan({ input: { ...ctx.input, messages: [], plans: [] }, lastJoe: -1 });

/** Every dashboard zone. The Feed and Plan sit on top of their column; the Jarvis chat's Projects card takes the Plan's place. */
export const ZONES = {
  // The Jarvis chat's screen (jarvis-model.ts): its projects lead the right column, and every project's asks are cards
  // of its Feed (jarvis-feed.ts). Any other chat draws no Projects card.
  // Usage stands above Projects on the Jarvis chat's desktop screen.
  usage: zone({ column: (ctx) => (ctx.input.jarvis?.phone ? "dash" : "right"), order: 4, derive: unscoped(deriveUsage) }),
  jarvisProjects: zone({ column: "right", order: 6, derive: unscoped(({ input }) => deriveJarvisProjects(input.jarvis)) }),
  // The Feed leads the left column: it replaced the Answers, Waiting on you, Result, Waiting-elsewhere, Notes and Drafts cards.
  feed: zone({ column: "left", order: 5, derive: deriveFeed }),
  // The Jarvis chat draws no Plan card: its Projects card shows what every project runs. A project's page draws its own.
  // A sub's own dashboard (pc-2054, variant C): the Brief leads the right column, then the Plan card, Changes and Checks.
  brief: zone({ column: "right", order: 8, derive: deriveBrief }),
  plan: zone({ column: "right", order: 10, derive: (ctx) => (ctx.input.projectScope ? scopedPlan(ctx) : ctx.input.jarvis ? null : derivePlan(ctx)) }),
  changes: zone({ column: "right", order: (ctx) => (ctx.input.sub ? 10.4 : 50), derive: unscoped(deriveChanges) }),
  checks: zone({ column: "right", order: 10.6, derive: deriveChecks }),
  due: zone({ column: "right", order: 11, derive: deriveDue }),
  tests: zone({ column: "right", order: 12, derive: unscoped(deriveTests) }),
  nextUp: zone({ column: "right", order: 13, derive: deriveNextUp }),
  todos: zone({ column: "right", order: 14, derive: deriveTodos }),
  previews: zone({ column: "right", order: 16, derive: deriveProjectPreviews }),
  ship: zone({ column: "right", order: 18, derive: deriveShip }),
  running: zone({ column: "right", order: 19, derive: deriveRunning }),
  cards: zone({ column: "right", order: 20, derive: deriveCustomCards }),
  links: zone({ column: "right", order: 40, derive: unscoped(deriveLinks) }),
};

export type ZoneId = keyof typeof ZONES;
export type ZoneState<K extends ZoneId> = NonNullable<ReturnType<(typeof ZONES)[K]["derive"]>>;

export type DrawnZone = { [K in ZoneId]: { id: K; column: Column; state: ZoneState<K> } }[ZoneId];

export interface DashboardState {
  strip: StripState | null;
  /** Zones with something to show, each column's in its own order. */
  left: DrawnZone[];
  right: DrawnZone[];
  /** The phone Jarvis's Dashboard page; empty everywhere else. */
  dash: DrawnZone[];
}

export function deriveDashboard(input: DashboardInput): DashboardState {
  const ctx: DeriveCtx = { input, lastJoe: lastIndexWhere(input.messages, isJoeMessage) };
  const drawn: (DrawnZone & { order: number })[] = [];
  for (const id of Object.keys(ZONES) as ZoneId[]) {
    const def = ZONES[id] as ZoneDef<unknown>;
    const state = def.derive(ctx);
    if (state !== null) {
      const column = typeof def.column === "function" ? def.column(ctx) : def.column;
      const order = typeof def.order === "function" ? def.order(ctx) : def.order;
      drawn.push({ id, column, state, order } as DrawnZone & { order: number });
    }
  }
  drawn.sort((a, b) => a.order - b.order);
  const bare = ({ order: _o, ...z }: DrawnZone & { order: number }): DrawnZone => z as DrawnZone;
  return {
    strip: deriveStrip(input),
    left: drawn.filter((z) => z.column === "left").map(bare),
    right: drawn.filter((z) => z.column === "right").map(bare),
    dash: drawn.filter((z) => z.column === "dash").map(bare),
  };
}
