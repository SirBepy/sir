// Which screen of the daemon-served app the shell opens, and the URL it leaves for.
// The shell's bottom bar (voice.js) shows tabs while the PC is reachable; a tap on one
// must land on that tab in the app, not on its default screen. The app's router reads
// its first screen from `location.hash` (src/router.ts mountRouter), so the tab travels
// as `#<view>`. Pure and DOM-free so tests/android-shell-handoff.test.mjs can run it.
(() => {
  // Shell bar key -> router view name. Jarvis has no screen of its own (the app opens a
  // chat for it), so it is left out and lands on the default screen like an untapped handoff.
  const TAB_VIEWS = { chats: "sessions", dash: "dashboard", settings: "settings" };

  function viewForTab(key) {
    return Object.prototype.hasOwnProperty.call(TAB_VIEWS, key) ? TAB_VIEWS[key] : null;
  }

  // `version` is the APK's own version (carried as `shellv`), `view` an optional router view.
  function handoffUrl(url, version, view) {
    const target = new URL(url);
    if (version) target.searchParams.set("shellv", version);
    if (view) target.hash = view;
    return target.toString();
  }

  globalThis.HandoffView = { viewForTab, handoffUrl };
})();
