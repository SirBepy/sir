// "Take a photo" from a message box's "+" menu. A phone or tablet opens its own camera app through
// the box's file input with `capture` set (composer-field.ts). A desktop has no such camera app, so
// this small dialog shows a live webcam preview and hands the shot back as an ordinary image File,
// which the box attaches exactly like a picked image.
//
// The camera light must never stay on: every way out (Use photo, Cancel, Escape, a backdrop click,
// a camera unplugged mid-preview) stops every track, a stream that arrives after the dialog closed
// is stopped on arrival, and a shot stops the stream while it is reviewed (Retake starts it again).

import "./camera-capture.css";

type State = "starting" | "live" | "captured" | "error";

/** True where "Take a photo" should open the device's own camera app instead of this dialog: an
 *  Android or iOS phone or tablet (the Android shell's WebView included). Read from the platform,
 *  not from touch: a Windows tablet in tablet mode reports a coarse pointer, but its WebView ignores
 *  `capture` and would open a plain image picker with no camera. iPadOS reports itself as a Mac
 *  with touch points. */
export function prefersNativeCamera(): boolean {
  const ua = navigator.userAgent;
  return /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
}

/** What a refused or failed camera start means to the person, by the DOMException's name. */
export function cameraErrorText(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? "";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") {
    return "No camera found. Plug one in, then try again.";
  }
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") {
    return "Camera access is blocked. Allow Sir to use the camera in your system settings, then try again.";
  }
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") {
    return "The camera is busy in another app. Close it there, then try again.";
  }
  if (name === "Unsupported") return "This window cannot reach a camera.";
  return "The camera did not start. Try again.";
}

function photoName(at = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, "0");
  return `photo-${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}.jpg`;
}

const EXIT_FALLBACK_MS = 400;

/** Opens the capture dialog. `onPhoto` gets the shot once Use photo is pressed; closing any other
 *  way sends nothing. Returns a close function (which also stops the camera). */
