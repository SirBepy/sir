/**
 * "No project" chats: a chat that should feel like it was started nowhere
 * still needs a real cwd, so it runs in one designated folder and every
 * surface that would name that folder shows NO_PROJECT_LABEL instead.
 */

export const NO_PROJECT_LABEL = "No project";

export const NO_PROJECT_ICON_HTML = `<i class="ph ph-circle-dashed"></i>`;

// Two folders are "No project": the built-in scratch folder every install gets
// (`conductor-no-project` in the app data dir, whatever the OS: the front end
// matches the name alone because a peer machine's data dir is not known here;
// settings/no_project.rs makes it), and the Obsidian vault an older install
// registered by hand. Keep in step with `is_no_project_dir` in no_project.rs.
const NO_PROJECT_DIR_SUFFIX = /[\\/](documents[\\/]obsidianvault|conductor-no-project)$/i;

export function isNoProjectPath(path: string | null | undefined): boolean {
  if (!path) return false;
  return NO_PROJECT_DIR_SUFFIX.test(path.replace(/[\\/]+$/, ""));
}
