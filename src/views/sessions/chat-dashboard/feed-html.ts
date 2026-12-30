// The Feed's markup (feed-card.ts owns the DOM and the behaviour). Pure string builders, so a
// unit test can read a row without a document. Every chat mark goes through chatMenuAttr (the
// right-click menu of the chat that wrote the row) and the model-and-effort words are never
// drawn here: a row shows no names or avatars, and its kind is a small icon, never a word
// (feed-card-anatomy.ts, docs/chat-dashboard-feed-spec.md, section 2). A row is a topic card: its
// `data-fd-item` is the topic key and its `data-fd-key` the newest message's key.

import { previewDocument } from "../permission-modal/option-preview-doc";
import { inlineLocalImages } from "../permission-modal/option-preview-images";
import { escapeHtml } from "../../../shared/escape-html";
import { localTime } from "../../../shared/formatters";
import { chatMenuAttr } from "../../../shared/chat/chat-menu-target";
import { renderMarkdown, renderTextBlock } from "../../../shared/chat/chat-transforms";
import { contextLineOf } from "../../../shared/chat/chat-classifiers";
import type { ChatDetail } from "../../../shared/chat/chat-details";
import { releaseLinesMd } from "./feed-release-lines";
import { bodyOf, headlineOf } from "../../../shared/chat/chat-message-kinds";
import { dayLabel, isUnseenCleared, type FeedRow, type FeedSource } from "../../../shared/chat/dashboard/feed-model";
import { detailKey } from "../../../shared/chat/dashboard/feed-rail-model";
import type { PreviewMeta } from "../../../types/ipc.generated";
import type { FeedContextData, FeedContextMessage } from "./feed-api";
import { topicKindOf } from "../../../shared/chat/dashboard/topic-kind";
import { textWithoutSteps } from "../../../shared/chat/dashboard/topic-clearing";
import { cardTabsHtml, kindMarkHtml, midHtml, updatesHtml } from "./feed-card-anatomy";
import { visualFoldHtml, visualSlotHtml } from "./feed-visual-slot";
import { checklistHtml } from "./feed-checklist";
import type { DraftCard } from "../../../shared/chat/dashboard/draft-card-model";
import { draftBodyHtml, draftSentMetaHtml } from "./feed-draft-html";
import { clearableByDay } from "./feed-clear-all";
import { asksHeaderHtml, ASKS_KEY, dayHeaderHtml, pinMarksHtml, pinnedHeaderHtml, PINNED_KEY } from "./feed-pins";
import { trayHtml } from "./feed-swipe";
import { tabsHtml, type FeedTab } from "./feed-tabs";
import { askPickHtml, yesNoHtml } from "./feed-yesno";
import { reminderHtml } from "./feed-reminder";
import { FACE_SLOT_HTML, faceHtml, type FaceMode } from "./feed-face";

/** What the Context fold has for one row, in memory only (one fetch per opened fold). */
export interface FeedCtx {
  loading: boolean;
  failed: boolean;
  started: FeedContextMessage | null;
  /** Oldest first. */
  earlier: FeedContextMessage[];
  /** Messages remain before the loaded page: Show earlier steps back 2 more. */
  hasMore: boolean;
  /** The fetch ran at least once. */
  loaded: boolean;
}

export function emptyCtx(): FeedCtx {
  return { loading: false, failed: false, started: null, earlier: [], hasMore: false, loaded: false };
}

/** A page of the fold lands before the messages already loaded. */
export function mergeCtx(ctx: FeedCtx, page: FeedContextData, firstPage: boolean): FeedCtx {
  return {
    loading: false, failed: false, loaded: true, hasMore: page.has_more,
    started: firstPage ? page.started_by : ctx.started,
    earlier: [...page.earlier, ...ctx.earlier],
  };
}

