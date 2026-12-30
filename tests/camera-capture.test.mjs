// @vitest-environment jsdom

// The desktop "Take a photo" dialog (camera-capture.ts): a live preview, Take, Retake and Use photo,
// a quiet message when there is no camera or access is refused, and the camera light never left on:
// every way out stops every track, including a stream that arrives after the dialog closed.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { openCameraCapture: openReal, cameraErrorText, prefersNativeCamera } = await import("../src/shared/chat/camera-capture.ts");

// Every dialog a test opens is closed after it, or its document key listener would take the next
// test's Escape.
let opened = [];
const openCameraCapture = (cb) => {
  const handle = openReal(cb);
  opened.push(handle);
  return handle;
};

function fakeStream() {
  const listeners = {};
  const track = {
    stop: vi.fn(),
    addEventListener: (ev, fn) => { listeners[ev] = fn; },
    end: () => listeners.ended?.(),
  };
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } };
}

function useCamera(getUserMedia) {
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: getUserMedia ? { getUserMedia } : undefined });
}

const dialog = () => document.querySelector(".cam-capture");
const state = () => dialog()?.dataset.state;
const press = (cls) => dialog().querySelector(`.cam-capture__${cls}`).click();

beforeEach(() => {
  Object.defineProperty(HTMLMediaElement.prototype, "play", { configurable: true, value: async () => {} });
  Object.defineProperty(HTMLVideoElement.prototype, "videoWidth", { configurable: true, get: () => 640 });
  Object.defineProperty(HTMLVideoElement.prototype, "videoHeight", { configurable: true, get: () => 480 });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage() {} });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb, type) =>
    cb(new Blob([new Uint8Array([255, 216, 255])], { type })),
  );
  URL.createObjectURL = vi.fn(() => "blob:shot");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  opened.forEach((h) => h.close());
  opened = [];
  document.body.innerHTML = "";
  delete navigator.mediaDevices;
  delete HTMLMediaElement.prototype.play;
  delete HTMLVideoElement.prototype.videoWidth;
  delete HTMLVideoElement.prototype.videoHeight;
  vi.restoreAllMocks();
});

describe("which camera Take a photo uses", () => {
  const as = (ua, touch = 0) => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue(ua);
    // jsdom has no maxTouchPoints to spy on.
    Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, get: () => touch });
  };
  it("the device's own camera app on Android and iOS, the dialog on Windows and Mac", () => {
    as("Mozilla/5.0 (Linux; Android 14; Pixel 7) Mobile Safari/537.36");
    expect(prefersNativeCamera()).toBe(true);
    as("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148");
    expect(prefersNativeCamera()).toBe(true);
    as("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", 5);
    expect(prefersNativeCamera()).toBe(true);
    as("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605.1.15", 0);
    expect(prefersNativeCamera()).toBe(false);
    // A Windows tablet in tablet mode has touch but no camera app behind `capture`.
    as("Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Edg/131.0", 10);
    expect(prefersNativeCamera()).toBe(false);
  });
});

