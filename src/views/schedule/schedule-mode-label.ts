// A scheduled mode's row title ("Mode: Sleep"). Its own file so the Home widget's pure row logic can use
// it without importing the schedule view's DOM-bound state.

export function modeLabel(mode: string): string {
  return `Mode: ${mode ? mode[0]!.toUpperCase() + mode.slice(1) : "?"}`;
}
