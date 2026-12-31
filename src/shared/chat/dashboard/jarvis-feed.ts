// The Jarvis Feed's asks (docs/design/jarvis-home/README.md, .for_bepy/jarvis-home-build/plan.md round R5a): on the
// Jarvis chat every project's asks are Feed cards, with no Needs you card beside them. The attention queue's items
// (jarvis-source.ts) become Feed candidates here, and a tiny yes/no another project's chat asked names its project.
// The Feed's own rules then place them (feed-contract.ts) and its topic model sorts them above the news. Pure: no DOM,
// no daemon.

import type { AskPick, FeedAskRef, FeedCandidate, FeedKind, FeedProjectRef, FeedTone } from "./feed-model";
import type { TopicCandidate } from "./topic-keys";
import type { TopicKind } from "./topic-kind";
import type { JarvisAsk, JarvisAskKind, JarvisParkedDraft, JarvisSide } from "./jarvis-model";

/** How each kind of ask draws as a Feed card. A draft with an id becomes a draft row and a reminder with an id a reminder
 *  row (Done and Snooze) in `askCandidate`; without one each stays a plain card. */
const SHAPE: Readonly<Record<JarvisAskKind, { kind: FeedKind; tone: FeedTone; topicKind: TopicKind; title: string }>> = {
  question: { kind: "other", tone: "primary", topicKind: "question", title: "A question for you" },
  permission: { kind: "other", tone: "primary", topicKind: "question", title: "A permission for you" },
  secret: { kind: "other", tone: "primary", topicKind: "question", title: "A secret to enter" },
  yes_no: { kind: "other", tone: "warning", topicKind: "yes_no", title: "Yes or no?" },
  stuck: { kind: "blocker", tone: "danger", topicKind: "stuck", title: "Stuck on you" },
  only_you: { kind: "do_this", tone: "warning", topicKind: "only_you", title: "Only you can do this" },
  draft: { kind: "other", tone: "primary", topicKind: "draft", title: "A draft to send" },
  reminder: { kind: "other", tone: "primary", topicKind: "reminder", title: "A reminder" },
};

/** The asks whose card is a prompt of its own chat (a question, permission or secret card, or a yes/no the Feed has no
 *  buttons for): the Jarvis window offers the card itself (permission-modal/gating.ts `isJarvisChat`), so Reply brings it up
 *  there and falls back to opening that chat. */
export const WAITS_IN_ITS_CHAT: ReadonlySet<string> = new Set<JarvisAskKind>(["question", "permission", "secret", "yes_no"]);

/** One queue item as its Feed card. Its topic is its own key (`ask:<item id>`, topic-keys.ts: no writer id), so two asks of
 *  one chat stay two cards; `ask` says which chat it waits in. */
