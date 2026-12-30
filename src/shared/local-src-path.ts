// The filesystem path an `src` attribute points at, or null when it names no local file: a
// `file://` URL (percent-decoded, a leading drive letter kept) or a bare Windows path. One reading
// for pictures and videos, so a card draws the same set of files the daemon's `named.rs` lets a
// paired machine read.

const WIN_PATH = /^[A-Za-z]:[\\/]/;

/** The `file://` URL that `localPathOfSrc` reads back as `path`: segments percent-encoded, a drive
 *  letter kept as is. */
export function fileUrlOf(path: string): string {
  const parts = path.replace(/\\/g, "/").replace(/^\/+/, "").split("/");
  return `file:///${parts.map((s, i) => (i === 0 && /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s))).join("/")}`;
}

export function localPathOfSrc(src: string): string | null {
  let path: string;
  if (/^file:\/\//i.test(src)) {
    const rest = src.replace(/^file:\/\/\/?/i, "").replace(/[?#].*$/, "");
    try { path = decodeURIComponent(rest); } catch { return null; }
    if (!WIN_PATH.test(path)) path = `/${path}`;
  } else if (WIN_PATH.test(src)) {
    path = src;
  } else {
    return null;
  }
  return path;
}
