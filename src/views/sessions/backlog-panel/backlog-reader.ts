// The Backlog panel's reader column: which document it shows and how it is painted.

import { renderMarkdown } from "../../../shared/chat/chat-transforms";
import { markdownForDisplay } from "../../../shared/chat/file-surface";
import type { AiBacklog, AiTodoDoc } from "../../../types/ipc.generated";
import { repoOfTodo, todoKey, type GroupScope, type RepoTodo } from "./backlog-group";
import { readerHtml } from "./backlog-render";

const renderMd = (md: string): string => renderMarkdown(markdownForDisplay(md));

/** `read_ai_todo` answers with a plain entry; a group's reader needs the repo on it. */
export function docWithRepo(scope: GroupScope | null, backlog: AiBacklog | null, key: string, doc: AiTodoDoc): AiTodoDoc {
  const repo = scope ? backlog?.todos.find((t) => todoKey(t) === key) : undefined;
  const r = repo && repoOfTodo(repo);
  return r ? { ...doc, entry: { ...doc.entry, repoId: r.id, repoName: r.name, repoCwd: r.cwd } as RepoTodo } : doc;
}

/** Paints `doc` into the reader (empties it for none). The note's draft is
 *  carried across the repaint while the Archive form is open. */
export function paintReader(el: HTMLElement, doc: AiTodoDoc | undefined, opts: { actions: boolean; archived: boolean; archiveOpen: boolean }): void {
  if (!doc) {
    el.innerHTML = "";
    return;
  }
  const keep = opts.archiveOpen ? (el.querySelector<HTMLTextAreaElement>(".bl-note")?.value ?? "") : "";
  el.innerHTML = readerHtml(doc, { md: renderMd, actions: opts.actions, archived: opts.archived });
  if (!opts.archiveOpen) return;
  const box = el.querySelector<HTMLElement>("[data-bl-archive]");
  const ta = box?.querySelector<HTMLTextAreaElement>(".bl-note");
  if (box && ta) {
    box.hidden = false;
    ta.value = keep;
  }
}
