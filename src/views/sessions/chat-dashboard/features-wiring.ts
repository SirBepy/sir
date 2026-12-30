// What the merged Plan card asks of the chat window around it: opening a sub, bringing a question card
// back, sending a correction and the full history.

import type { ChatRenderer } from "../../../shared/chat/chat-renderer";
import { deriveFeatures, type DashboardInput } from "../../../shared/chat/dashboard/dashboard-model";
import type { FeatureChat } from "../../../shared/chat/dashboard/features-model";
import type { QuestionCardSlide } from "../../../shared/chat/dashboard/chat-questions-model";
import type { PreviewMeta } from "../../../types/ipc.generated";
import { showView } from "../../../shared/navigation";
import { state } from "../state";
import { openCorrectionCard } from "../question-correct";
import { reopenQuestionCard } from "../question-reopen";
import { openDoneHistoryModal } from "./done-history-modal";
import { mergedSubs, subReachable } from "./feed-reply";
import type { FeaturesDeps } from "./features-card";
import type { OpenSubAs } from "./chat-view-pref";

export interface FeaturesWindow {
  /** A function: a kept Jarvis dashboard moves to a new pane when the Sessions view is rebuilt. */
  pane(): HTMLElement;
  renderer: ChatRenderer;
  previews(): readonly PreviewMeta[];
  drawn(): void;
  /** The last derive's input: the history modal derives its lines from it with every day read. */
  input(): DashboardInput | null;
  /** How a Plan card line opens its sub (Settings > Chat defaults > Open a sub as). */
  openAs(): OpenSubAs;
  /** The dashboard's overlay a window opens in. */
  stage(): HTMLElement | null;
  /** A phone: a window is the one bottom sheet. */
  sheet(): boolean;
  /** Draws the preview frames inside `root`, which may be outside the dashboard (the sheet). */
  mount(root: HTMLElement): void;
  /** A queued sub's first message, as its brief composes it (see `ChatCardDeps.firstMessage`). */
  firstMessage(id: string): string | null | undefined;
}

export function featuresDeps(w: FeaturesWindow): FeaturesDeps {
  const cwd = (): string | null => w.renderer.paginator.cwdHint ?? null;
  const instance = (id: string) => state.sessions.find((x) => x.session_id === id);

  const openChat = async (chat: FeatureChat): Promise<void> => {
    if (instance(chat.id)) {
      const { subchatNavFor } = await import("../active-session");
      await subchatNavFor(w.pane()).open(chat.id);
      return;
    }
    // A chat that was closed since lives in History. Dynamic: history.ts reaches back into this view.
    const { queueHistorySelect } = await import("../../history/history");
    queueHistorySelect(chat.id);
    showView("history");
  };

  const correct = (chat: FeatureChat, slide: QuestionCardSlide): void => {
    const windowId = w.renderer.sessionId;
    if (!windowId) return;
    const reachable = chat.id === windowId || subReachable(instance(chat.id), windowId, mergedSubs(w.renderer.subCardPool).has(chat.id));
    void openCorrectionCard({ askerId: chat.id, askerName: chat.name, windowId, reachable, cwd: cwd() }, slide);
  };

  const openHistory = (): void => {
    const sessionId = w.renderer.sessionId;
    const input = w.input();
    if (!sessionId || !input) return;
    openDoneHistoryModal({
      sessionId,
      shown: deriveFeatures(input)?.done ?? [],
      rows: (doneHistory) => deriveFeatures({ ...input, doneHistory })?.done ?? [],
      openChat: (chat) => void openChat(chat),
      previews: () => w.previews(),
    });
  };

  return {
    cwd,
    instance,
    previews: () => w.previews(),
    drawn: () => w.drawn(),
    openChat: (chat) => void openChat(chat),
    answer: (chatId, cardId) => void reopenQuestionCard(chatId, cardId),
    correct,
    openHistory,
    openAs: w.openAs,
    stage: w.stage,
    sheet: w.sheet,
    mount: w.mount,
    firstMessage: w.firstMessage,
  };
}