export interface FeedHtmlCtx {
  /** The chat this dashboard shows: a row it wrote carries no id of its own. */
  sessionId: string | null;
  /** Keys of the open rows. */
  open: ReadonlySet<string>;
  /** Keys of the cards whose "N updates" fold is open. */
  updOpen?: ReadonlySet<string>;
  /** Keys of the draft cards showing their Note tab (a card is on its Draft tab until Joe presses Note). */
  noteTab?: ReadonlySet<string>;
  /** Keys of the draft cards whose Note tab Joe has opened: the unread dot on the tab goes. */
  noteRead?: ReadonlySet<string>;
  /** Keys of the cards whose visuals are opened under the body (the slot on the right was tapped). */
  visOpen?: ReadonlySet<string>;
  /** Keys whose Context fold is open. */
  ctxOpen: ReadonlySet<string>;
  ctx: ReadonlyMap<string, FeedCtx>;
  /** The first line of a chat's task, "" until read (sub-kinds.ts). */
  task(chatId: string): string;
  previews: readonly PreviewMeta[];
  now: number;
  /** `detailKey`s of the open detail cards: their links draw tinted. */
  details: ReadonlySet<string>;
  /** No room for the rail (a one-column window, or no dashboard grid): an open detail unfolds inside its row. */
  inline: boolean;
  /** The drafts store's draft behind a draft card (draft-card-model.ts); null, or absent, while it is not read or holds no such draft. */
  draft?(row: FeedRow): DraftCard | null;
  /** Where a card another project holds draws that project's face (feed-face.ts); absent or null: no faces. */
  faces?: FaceMode;
}