export function askCandidate(a: JarvisAsk, picks?: ReadonlyMap<string, AskPick>): TopicCandidate {
  // A kind the daemon added after this build reads as a question: something waits on Joe, whatever it is.
  const s = SHAPE[a.kind] ?? SHAPE.question;
  // A card the Feed can answer carries its buttons (a question's options, a permission's Allow and Deny, a secret's masked
  // field); any other waits for Reply, which brings its card up. The pick must be of the ask's own kind: an id is the daemon's
  // prompt id, but the queue's kind decides which answer method the card may reach.
  const found = (a.kind === "question" || a.kind === "permission" || a.kind === "secret") && a.sourceId ? picks?.get(a.sourceId) : undefined;
  const pick = found && (found.kind ?? "question") === a.kind ? found : undefined;
  // A Jarvis sub's draft is stored in the project it wrote in, while the queue names Jarvis as the chat that shows it.
  const storeChat = a.kind === "draft" && a.storeChat && a.storeChat !== a.chatId ? a.storeChat : undefined;
  const ask: FeedAskRef = { chatId: a.chatId, kind: a.kind, cwd: a.cwd, projectName: a.projectName, machineId: a.machineId, openId: a.openId, ...(WAITS_IN_ITS_CHAT.has(a.kind) && a.sourceId ? { promptId: a.sourceId } : {}), ...(pick ? { pick } : {}), ...(storeChat ? { storeChat } : {}) };
  // A draft names its id (`SourceRef.id`): its card is a real draft row, read and edited in the store of `ask.chatId`
  // (chat-dashboard.ts reads that store for the Jarvis chat), so Joe opens and copies it here. Without an id it stays a plain card.
  const draft = a.kind === "draft" && a.sourceId ? { kind: "draft" as const, draftId: a.sourceId, draftRecipient: a.text } : null;
  // A reminder names its id (`SourceRef.id`): its card carries Done and Snooze, which act on the daemon's reminder of
  // `ask.chatId` (reminder-source.ts). Without an id it stays a plain card.
  const reminder = a.kind === "reminder" && a.sourceId ? { id: a.sourceId, due: 0, done: false, chatId: a.chatId } : null;
  return {
    key: `ask:${a.id}`, kind: draft ? draft.kind : s.kind, tone: s.tone, topicKind: s.topicKind,
    verdict: a.title.trim() || s.title, text: a.text, at: a.at, order: a.rank,
    writer: { id: null, name: a.projectName, own: false },
    turn: null, live: false, cleared: null, contextKey: null,
    // Every queue item waits on Joe: it breaks a mute, brings a closed topic back and never ages out of the Feed.
    asks: true, ask,
    ...(draft ? { draftId: draft.draftId, draftRecipient: draft.draftRecipient } : {}),
    ...(reminder ? { reminder } : {}),
  };
}

/** The queue's asks as Feed candidates for the Jarvis chat `jarvisId`. An ask Jarvis itself holds is already a row of its own
 *  Feed, except a draft its sub wrote in another project: that store is not Jarvis's own, so Jarvis's own draft rows never list it
 *  (`ownDrafts`: the draft ids those rows hold, null while the store is unread, when no such draft is guessed). A yes/no is always a tiny prompt (daemon/attention/sources.rs), which the Feed's tiny source reads for every chat on
 *  Jarvis and draws with its buttons, so the queue's copy is skipped even before that source's first read lands: drawing it
 *  then would flash a second card that turns into the tiny one. */
export function jarvisAskCandidates(
  side: JarvisSide | undefined, jarvisId: string | null | undefined, picks?: readonly AskPick[], hidden?: readonly string[], ownDrafts?: ReadonlySet<string> | null,
): TopicCandidate[] {
  if (!side?.asks) return [];
  const byId = new Map((picks ?? []).map((p) => [p.id, p]));
  const answered = new Set(hidden ?? []);
  // Only an ask that names another project's store (`storeChat`) is kept: without it nothing reads that draft, so its card would be empty.
  const foreignDraft = (a: JarvisAsk): boolean => a.kind === "draft" && !!a.sourceId && !!a.storeChat && !!ownDrafts && !ownDrafts.has(a.sourceId);
  return side.asks
    .filter((a) => (a.chatId !== jarvisId || foreignDraft(a)) && a.kind !== "yes_no" && !(WAITS_IN_ITS_CHAT.has(a.kind) && a.sourceId && answered.has(a.sourceId)))
    .map((a) => askCandidate(a, byId));
}

/** The verdict a put-aside draft's card leads with when nothing was typed on its first line. */
export const PARKED_TITLE = "An unsent new chat";

/** A put-aside new-chat draft as its Feed card: its first typed line is the title, the rest the body. It waits on Joe like an
 *  ask (never ages out), and its key is its own, so two drafts are two cards. */
export function parkedDraftCandidate(d: JarvisParkedDraft, order: number): TopicCandidate {
  const text = d.text.trim();
  const nl = text.indexOf("\n");
  const first = (nl < 0 ? text : text.slice(0, nl)).trim();
  return {
    key: `parked:${d.id}`, kind: "other", tone: "primary", topicKind: "draft",
    verdict: first || PARKED_TITLE, text: nl < 0 ? "" : text.slice(nl + 1).trim(), at: d.at, order,
    writer: { id: null, name: d.projectName, own: false },
    turn: null, live: false, cleared: null, contextKey: null,
    asks: true, parkedDraft: d.id,
  };
}

