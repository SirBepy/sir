/** The repo a chat's folder belongs to: a writing sub runs in its own worktree, `<repo>/.claude/worktrees/<name>/tree`,
 *  and every list that groups chats by project maps that folder back to `<repo>`. Case-insensitive because Windows
 *  paths come back from the OS in whatever case the folder was created with. */
export function repoOfFolder(folder: string): string {
  return folder.replace(/[\\/]\.claude[\\/]worktrees[\\/].*$/i, "");
}
