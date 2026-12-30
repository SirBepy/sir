// Reply on a Feed row: the message box quotes it, and the next send goes where the row's writer
// is (feed-reply.ts): this chat, the sub alone, or this chat when the sub is closed or gone
// (split out of chat-dashboard.ts, pc-1986).

import type { ChatRenderer } from "../../../shared/chat/chat-renderer";
import type { FeedRow } from "../../../shared/chat/dashboard/feed-model";
import { WAITS_IN_ITS_CHAT } from "../../../shared/chat/dashboard/jarvis-feed";
import { state } from "../state";
import { mergedSubs, planReply, replyLead, replyTargetFor, subReachable } from "./feed-reply";
import { sendToSub } from "./sub-composer";

export function replyToRow(renderer: ChatRenderer, row: FeedRow, sent: () => void, answer?: (text: string) => void): void {
  const composer = state.composer;
  const mainId = renderer.sessionId;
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
  const reachable = (id: string): boolean => subReachable(state.sessions.find((s) => s.session_id === id), mainId, mergedSubs(renderer.subCardPool).has(id));
  const plan = planReply(row, reachable);
  composer.setReply(replyTargetFor(row, plan, {
    sendToSub: async (subId, blocks) => {
      // The sub can close or merge between the click and the send: a send then would wake it. The strip
      // is re-planned (now falling back to this chat) and the text goes back to the box for another Enter.
      if (!reachable(subId)) {
        replyToRow(renderer, row, sent);
        throw new Error("The sub is no longer open");
      }
      const name = plan.to === "sub" ? plan.name : "That sub";
      const cwd = String(state.sessions.find((s) => s.session_id === subId)?.cwd ?? renderer.paginator.cwdHint ?? ".");
      return sendToSub(subId, cwd, blocks, () => `${name} is mid-turn. Your message goes out when it finishes.`);
    },
    onSent: sent,
  }));
}