const folderKey = (p: string): string => p.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** The listed project a message's `project` names: its name (any case) or its folder, whole or just the folder's own name.
 *  Null when it names none or more than one project, so a wrong tag never draws a wrong face. */
export function projectOfTag(tag: string, side: JarvisSide): FeedProjectRef | null {
  const t = tag.trim().toLowerCase();
  const tf = folderKey(tag);
  if (!t) return null;
  const hits = side.projects.filter((p) => p.name.trim().toLowerCase() === t || folderKey(p.cwd) === tf || folderKey(p.cwd).split("/").pop() === tf);
  const only = new Set(hits.map((p) => p.openId));
  const hit = hits[0];
  return hit && only.size === 1 ? { cwd: hit.cwd, projectName: hit.name, machineId: hit.machineId, openId: hit.openId } : null;
}

/** Shortest project name that counts as a mention: a three-letter name ("app", "sir") is a plain word in most sentences. */
const MIN_MENTION_CHARS = 4;

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The one listed project a row's own words talk about, by name or folder name as a whole word ("hubbub", "Sir Piggy",
 *  "claude_conductor" also as "claude conductor"). Null when it names none or more than one: a name that sits inside a longer
 *  matched one ("Sir" in "Sir Piggy") does not count, but two different projects in one sentence leave the card plain. */
