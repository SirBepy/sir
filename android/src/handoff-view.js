// The URL the shell leaves for, once the daemon-served app is reachable. The shell has no bottom
// bar any more, so every handoff lands on the app's default screen. Pure and DOM-free so
// tests/android-shell-handoff.test.mjs can run it.
(() => {
  // `version` is the APK's own version, carried as `shellv` so the app's Settings can show it.
  function handoffUrl(url, version) {
    const target = new URL(url);
    if (version) target.searchParams.set("shellv", version);
    return target.toString();
  }

  globalThis.HandoffView = { handoffUrl };
})();
