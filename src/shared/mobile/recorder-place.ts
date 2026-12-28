// Whether the phone offers its in-app voice recorder as a place of its own: a button in the
// bottom bar (phone-nav.ts) and Jarvis's swipe neighbour (phone-swipe.ts). Off while Joe picks
// where the microphone goes next (Joe 2026-12-28: "for now just remove it"). The recorder
// screen, its bridge and the Android app's own ways in (the Quick Settings tile, the
// notification) are untouched; turning this back on re-mounts the place, and with it the bar.
//
// A module of its own with no imports, so a Playwright spec can read it and skip what it asserts
// about the place while the place is off.
export const RECORDER_PLACE = false;