/** One line of text for the closed state: markdown marks and link targets dropped. */
export function plainOf(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^#+\s*/gm, "")
    // A bold line that stands alone is a section label (a finish's "Your move"): joined on one line it would glue to its first
    // item. It keeps its newline so the bullet strip below still sees the next line's marker, and a bold list item never matches.
    .replace(/^\*\*([^*\n]+?)\*\*[ \t\r]*\n/gm, (_, label: string) => (/[.:!?]$/.test(label) ? `${label}\n` : `${label}:\n`))
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/[*`>]/g, "")
    // An underscore between two word characters is part of a name (TRELLO_API_KEY), not emphasis.
    .replace(/(?<![A-Za-z0-9_])_+|_+(?![A-Za-z0-9_])/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** A row with no verdict (a handoff, an artifact) leads with its text's first line. */
function split(row: FeedRow): { verdict: string; body: string } {
  if (row.verdict.trim()) return { verdict: row.verdict.trim(), body: row.text };
  const head = headlineOf(row.text);
  return { verdict: plainOf(head), body: bodyOf(row.text) };
}

/** The words a row leads with, and what the Reply strip quotes. */
export function rowVerdict(row: FeedRow): string {
  return split(row).verdict;
}

/** The text under the words a row leads with, as written (markdown): what an opened card or History line reads. */
export function rowBody(row: FeedRow): string {
  return split(row).body;
}

/** The row's message as one plain line, for the Reply strip. */
export function rowSnippet(row: FeedRow): string {
  return plainOf(split(row).body);
}

/** The key of the list item a node sits in: a card's identity, which a click or a key press on any part of it names. */
export function itemKeyOf(el: Element | null): string {
  return el?.closest<HTMLElement>(".fd-item")?.dataset.fdItem ?? "";
}

const timeOf = (ms: number): string => (ms ? localTime(new Date(ms)) : "");

/** The quote bubble the Context fold draws a message in (one blockquote style app-wide). */
export function ctxQuoteHtml(m: FeedContextMessage, who: string): string {
  const quoted = m.text.split("\n").map((l) => `> ${l}`).join("\n");
  const cls = m.brief ? "fd-q is-brief" : "fd-q";
  return `<div class="${cls}">${renderMarkdown(`> **${who}:**\n${quoted}`)}</div>`;
}

/** The transcript's compaction mark (chat-transforms.ts `compact-marker`), in the fold's quiet type. */
const COMPACTED_LINE = `<i class="ph ph-stack" aria-hidden="true"></i><span>Compacted the chat</span>`;

/** A short stable digest of `text`, so two hand-overs of one length at one time keep apart. */
function hashOf(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 33) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** A `/compact` is an event, not something Joe said: one quiet line, and the hand-over it was given (often a whole
 *  page of open jobs and decisions) waits behind a click on it. */
function compactedHtml(handover: string, atMs: number): string {
  if (!handover) return `<p class="fd-ctx-note fd-ctx-ev">${COMPACTED_LINE}</p>`;
  // data-ev names this compaction so a redraw of the fold (Show earlier) can keep an opened hand-over open.
  return `<details class="fd-ctx-ev" data-ev="${atMs}-${hashOf(handover)}"><summary class="fd-ctx-note" title="Show what the chat kept">${COMPACTED_LINE}<i class="ph ph-caret-down fd-ctx-ev-c" aria-hidden="true"></i></summary>`
    + `<div class="fd-ctx-ev-b">${renderMarkdown(handover)}</div></details>`;
}

/** One message of the fold, read as the transcript reads it: the CLI's command lines never show as raw tags, and a
 *  line that is only bookkeeping (a command's stdout, the caveat before a local command) draws nothing. */
function ctxMessageHtml(m: FeedContextMessage): string {
  const line = contextLineOf(m.text);
  if (line.kind === "none") return "";
  if (line.kind === "compacted") return compactedHtml(line.handover, m.at_ms);
  return ctxQuoteHtml({ ...m, text: line.text }, m.brief ? "Brief" : "Joe");
}

/** Joe's words as the answers model read them stand in where no transcript key finds the message (a sub's
 *  answer with no hand-off call in this chat's transcript). */
function joeFallback(row: FeedRow): FeedContextMessage | null {
  return row.joeText ? { role: "user", text: row.joeText, at_ms: 0, brief: false } : null;
}

/** The fold has nothing to hold: the chat's own row, no message of Joe's to show. A sub's row keeps it for its From line. */
export function noContext(row: FeedRow, c: FeedCtx | undefined): boolean {
  if (row.sources) return row.sources.length === 0;
  if (!row.writer.own && row.writer.id) return false;
  if (row.joeText || row.startedFor) return false;
  return !row.contextKey || (!!c?.loaded && !c.started && c.earlier.length === 0);
}

/** What the fold holds: only Joe's messages (the chat's own sends are rows or were read already), then the From line. */
export function ctxBodyHtml(row: FeedRow, c: FeedCtx | undefined, h: FeedHtmlCtx): string {
  if (row.sources) return originalsHtml(row, h);
  const parts: string[] = [];
  const started = c?.started ?? (c?.loading && !c.loaded ? null : joeFallback(row));
  // A message that is only bookkeeping draws nothing, so it must not count as shown: the
  // "Started for" and "Nothing earlier" notes stand in for it.
  const startedHtml = started ? ctxMessageHtml(started) : "";
  if (c?.loading && !c.loaded) parts.push(`<p class="fd-ctx-note">Loading...</p>`);
  else if (c?.failed) parts.push(`<p class="fd-ctx-note">Could not read the chat's earlier messages.</p>`);
  else if (c?.loaded && !startedHtml && c.earlier.length === 0) parts.push(`<p class="fd-ctx-note">Nothing earlier to show.</p>`);
  if (c?.hasMore) parts.push(`<button type="button" class="fd-more" data-act="fd-earlier">Show earlier</button>`);
  for (const m of c?.earlier ?? []) parts.push(ctxMessageHtml(m));
  if (startedHtml) parts.push(startedHtml);
  // No message of Joe's reached this sub: say what the main chat started it for rather than show an empty fold.
  else if (row.startedFor) parts.push(`<p class="fd-ctx-note fd-ctx-started">Started for: ${escapeHtml(row.startedFor)}</p>`);
  parts.push(fromHtml(row.writer, h));
  return parts.join("");
}

function fromHtml(w: FeedRow["writer"], h: FeedHtmlCtx): string {
  if (w.own) return `<span class="fd-from">From this chat</span>`;
  // A sub's draft names its writer but carries no id to open.
  if (!w.id) return `<span class="fd-from">From ${escapeHtml(w.name)}</span>`;
  return `<button type="button" class="fd-from is-link" data-act="fd-from" data-sub="${escapeHtml(w.id)}"${chatMenuAttr(w.id)}>From ${escapeHtml(w.name)}${h.task(w.id) ? ` &middot; ${escapeHtml(h.task(w.id))}` : ""}</button>`;
}

/** A legacy card's detail ids carry their message's place: two messages may both define `why`. */
export function sourceDetails(sources: readonly FeedSource[]): ChatDetail[] {
  return sources.flatMap((s, i) => (s.details ?? []).map((d) => ({ ...d, id: `${i}.${d.id}` })));
}

/** The messages behind a legacy card, each as it was written, with its own detail links. */
function originalsHtml(row: FeedRow, h: FeedHtmlCtx): string {
  return (row.sources ?? []).map((s, i) => {
    const { verdict, body } = split({ ...row, verdict: s.verdict, text: s.text });
    // A draft's message is its wording; the card itself only has the button into Drafts.
    const text = s.draftBody ? renderMarkdown(s.draftBody, true) : linkDetails(renderMarkdown(body.replaceAll("](#d:", `](#d:${i}.`)), row, h.details);
    const when = s.at ? `<time class="fd-at" title="${escapeHtml(new Date(s.at).toLocaleString())}">${escapeHtml(`${dayLabel(s.at, h.now)} ${timeOf(s.at)}`)}</time>` : "";
    return `<div class="fd-o"><div class="fd-o-top"><span class="fd-o-v">${escapeHtml(verdict)}</span>${when}</div>`
      + (text ? `<div class="fd-text fd-o-text">${text}</div>` : "")
      + `${fromHtml(s.writer, h)}</div>`;
  }).join("");
}

const MD_LINK = /\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g;
const BARE_LINK = /https?:\/\/[^\s)\]<>"'`]+/g;
/** The card offers its messages' links, not a link list. */
const LINKS_SHOWN = 3;