export function openCameraCapture(onPhoto: (file: File) => void): { close(): void } {
  const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  const root = document.createElement("div");
  root.className = "cam-capture";
  root.dataset.state = "starting";
  root.innerHTML =
    `<div class="cam-capture__dim"></div>` +
    `<div class="cam-capture__card" role="dialog" aria-modal="true" aria-label="Take a photo" tabindex="-1">` +
      `<div class="cam-capture__head"><i class="ph ph-camera"></i><h3>Take a photo</h3>` +
        `<button type="button" class="icon-btn cam-capture__x" title="Close" aria-label="Close"><i class="ph ph-x"></i></button></div>` +
      `<div class="cam-capture__frame">` +
        `<video class="cam-capture__video" autoplay playsinline muted></video>` +
        `<img class="cam-capture__shot" alt="The photo just taken">` +
        `<div class="cam-capture__note cam-capture__loading" aria-live="polite"><i class="ph ph-circle-notch cam-capture__spin"></i><span>Starting camera&hellip;</span></div>` +
        `<div class="cam-capture__note cam-capture__error" role="alert"><i class="ph ph-camera-slash"></i><span class="cam-capture__error-text"></span></div>` +
      `</div>` +
      `<div class="cam-capture__actions">` +
        `<button type="button" class="btn-secondary cam-capture__cancel">Cancel</button>` +
        `<span class="cam-capture__gap"></span>` +
        `<button type="button" class="btn-secondary cam-capture__retake">Retake</button>` +
        `<button type="button" class="btn-secondary cam-capture__retry">Try again</button>` +
        `<button type="button" class="btn-primary cam-capture__take" disabled><i class="ph ph-camera"></i> Take photo</button>` +
        `<button type="button" class="btn-primary cam-capture__use"><i class="ph ph-check"></i> Use photo</button>` +
      `</div>` +
    `</div>`;

  const $ = <T extends HTMLElement>(sel: string): T => root.querySelector<T>(sel)!;
  const card = $<HTMLElement>(".cam-capture__card");
  const video = $<HTMLVideoElement>(".cam-capture__video");
  const shot = $<HTMLImageElement>(".cam-capture__shot");
  const errorText = $<HTMLElement>(".cam-capture__error-text");
  const takeBtn = $<HTMLButtonElement>(".cam-capture__take");

  let stream: MediaStream | null = null;
  let photo: Blob | null = null;
  let shotUrl: string | null = null;
  let closed = false;
  // One number per start: a slow start that a Retry or a close overtook sees a newer number and
  // stops what it opened.
  let startGen = 0;

  const setState = (s: State): void => {
    root.dataset.state = s;
    takeBtn.disabled = s !== "live";
    // Starting hides the button just pressed (Retake, Try again), so focus waits on the card. The
    // camera coming up moves focus to Take only from the card, never off a button tabbed to meanwhile.
    if (s === "live" && document.activeElement !== card) return;
    const focus = s === "live" ? takeBtn : s === "captured" ? $(".cam-capture__use") : s === "error" ? $(".cam-capture__retry") : card;
    focus.focus({ preventScroll: true });
  };

  /** The buttons the current state shows, in tab order, for the focus trap. */
  const tabbable = (): HTMLElement[] =>
    Array.from(card.querySelectorAll<HTMLButtonElement>("button")).filter(
      (b) => !b.disabled && getComputedStyle(b).visibility !== "hidden",
    );

  function stopStream(): void {
    stream?.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }

  function dropShot(): void {
    if (shotUrl) URL.revokeObjectURL(shotUrl);
    shotUrl = null;
    photo = null;
    shot.removeAttribute("src");
  }

  function fail(err: unknown): void {
    stopStream();
    errorText.textContent = cameraErrorText(err);
    setState("error");
  }

  async function start(): Promise<void> {
    const gen = ++startGen;
    dropShot();
    setState("starting");
    const media = navigator.mediaDevices;
    if (!media?.getUserMedia) {
      fail({ name: "Unsupported" });
      return;
    }
    let got: MediaStream;
    try {
      got = await media.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
    } catch (err) {
      if (gen === startGen && !closed) fail(err);
      return;
    }
    if (gen !== startGen || closed) {
      got.getTracks().forEach((t) => t.stop());
      return;
    }
    stream = got;
    // An unplugged camera ends its track: say so rather than freeze on the last frame.
    got.getVideoTracks().forEach((t) => t.addEventListener("ended", () => { if (stream === got) fail({ name: "NotFoundError" }); }));
    video.srcObject = got;
    try {
      await video.play();
    } catch {
      // autoplay + muted plays on its own; a refused play() still shows frames once they arrive.
    }
    // Take stays off until a first frame has a size, or it would be pressable and do nothing.
    if (!video.videoWidth) await new Promise((r) => video.addEventListener("loadedmetadata", r, { once: true }));
    if (gen !== startGen || closed) return;
    setState("live");
  }

  function take(): void {
    if (root.dataset.state !== "live" || takeBtn.disabled || !video.videoWidth) return;
    // Off until the shot lands, so a double press makes one photo, not two.
    takeBtn.disabled = true;
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      fail(null);
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      // The dialog closed, or the camera failed (an unplugged track ends the stream) while the
      // encode ran: a shot that lands now must not overwrite that outcome.
      if (closed || root.dataset.state !== "live") return;
      if (!blob) {
        fail(null);
        return;
      }
      photo = blob;
      shotUrl = URL.createObjectURL(blob);
      shot.src = shotUrl;
      // Reviewing a still needs no camera, so the light goes off until Retake.
      startGen++;
      stopStream();
      setState("captured");
    }, "image/jpeg", 0.92);
  }

  function use(): void {
    if (!photo) return;
    const file = new File([photo], photoName(), { type: "image/jpeg" });
    close();
    onPhoto(file);
  }

  function close(): void {
    if (closed) return;
    closed = true;
    startGen++;
    stopStream();
    document.removeEventListener("keydown", onKey, true);
    root.classList.remove("is-open");
    root.classList.add("is-closing");
    let gone = false;
    const remove = (): void => {
      if (gone) return;
      gone = true;
      dropShot();
      root.remove();
      // Back where the person was (the box), not on the page body.
      if (opener?.isConnected && document.activeElement === document.body) opener.focus({ preventScroll: true });
    };
    card.addEventListener("transitionend", (e) => { if (e.target === card) remove(); });
    setTimeout(remove, EXIT_FALLBACK_MS);
  }

  // Capture phase, stopped there: the same Escape must not also close the card the box sits in.
  // Tab cycles inside the card: it is modal, so focus must not reach the page behind the dim.
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Tab") {
      const list = tabbable();
      if (!list.length) return;
      const at = list.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (at <= 0 ? list.length - 1 : at - 1) : (at === -1 || at === list.length - 1 ? 0 : at + 1);
      e.preventDefault();
      list[next]?.focus();
      return;
    }
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopImmediatePropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);

  $(".cam-capture__dim").addEventListener("click", close);
  $(".cam-capture__x").addEventListener("click", close);
  $(".cam-capture__cancel").addEventListener("click", close);
  $(".cam-capture__retake").addEventListener("click", () => void start());
  $(".cam-capture__retry").addEventListener("click", () => void start());
  takeBtn.addEventListener("click", take);
  $(".cam-capture__use").addEventListener("click", use);

  document.body.appendChild(root);
  card.focus({ preventScroll: true });
  // One frame in the closed pose first, so the card grows in instead of appearing.
  requestAnimationFrame(() => { if (!closed) root.classList.add("is-open"); });
  void start();
  return { close };
}