describe("the capture dialog", () => {
  it("shows a loading state while the camera starts, then the live preview", async () => {
    let resolve;
    const { stream } = fakeStream();
    useCamera(vi.fn(() => new Promise((r) => { resolve = r; })));
    openCameraCapture(() => {});
    expect(state()).toBe("starting");
    expect(dialog().querySelector(".cam-capture__loading").textContent).toContain("Starting camera");
    expect(dialog().querySelector(".cam-capture__take").disabled).toBe(true);
    resolve(stream);
    await vi.waitFor(() => expect(state()).toBe("live"));
    expect(dialog().querySelector(".cam-capture__take").disabled).toBe(false);
    expect(dialog().querySelector("video").srcObject).toBe(stream);
  });

  it("takes a shot, turns the camera off to review it, and hands back a JPEG on Use photo", async () => {
    const first = fakeStream();
    const second = fakeStream();
    const gum = vi.fn().mockResolvedValueOnce(first.stream).mockResolvedValueOnce(second.stream);
    useCamera(gum);
    const onPhoto = vi.fn();
    openCameraCapture(onPhoto);
    await vi.waitFor(() => expect(state()).toBe("live"));
    press("take");
    expect(state()).toBe("captured");
    expect(first.track.stop).toHaveBeenCalled();
    expect(dialog().querySelector(".cam-capture__shot").getAttribute("src")).toBe("blob:shot");

    press("retake");
    await vi.waitFor(() => expect(state()).toBe("live"));
    expect(gum).toHaveBeenCalledTimes(2);
    press("take");
    press("use");

    expect(onPhoto).toHaveBeenCalledTimes(1);
    const file = onPhoto.mock.calls[0][0];
    expect(file).toBeInstanceOf(File);
    expect(file.type).toBe("image/jpeg");
    expect(file.name).toMatch(/^photo-\d{8}-\d{6}\.jpg$/);
    expect(second.track.stop).toHaveBeenCalled();
    expect(dialog().classList.contains("is-closing")).toBe(true);
  });

  for (const [how, act] of [
    ["Escape", () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))],
    ["Cancel", () => press("cancel")],
    ["the close button", () => press("x")],
    ["a backdrop click", () => press("dim")],
  ]) {
    it(`stops the camera and sends nothing on ${how}`, async () => {
      const { track, stream } = fakeStream();
      useCamera(vi.fn(async () => stream));
      const onPhoto = vi.fn();
      openCameraCapture(onPhoto);
      await vi.waitFor(() => expect(state()).toBe("live"));
      act();
      expect(track.stop).toHaveBeenCalled();
      expect(onPhoto).not.toHaveBeenCalled();
      expect(dialog().classList.contains("is-closing")).toBe(true);
    });
  }

  it("stops a stream that arrives after the dialog closed", async () => {
    let resolve;
    const { track, stream } = fakeStream();
    useCamera(vi.fn(() => new Promise((r) => { resolve = r; })));
    const { close } = openCameraCapture(() => {});
    close();
    resolve(stream);
    await vi.waitFor(() => expect(track.stop).toHaveBeenCalled());
  });

  it("keeps the same Escape from reaching the card behind it", async () => {
    useCamera(vi.fn(async () => fakeStream().stream));
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    openCameraCapture(() => {});
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(behind).not.toHaveBeenCalled();
    document.removeEventListener("keydown", behind);
  });

  it("says access is blocked when permission is denied, and Try again asks again", async () => {
    const { stream } = fakeStream();
    const gum = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("denied"), { name: "NotAllowedError" }))
      .mockResolvedValueOnce(stream);
    useCamera(gum);
    openCameraCapture(() => {});
    await vi.waitFor(() => expect(state()).toBe("error"));
    expect(dialog().querySelector(".cam-capture__error-text").textContent).toContain("Camera access is blocked");
    press("retry");
    await vi.waitFor(() => expect(state()).toBe("live"));
  });

  it("says there is no camera when none is found", async () => {
    useCamera(vi.fn(async () => { throw Object.assign(new Error("none"), { name: "NotFoundError" }); }));
    openCameraCapture(() => {});
    await vi.waitFor(() => expect(state()).toBe("error"));
    expect(dialog().querySelector(".cam-capture__error-text").textContent).toBe("No camera found. Plug one in, then try again.");
  });

  it("says the window cannot reach a camera when there is no media API", async () => {
    useCamera(null);
    openCameraCapture(() => {});
    await vi.waitFor(() => expect(state()).toBe("error"));
    expect(dialog().querySelector(".cam-capture__error-text").textContent).toBe(cameraErrorText({ name: "Unsupported" }));
  });

  it("keeps Tab inside the dialog: past the last button it wraps to the first, and back", async () => {
    useCamera(vi.fn(async () => fakeStream().stream));
    openCameraCapture(() => {});
    await vi.waitFor(() => expect(state()).toBe("live"));
    const tab = (shiftKey = false) => {
      const ev = new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true });
      document.activeElement.dispatchEvent(ev);
      return ev;
    };
    const buttons = [...dialog().querySelectorAll(".cam-capture__card button")].filter((b) => !b.disabled);
    const first = buttons[0];
    const last = buttons[buttons.length - 1];
    last.focus();
    expect(tab().defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);
    expect(tab(true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it("keeps focus in the dialog while the camera restarts after Retake", async () => {
    let resolveSecond;
    useCamera(vi.fn()
      .mockResolvedValueOnce(fakeStream().stream)
      .mockReturnValueOnce(new Promise((r) => { resolveSecond = r; })));
    openCameraCapture(() => {});
    await vi.waitFor(() => expect(state()).toBe("live"));
    press("take");
    press("retake");
    expect(state()).toBe("starting");
    expect(document.activeElement).toBe(dialog().querySelector(".cam-capture__card"));
    resolveSecond(fakeStream().stream);
    await vi.waitFor(() => expect(state()).toBe("live"));
    expect(document.activeElement).toBe(dialog().querySelector(".cam-capture__take"));
  });

  it("makes one photo from a double press on Take", async () => {
    let pending = [];
    HTMLCanvasElement.prototype.toBlob.mockImplementation((cb, type) => { pending.push(() => cb(new Blob([1], { type }))); });
    useCamera(vi.fn(async () => fakeStream().stream));
    openCameraCapture(() => {});
    await vi.waitFor(() => expect(state()).toBe("live"));
    press("take");
    press("take");
    expect(pending).toHaveLength(1);
    pending[0]();
    expect(state()).toBe("captured");
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("keeps the no-camera message when the shot lands after the camera failed mid-encode", async () => {
    let pending = [];
    HTMLCanvasElement.prototype.toBlob.mockImplementation((cb, type) => { pending.push(() => cb(new Blob([1], { type }))); });
    const { track, stream } = fakeStream();
    useCamera(vi.fn(async () => stream));
    openCameraCapture(() => {});
    await vi.waitFor(() => expect(state()).toBe("live"));
    press("take");
    track.end();
    expect(state()).toBe("error");
    pending[0]();
    expect(state()).toBe("error");
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("gives focus back to what opened it once it closes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    const opener = document.createElement("textarea");
    document.body.appendChild(opener);
    opener.focus();
    useCamera(vi.fn(async () => fakeStream().stream));
    const { close } = openCameraCapture(() => {});
    expect(document.activeElement).not.toBe(opener);
    close();
    vi.advanceTimersByTime(500);
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(opener);
    vi.useRealTimers();
  });

  it("shows the no-camera message when the camera is unplugged mid-preview", async () => {
    const { track, stream } = fakeStream();
    useCamera(vi.fn(async () => stream));
    openCameraCapture(() => {});
    await vi.waitFor(() => expect(state()).toBe("live"));
    track.end();
    expect(state()).toBe("error");
    expect(track.stop).toHaveBeenCalled();
  });
});