/** The web links of a legacy card's messages, a named one under its name. */
export function sourceLinks(sources: readonly FeedSource[]): { url: string; label: string }[] {
  const out = new Map<string, string>();
  for (const s of sources) {
    const all = [s.text, ...(s.details ?? []).map((d) => d.body_md)].join("\n");
    for (const m of all.matchAll(MD_LINK)) out.set(m[2]!, m[1] || m[2]!);
    for (const m of all.matchAll(BARE_LINK)) {
      const url = m[0].replace(/[.,;:!?*_]+$/, "");
      if (!out.has(url)) out.set(url, url.replace(/^https?:\/\/(www\.)?/, ""));
    }
  }
  return [...out].slice(0, LINKS_SHOWN).map(([url, label]) => ({ url, label }));
}

/** What a legacy card's messages offered, on its face: their drafts, their pages and their links. A
 *  draft gets one button that brings its own card into view; with several, each names who it goes to.
 *  A draft with no id has no card to bring, so it gets no button. */
function offersHtml(row: FeedRow, h: FeedHtmlCtx): string {
  const sources = row.sources ?? [];
  const mine = sources.filter((s) => s.kind === "draft" && s.draftId);
  const drafts = mine.map((s) => {
    const label = mine.length === 1 ? "Open the draft" : s.draftRecipient ? `Draft for ${s.draftRecipient}` : s.verdict || "Draft";
    return `<button type="button" class="fd-open-drafts" data-act="fd-dr-goto" data-id="${escapeHtml(s.draftId ?? "")}" title="Show this draft's card"><i class="ph ph-arrow-square-out"></i><span>${escapeHtml(label)}</span></button>`;
  }).join("");
  const pages = sources.map((s) => openPreviewRowBtnHtml({ ...row, kind: "report", previewSlug: s.previewSlug }, h)).join("");
  const links = sourceLinks(sources).map((l) => `<a class="fd-open-drafts fd-link" href="${escapeHtml(l.url)}" title="${escapeHtml(l.url)}" target="_blank" rel="noreferrer"><i class="ph ph-link"></i><span>${escapeHtml(l.label)}</span></a>`).join("");
  return drafts || pages || links ? `<div class="fd-offers">${drafts}${pages}${links}</div>` : "";
}

/** The page a row names. On the Jarvis chat the list holds every project's pages, and two projects can push the same slug:
 *  the row's own writer (a sub) or project chat wins, else the newest page of that slug. */
