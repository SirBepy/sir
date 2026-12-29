import { insertAtCaret } from "../insert-at-caret";
import type { SuggestProvider } from "../types";
import { matchProjects, mentionText, type ProjectChoice } from "../../project-mentions";
import { hydrateProjectTechIcons, renderAvatar } from "../../../projects";

/** "@" in Jarvis's box lists projects, not files: Jarvis's own folder has nothing worth pointing at,
 *  and the message is about a project. The send path turns each picked name into the project tag. */
export class ProjectProvider implements SuggestProvider<ProjectChoice> {
  triggerChar = "@";

  /** `getProjects` is read at each keystroke, so a project added later shows without a remount. */
  constructor(private getProjects: () => readonly ProjectChoice[]) {}

  shouldTrigger({ textBefore }: { textBefore: string; caretPos: number }): boolean {
    return this.getProjects().length > 0 && /(^|\s)@[^\s]*$/.test(textBefore);
  }

  query(token: string): ProjectChoice[] {
    return matchProjects(this.getProjects(), token.slice(1));
  }

  renderRow(p: ProjectChoice, selected: boolean): HTMLElement {
    const row = document.createElement("div");
    row.className = selected ? "row row--project selected" : "row row--project";
    const face = document.createElement("span");
    face.className = "row-face";
    // The project's own icon, the same face every other project mark wears.
    face.innerHTML = renderAvatar(null, p.path);
    const text = document.createElement("div");
    text.className = "row-text";
    const head = document.createElement("div");
    head.className = "head";
    head.textContent = mentionText(p);
    const meta = document.createElement("div");
    meta.className = "meta";
    meta.textContent = p.path;
    text.append(head, meta);
    row.append(face, text);
    void hydrateProjectTechIcons(row);
    return row;
  }

  onPick(p: ProjectChoice, ta: HTMLTextAreaElement, [start, end]: [number, number]): void {
    insertAtCaret(ta, `${mentionText(p)} `, start, end);
    ta.focus();
  }
}