export function projectMentionedIn(words: string, side: JarvisSide, jarvisId: string | null | undefined): FeedProjectRef | null {
  const hay = words.toLowerCase();
  const found = new Map<string, { len: number; ref: FeedProjectRef }>();
  for (const p of side.projects) {
    if (p.openId === jarvisId) continue;
    const leaf = folderKey(p.cwd).split("/").pop() ?? "";
    for (const raw of [p.name.trim(), leaf]) {
      const name = raw.toLowerCase();
      if (name.length < MIN_MENTION_CHARS) continue;
      const spaced = name.replace(/[_-]+/g, " ");
      const re = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${escapeRe(name)}|${escapeRe(spaced)})(?![\\p{L}\\p{N}_])`, "u");
      if (re.test(hay) && (found.get(p.openId)?.len ?? 0) < name.length) found.set(p.openId, { len: name.length, ref: { cwd: p.cwd, projectName: p.name, machineId: p.machineId, openId: p.openId } });
    }
  }
  const hits = [...found.values()];
  const names = hits.map((h) => h.ref.projectName.toLowerCase());
  const outer = hits.filter((_h, i) => !names.some((n, j) => j !== i && n.length > names[i]!.length && n.includes(names[i]!)));
  return outer.length === 1 ? outer[0]!.ref : null;
}

/** A tiny yes/no another project's chat asked: its card names that project, and its face opens it. Jarvis's own stay as they are,
 *  unless the message says which project it is about (`projectTag`: Jarvis's answer to a question about one, or the project of the
 *  ask it answers) or, with no tag, its words name exactly one listed project. */
function withProject<C extends FeedCandidate>(c: C, side: JarvisSide, jarvisId: string | null | undefined): C {
  const tagged = c.projectTag ? projectOfTag(c.projectTag, side) : null;
  if (tagged && tagged.openId !== jarvisId) return { ...c, project: tagged };
  if (!c.projectTag && c.writer.own && !c.tiny) {
    const named = projectMentionedIn(`${c.verdict ?? ""}\n${c.text ?? ""}`, side, jarvisId);
    if (named) return { ...c, project: named };
  }
  const asker = c.tiny?.asker;
  if (asker) {
    if (asker === jarvisId) return c;
    const face = side.faces?.[asker];
    if (!face || face.openId === jarvisId) return c;
    const ask: FeedAskRef = { chatId: asker, kind: "yes_no", cwd: face.cwd, projectName: face.name, machineId: face.machineId, openId: face.openId };
    return { ...c, writer: { ...c.writer, name: face.name }, ask };
  }
  // A row one of Jarvis's helper chats wrote wears the project that chat ran in. It gets only the face, never an `ask`: Reply
  // and the writer's name stay as they are. Jarvis's own words name no project, and a helper in Jarvis's own folder has none.
  const writer = c.writer.own ? null : c.writer.id;
  const face = writer && writer !== jarvisId ? side.faces?.[writer] : undefined;
  if (!face || face.openId === jarvisId) return c;
  return { ...c, project: { cwd: face.cwd, projectName: face.name, machineId: face.machineId, openId: face.openId } };
}

/** One project's own Feed rows as its main chat derived them (dashboard-feed.ts `feedCandidates` over that chat's transcript),
 *  with the face the cards lead with. The source (project-feeds.ts) makes one per project. */
export interface ProjectFeed {
  /** The project's main chat. */
  chatId: string;
  cwd: string;
  name: string;
  machineId: string | null;
  openId: string;
  rows: readonly FeedCandidate[];
}

/** The kind a project's own row carries as its `ask`: not a question that waits in that chat (`WAITS_IN_ITS_CHAT`), so Reply on
 *  the card writes a message to the project's chat. */
export const PROJECT_UPDATE_KIND = "update";

/** Rows that only mean something inside the chat that wrote them: a draft's buttons, a tiny yes/no, a reminder and a rodge draft
 *  each act through that chat's own stores (the queue's asks above already carry the ones that wait on Joe). */
const chatBound = (c: FeedCandidate): boolean => !!(c.draftId || c.tiny || c.reminder || c.rodgeId || c.kind === "draft");

/** The Feed's candidates for what other projects' chats said: each row of each project, led by that project's face. A row keeps
 *  its own text, kind and time, so the Feed's contract places it as it would in the project. Its key is its own (`pf:<chat>:<key>`):
 *  two projects' rows never fold into one card, and a mark Joe writes here stays on the Jarvis chat. Nothing of the Jarvis chat's
 *  own, and no row from the Jarvis chat itself, comes through. */
export function projectFeedCandidates(feeds: readonly ProjectFeed[] | undefined, jarvisId: string | null | undefined): TopicCandidate[] {
  if (!feeds) return [];
  return feeds
    .filter((f) => f.chatId !== jarvisId)
    .flatMap((f) => {
      const ask: FeedAskRef = { chatId: f.chatId, kind: PROJECT_UPDATE_KIND, cwd: f.cwd, projectName: f.name, machineId: f.machineId, openId: f.openId };
      return f.rows
        .filter((c) => !chatBound(c))
        .map((c): TopicCandidate => ({
          // A sub keeps its own name and id (its rows still fold by job); the project's own rows are the project's.
          ...c, key: `pf:${f.chatId}:${c.key}`, writer: c.writer.own || !c.writer.id ? { id: null, name: f.name, own: false } : c.writer,
          // The rows were counted in the project's own transcript: no turn to fold with, no Jarvis transcript row to read its context from.
          turn: null, contextKey: null, order: 0, ask,
        }));
    });
}

/** The Jarvis chat's Feed candidates: its own, with every tiny yes/no from another project named, plus every project's asks,
 *  every project's own rows (`feeds`) and every put-aside new-chat draft. */
export function withJarvisAsks(
  cands: readonly FeedCandidate[], side: JarvisSide, jarvisId: string | null | undefined, feeds?: readonly ProjectFeed[], picks?: readonly AskPick[], hidden?: readonly string[],
  ownStoreRead = false,
): FeedCandidate[] {
  const parked = (side.parked ?? []).map((d, i) => parkedDraftCandidate(d, i));
  const ownDrafts = ownStoreRead ? new Set(cands.flatMap((c) => (c.kind === "draft" && c.draftId ? [c.draftId] : []))) : null;
  return [...cands.map((c) => withProject(c, side, jarvisId)), ...jarvisAskCandidates(side, jarvisId, picks, hidden, ownDrafts), ...projectFeedCandidates(feeds, jarvisId), ...parked];
}