export function previewOfRow(previews: readonly PreviewMeta[], row: Pick<FeedRow, "previewSlug" | "writer" | "ask">): PreviewMeta | undefined {
  const same = previews.filter((p) => p.slug === row.previewSlug);
  const owners = [row.writer?.id, row.ask?.chatId].filter((id): id is string => !!id);
  return same.find((p) => p.session_id !== null && owners.includes(p.session_id)) ?? same[0];
}

function previewHtml(row: FeedRow, h: FeedHtmlCtx): string {
  const m = previewOfRow(h.previews, row);
  if (!m) return "";
  return `<button type="button" class="fd-pv" data-act="open-preview" data-slug="${escapeHtml(m.slug)}" data-id="${escapeHtml(m.id)}" title="${escapeHtml(m.title)}: open in the preview panel">`
    + `<span class="cdash-pv-tile is-thumb" data-pv-id="${escapeHtml(m.id)}" data-pv-version="${m.version}" style="--pv-w:1280px"><iframe class="cdash-pv-frame" sandbox="allow-scripts" tabindex="-1" aria-hidden="true"></iframe></span></button>`;
}

/** A row that names a page but is not itself a preview row (which draws the page's own tile) gets an
 *  Open preview button. Only when the page is in the list: a button that resolves to nothing would be
 *  a dead click. */
export function openPreviewRowBtnHtml(row: FeedRow, h: FeedHtmlCtx): string {
  if (row.kind === "preview" || !row.previewSlug) return "";
  const m = previewOfRow(h.previews, row);
  if (!m) return "";
  return `<button type="button" class="fd-open-drafts fd-open-pv" data-act="open-preview" data-slug="${escapeHtml(m.slug)}" data-id="${escapeHtml(m.id)}" title="${escapeHtml(m.title)}: open in the preview panel" aria-label="Open preview"><i class="ph ph-monitor-play"></i>Open preview</button>`;
}

const DRILL_LINK = /<a(?:\s[^>]*)?\shref="#d:([^"]*)"[^>]*>([\s\S]*?)<\/a>/g;

/** An open row's text with each `[label](#d:id)` drawn as an underlined link that opens the detail the row's own message
 *  defines (the transcript's drill chips only scan `.msg.assistant`, so a Feed row never got one). An id the message does
 *  not define stays plain text: there is nothing to open, and an anchor with a `#d:` target must never navigate. */
export function linkDetails(html: string, row: FeedRow, open: ReadonlySet<string>): string {
  const known = new Map((row.details ?? []).map((d) => [escapeHtml(d.id), d]));
  return html.replace(DRILL_LINK, (_all, id: string, label: string) => {
    const d = known.get(id);
    if (!d) return label;
    const on = open.has(detailKey(row.key, d.id));
    return `<span class="fd-dlink${on ? " is-on" : ""}" role="button" tabindex="0" data-act="fd-detail" data-d="${id}" aria-expanded="${on}">${label}</span>`;
  });
}

/** One detail card, in the rail (`fd-dcard`) or unfolded inside its row (`fd-dcard is-inline`). Its edge takes the row's tone. */
export function detailCardHtml(row: FeedRow, detail: ChatDetail, inline: boolean): string {
  const off = row.reason !== null;
  const key = detailKey(row.key, detail.id);
  return `<div class="fd-dcard${inline ? " is-inline" : ""}" data-fd-card="${escapeHtml(key)}" data-d="${escapeHtml(detail.id)}" data-tone="${off ? "border" : row.tone}" role="dialog" tabindex="-1" aria-label="${escapeHtml(detail.label)}">`
    + `<div class="fd-dcard-h"><span class="fd-dcard-t">${escapeHtml(detail.label)}<span class="fd-dcard-from">${escapeHtml(split(row).verdict)}</span></span>`
    + `<button type="button" class="fd-dcard-x" data-fd-rail-act="close" aria-label="Close" title="Close"><i class="ph ph-x"></i></button></div>`
    + `<div class="fd-dcard-b" tabindex="0">${renderTextBlock(detail.body_md)}</div></div>`;
}

