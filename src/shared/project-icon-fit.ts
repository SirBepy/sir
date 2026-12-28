// Makes every project icon read as one size inside a face tile. Icon files differ: some are a full-bleed square, some
// a squircle with transparent margins, some a sparse mark on nothing (Sir's own). Drawn as they are, each looks a
// different size. A face that opts in (`data-proj-fit`) gets its icon trimmed to the painted pixels, and then either
// fills the tile (a mostly painted picture) or sits inset on it (a sparse mark), which the face's CSS draws through
// `.is-mark`.

/** Painted pixels per pixel of the trimmed box below which an icon is a mark, not a picture. A full circle is 0.79. */
export const MARK_RATIO = 0.6;
/** An alpha at or under this is a transparent margin (antialiased edges stay part of the art). */
const ALPHA_FLOOR = 24;
/** The side the icon is sampled at: enough to find its box, cheap to scan. */
const SAMPLE = 64;

export interface IconBox { left: number; top: number; width: number; height: number; ratio: number }

/** The box of painted pixels in an RGBA buffer of `n` x `n`, and how much of that box is painted. Null when nothing is. */
export function paintedBox(rgba: ArrayLike<number>, n: number): IconBox | null {
  let left = n, top = n, right = -1, bottom = -1, painted = 0;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      if ((rgba[(y * n + x) * 4 + 3] ?? 0) <= ALPHA_FLOOR) continue;
      painted++;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < 0) return null;
  const width = right - left + 1, height = bottom - top + 1;
  return { left, top, width, height, ratio: painted / (width * height) };
}

interface Fit { url: string; mark: boolean }
const fits = new Map<string, Promise<Fit | null>>();
/** Fits already worked out, so a redraw of the card paints the fitted icon at once instead of flashing the raw one. */
const settled = new Map<string, Fit | null>();

/** The icon trimmed to its painted box (centred on a square) and whether it is a mark; null where no canvas exists. */
function measure(url: string): Promise<Fit | null> {
  let p = fits.get(url);
  if (!p) {
    p = (async () => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const probe = document.createElement("canvas");
      probe.width = probe.height = SAMPLE;
      const ctx = probe.getContext("2d", { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE);
      const box = paintedBox(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data, SAMPLE);
      if (!box) return null;
      const sx = (img.naturalWidth || SAMPLE) / SAMPLE, sy = (img.naturalHeight || SAMPLE) / SAMPLE;
      const w = box.width * sx, h = box.height * sy, side = Math.round(Math.max(w, h));
      const out = document.createElement("canvas");
      out.width = out.height = side;
      const octx = out.getContext("2d");
      if (!octx) return null;
      octx.drawImage(img, box.left * sx, box.top * sy, w, h, (side - w) / 2, (side - h) / 2, w, h);
      return { url: out.toDataURL("image/png"), mark: box.ratio < MARK_RATIO };
    })().catch(() => null).then((fit) => { settled.set(url, fit); return fit; });
    fits.set(url, p);
  }
  return p;
}

/** Fits the icon just painted into `el` (a `.proj-face[data-proj-fit]`); a face repainted meanwhile is left alone. */
export async function fitProjectFace(el: HTMLElement, url: string): Promise<void> {
  const fit = settled.has(url) ? settled.get(url) : await measure(url);
  const img = el.querySelector("img");
  if (!fit || !img || img.getAttribute("src") !== url) return;
  img.setAttribute("src", fit.url);
  // The tile clips the corners; a mark keeps its whole shape inside the tile's inset.
  img.style.borderRadius = "0";
  img.style.objectFit = fit.mark ? "contain" : "cover";
  el.classList.toggle("is-mark", fit.mark);
}
