/** Fired on `window` when the scoped project changes, so the open Jarvis dashboard redraws and the question gate re-narrows.
 *  Apart from project-page.ts so the permission modal can listen without pulling the page's session code into its imports. */
export const PROJECT_PAGE_EVENT = "cc-project-page";