/** The cards of a row unfolded inside it, in the order the message defines its details. */
function inlineCards(row: FeedRow, h: FeedHtmlCtx): string {
  if (!h.inline) return "";
  return (row.details ?? []).filter((d) => h.details.has(detailKey(row.key, d.id))).map((d) => detailCardHtml(row, d, true)).join("");
}

/** The picture a reply was shown with on its question card: it opens and closes with the row. */
export function replyPictureHtml(row: FeedRow, chat: string | null): string {
  if (!row.replyPreview) return "";
  const doc = previewDocument(inlineLocalImages(row.replyPreview, chat ?? undefined, row.key));
  return `<div class="fd-pic"><div class="fd-pic-in"><iframe class="fd-pic-frame" sandbox="" tabindex="-1" aria-hidden="true" loading="lazy" srcdoc="${escapeHtml(doc)}"></iframe></div></div>`;
}

/** The card's other messages, newest first, each as it was written (its detail links read as plain words: only the newest message's open in the rail). */
function updateEntriesHtml(row: FeedRow, h: FeedHtmlCtx): string {
  return (row.members ?? []).filter((m) => m.key !== row.headKey).map((m) => {
    const { verdict, body } = split(m);
    const when = m.at ? `<time class="fd-at" title="${escapeHtml(new Date(m.at).toLocaleString())}">${escapeHtml(`${dayLabel(m.at, h.now)} ${timeOf(m.at)}`)}</time>` : "";
    const text = body.trim() ? `<div class="fd-text fd-o-text">${linkDetails(renderMarkdown(body), { ...m, details: [] }, h.details)}</div>` : "";
    return `<div class="fd-o"><div class="fd-o-top"><span class="fd-o-v">${escapeHtml(verdict)}</span>${when}</div>${text}</div>`;
  }).join("");
}

/** The same-turn notes a draft card carries (dashboard-feed.ts `joinSameTurnNotes`), oldest first: they are drawn under the
 *  card's Note tab. Only a draft card has any. */
export function joinedNotes(row: FeedRow): FeedRow[] {
  if (row.kind !== "draft" || row.sources) return [];
  return (row.members ?? []).filter((m) => m.joinsDraft && m.key !== row.headKey).reverse();
}

/** The Note tab's pane: only Claude's words (the tab is the title, so the note's own title and time are not repeated). */
function notePaneHtml(notes: readonly FeedRow[], h: FeedHtmlCtx): string {
  const parts = notes.map((m) => {
    const { verdict, body } = split(m);
    const text = body.trim() ? body : verdict;
    return `<div class="fd-cnote-text">${linkDetails(renderMarkdown(text), { ...m, details: [] }, h.details)}</div>`;
  }).join("");
  return `<div class="fd-cnote">${parts}</div>`;
}

