// Jarvis entry points (the sidemenu item, the Chats rail icon, the phone bar, boot)
// share these. The open-jarvis import stays dynamic so no caller pulls the sessions
// view in statically. A failed open is logged, never thrown: the callers have
// nowhere to surface it (open-jarvis itself toasts the failure).

export function openJarvisSafely(): Promise<void> {
  return import("../views/sessions/open-jarvis")
    .then((m) => m.openJarvis())
    .catch((err) => console.error("[jarvis] open failed", err));
}

/** Boot's landing on Jarvis; `drains` resolve true when they opened something queued instead. */
export function bootOntoJarvisSafely(drains: Promise<boolean>[]): Promise<void> {
  return import("../views/sessions/open-jarvis")
    .then((m) => m.bootOntoJarvis(drains))
    .catch((err) => console.error("[jarvis] boot landing failed", err));
}