/** One row. The edge colour is the kind. A cleared topic is a History line (feed-history.ts), never a row. */
export function rowHtml(row: FeedRow, h: FeedHtmlCtx): string {
  const { verdict, body: said } = split(row);
  const open = h.open.has(row.key);
  // A shipped release opens onto that version's What's new lines; closed, or with no entry for it, it keeps the sub's words.
  const shipped = open && row.releaseVersion ? releaseLinesMd(row.releaseVersion) : null;
  // The checklist draws the steps, so the text does not say each of them a second time.
  const body = shipped ?? (row.checklist ? textWithoutSteps(said, row.steps) : said);
  const ctxOpen = h.ctxOpen.has(row.key);
  const plain = plainOf(body);
  const chat = row.writer.id ?? h.sessionId;
  const time = timeOf(row.at);
  // Two quiet buttons, Reply and Close (x), and no others: Pin and Mute stay in the card's menu, which opens on a right click or a long press
  // (feed-menu.ts), and a phone swipes (feed-swipe.ts). A card still being checked has no Close.
  const reply = `<button type="button" class="fd-act fd-reply" data-act="fd-reply" title="Reply (R)" aria-label="Reply"><i class="ph ph-arrow-bend-up-left"></i></button>`;
  const close = row.live ? "" : `<button type="button" class="fd-act fd-x" data-act="fd-x" title="Close" aria-label="Close"><i class="ph ph-x"></i></button>`;
  const act = reply + close;
  const spin = row.live ? `<i class="ph ph-circle-notch fd-spin" title="Checking" aria-label="Checking"></i>` : "";
  const notes = joinedNotes(row);
  const noteOn = notes.length > 0 && !!h.noteTab?.has(row.key);
  // The "N updates" fold keeps whatever else the card holds: a joined note is the Note tab, not an update.
  const rest = notes.length ? { ...row, members: (row.members ?? []).filter((m) => !notes.includes(m)) } : row;
  // A joined note is the Note tab, so the "earlier from this turn" count does not say it a second time.
  const earlier = row.earlier > 0 && notes.length === 0 ? `<div class="fd-earlier">+${row.earlier} earlier from this turn</div>` : "";
  // A draft card draws its own body (feed-draft-html.ts): who it is for, the wording and its buttons, or the editor's place.
  const isDraft = row.kind === "draft" && !row.sources;
  const dcard = isDraft ? h.draft?.(row) ?? null : null;
  const resolved = isUnseenCleared(row);
  const reason = resolved ? `<span class="fd-reason">${escapeHtml(row.cleared ?? "")}</span>` : "";
  const fold = row.sources ? `${row.sources.length} ${row.sources.length === 1 ? "message" : "messages"}` : "Context";
  const cls = ["fd-row", "mc-card", open ? "is-open" : "", resolved ? "is-resolved" : "", row.faded && !row.pinned ? "is-seen" : "", row.live ? "is-live" : ""].filter(Boolean).join(" ");
  const textHtml = body.trim()
    ? `<div class="fd-body"><div class="fd-text">${open ? linkDetails(renderMarkdown(body), row, h.details) : escapeHtml(plain)}</div></div>`
    : "";
  const tone = row.tone;
  const topicKind = row.topicKind ?? topicKindOf(row);
  // On the Jarvis chat a card another project holds is led by that project's face: in a column beside the card (every
  // card keeps the column, so they all start at one edge), or on a phone in the title line in place of the kind mark.
  const proj = row.ask ?? row.project;
  const face = h.faces && proj ? faceHtml(proj, h.faces) : "";
  const side = h.faces === "side";
  const lead = h.faces === "inline" && face ? face : kindMarkHtml(topicKind, tone);
  // The item (the node's identity) is named by the row's key, a topic card's key; the row inside carries its newest message's key, the one Joe's marks and a test know it by.
  return `<div class="fd-item${side ? " has-face" : ""}" data-fd-item="${escapeHtml(row.key)}">${side ? face || FACE_SLOT_HTML : ""}<div class="${cls}" role="listitem" tabindex="0" data-fd-key="${escapeHtml(row.headKey ?? row.key)}" data-tone="${tone}" data-kind="${row.kind}" data-topic-kind="${topicKind}"${noteOn ? ` data-ctab="note"` : ""}${chatMenuAttr(chat)} aria-label="${escapeHtml(verdict || "Message")}">`
    + `<div class="fd-top">${lead}<span class="fd-verdict">${escapeHtml(verdict)}</span>${reason}<span class="fd-meta">${spin}${pinMarksHtml(row)}${draftSentMetaHtml(dcard)}<time class="fd-at"${row.at ? ` title="${escapeHtml(new Date(row.at).toLocaleString())}"` : ""}>${escapeHtml(time)}</time><span class="fd-acts">${act}</span></span></div>`
    + (notes.length ? cardTabsHtml(notes.length, noteOn, !h.noteRead?.has(row.key)) : "")
    + `${isDraft ? draftBodyHtml(row, dcard, open, plainOf) : midHtml(textHtml, visualSlotHtml(row.visuals, !!h.visOpen?.has(row.key)))}${isDraft ? "" : visualFoldHtml(row.visuals, !!h.visOpen?.has(row.key))}${isDraft ? "" : checklistHtml(row.checklist)}${notes.length ? notePaneHtml(notes, h) : ""}${updatesHtml(rest, !!h.updOpen?.has(row.key), h.updOpen?.has(row.key) ? updateEntriesHtml(rest, h) : "")}${replyPictureHtml(row, chat)}${open ? inlineCards(row, h) : ""}${earlier}${openPreviewRowBtnHtml(row, h)}${row.kind === "preview" ? previewHtml(row, h) : ""}${offersHtml(row, h)}${yesNoHtml(row)}${askPickHtml(row)}${reminderHtml(row)}`
    + (noContext(row, h.ctx.get(row.key)) ? "" : `<div class="fd-ctx${row.sources ? " fd-orig" : ""}${ctxOpen ? " is-open" : ""}"><button type="button" class="fd-ctx-t" data-act="fd-ctx" aria-expanded="${ctxOpen}"><span>${fold}</span><i class="ph ph-caret-down"></i></button>`
      + `<div class="fd-ctx-w"><div class="fd-ctx-in">${ctxOpen ? ctxBodyHtml(row, h.ctx.get(row.key), h) : ""}</div></div></div>`)
    + `</div>${trayHtml(row)}</div>`;
}

/** The ordered list: rows with a day divider where the day changes, once the rows span days. */
export interface FeedListItem {
  /** A row key, or `day:<label>` for a divider. */
  key: string;
  html: string;
}

export function listItems(rows: readonly FeedRow[], h: FeedHtmlCtx, spans: boolean): FeedListItem[] {
  const out: FeedListItem[] = [];
  const clearable = clearableByDay(rows, h.now);
  let pinned = false;
  let asks = false;
  // A label is drawn once: a second divider of the same name would share its list key, and the draw would keep one node of
  // the two and leave the other standing with nothing under it.
  const days = new Set<string>();
  for (const row of rows) {
    // The pinned cards come first (the model sorts them so) under their own header, not a day's.
    if (row.pinned) {
      if (!pinned) {
        pinned = true;
        out.push({ key: PINNED_KEY, html: pinnedHeaderHtml() });
      }
    } else if (row.inAsks) {
      // The cards waiting on Joe come next, by need and not by time, so they have one header of their own, not a day's.
      if (spans && !asks) {
        asks = true;
        out.push({ key: ASKS_KEY, html: asksHeaderHtml() });
      }
    } else if (spans && row.at > 0) {
      const label = dayLabel(row.at, h.now);
      if (!days.has(label)) {
        days.add(label);
        out.push({ key: `day:${label}`, html: dayHeaderHtml(label, clearable.has(label)) });
      }
    }
    out.push({ key: row.key, html: rowHtml(row, h) });
  }
  return out;
}

/** The header strip's content: the Feed | History tabs, and Clear all (dimmed with nothing to clear; it belongs to the
 *  Feed tab, so it is `is-away` on History). */
export function headHtml(tab: FeedTab, canClear: boolean): string {
  return tabsHtml(tab)
    + `<button type="button" class="fd-all${tab === "feed" ? "" : " is-away"}" data-act="fd-all" title="Clear every card that is not pinned (Ctrl+Z brings them back)"${canClear ? "" : " disabled"}${tab === "feed" ? "" : " tabindex=\"-1\""}><i class="ph ph-broom"></i>Clear all</button>`;
}

/** The rows that stand in while the Feed is loading (feed-card.css shows them only under `.is-loading`): shimmer blocks
 *  at a card's own height, outside the list, so no reconcile ever meets them. Each has a face's place, which shows only
 *  where the cards draw faces in a column (the Jarvis chat on a desktop, `.fd-card.has-faces`). */
const SKELETON_HTML = `<div class="fd-skel" aria-hidden="true">${[0, 1, 2, 3].map((i) => `<div class="fd-skel-item" style="--fd-i:${i}"><span class="fd-skel-face v-skeleton"></span><div class="fd-skel-row v-skeleton"></div></div>`).join("")}</div>`;

/** The card's fixed frame: the header strip, the Feed's list with its loading rows and the History tab's, which waits `hidden`. */
export function frameHtml(): string {
  return `<div class="fd-head">${headHtml("feed", false)}</div><div class="fd-list" role="list"></div>${SKELETON_HTML}<div class="fd-hist" role="list" hidden></div>`;
}
