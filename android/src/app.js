(() => {
  const STORAGE_KEY = "conductor_server_url";
  const IROH_STORAGE_KEY = "conductor_iroh_id";
  const LEGACY_IROH_KEY = "conductor_iroh_legacy_id";
  const PORT_SCHEME_KEY = "conductor_iroh_port_scheme";
  const HEALTH_TIMEOUT_MS = 5000;
  const UNREACHABLE_MESSAGE =
    "Can’t reach your PC. Make sure Sir is running there and the tunnel is up.";
  const RETRY_BASE_MS = 2000;
  const RETRY_MAX_MS = 30000;
  // The waits (loop start to the PC answering) of the last starts, behind the loading screen's estimate.
  const CONNECT_MS_KEY = "cc_connect_ms_v1";
  const ETA_TICK_MS = 1000;

  const setupForm = document.getElementById("setup-form");
  const scanQrBtn = document.getElementById("scan-qr-btn");
  const scanQrSpinner = document.getElementById("scan-qr-spinner");
  const scanQrLabel = document.getElementById("scan-qr-label");
  const serverUrlInput = document.getElementById("server-url");
  const urlSubmitBtn = document.getElementById("url-submit-btn");
  const urlSubmitCheck = document.getElementById("url-submit-check");
  const urlSubmitSpinner = document.getElementById("url-submit-spinner");
  const idleError = document.getElementById("idle-error");
  const scanCancelBtn = document.getElementById("scan-cancel-btn");
  const connectingScreen = document.getElementById("connecting-screen");
  const connectingStatus = document.getElementById("connecting-status");
  const connectingRetry = document.getElementById("connecting-retry");
  const connectingCancelBtn = document.getElementById("connecting-cancel-btn");
  const connectingVoiceBtn = document.getElementById("connecting-voice-btn");
  const connectingOpenBtn = document.getElementById("connecting-open-btn");
  const connectingEta = document.getElementById("connecting-eta");
  const connectingBar = document.getElementById("connecting-bar");
  const connectingSpinner = document.getElementById("connecting-spinner");

  // Which control most recently kicked off connect(): "manual" (form submit)
  // or "scan" (QR), driving which slot (primary button vs inline checkmark)
  // shows the connecting spinner. Boot's auto-reconnect uses its own
  // full-screen state below, not this button-level one.
  let activeSource = null;
  let scanBtnLabel = "Scan QR code";
  // Defense in depth: even with the scan button disabled for the whole
  // connectViaIroh await, guard the one-time pairing code against any other
  // caller (manual submit, init()'s auto-reconnect) racing a second attempt.
  let irohConnectInFlight = false;

  // Boot-time auto-reconnect state only (stored URL/iroh id). Manual submit
  // and QR scan stay single-shot with immediate feedback - the user just
  // acted, so silently retrying for 30s instead of showing the error would
  // be worse UX, not better.
  let retryToken = null; // { cancelled } for the in-flight auto-retry loop
  let navigating = false; // set when handoff() starts leaving for the SPA, before the
  // href is assigned; every loop checks it before proceeding, so nothing fires after nav starts
  let activeAbortController = null; // lets Cancel abort a health check in flight
  let countdownTimerId = null;
  let countdownResolve = null; // lets Cancel resolve the backoff wait instantly
  // When the boot loop began waiting for the PC, and the ticker that repaints the estimate while it does.
  // Only the boot loop times itself: a manual connect or a scan is a tap, not a wait for the PC to wake.
  let waitStartedAt = 0;
  let etaTimerId = null;

  function readConnectHistory() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CONNECT_MS_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function recordConnectWait() {
    if (!waitStartedAt) return;
    const ms = Date.now() - waitStartedAt;
    waitStartedAt = 0;
    try {
      localStorage.setItem(CONNECT_MS_KEY, JSON.stringify(ConnectEta.record(readConnectHistory(), ms)));
    } catch {
      // Ignore: the next start just has one fewer timed wait to learn from.
    }
  }

  // The estimate line and bar under "Reaching your PC", repainted once a second while the loop waits.
  // It runs through the backoff pauses too: the wait for the PC is still the wait.
  function paintEta() {
    const { text, fraction } = ConnectEta.describe(readConnectHistory(), Date.now() - waitStartedAt);
    connectingEta.textContent = text;
    connectingEta.hidden = false;
    connectingBar.hidden = fraction === null;
    if (fraction !== null) connectingBar.style.setProperty("--eta-fraction", String(fraction));
    // A recording that runs behind this screen shows on the mic button, the way it did on the old bar.
    connectingVoiceBtn.classList.toggle("is-recording", VoiceUi.isRecording());
    VoiceUi.setPc({ eta: text });
  }

  function startEta() {
    stopEta();
    paintEta();
    etaTimerId = setInterval(paintEta, ETA_TICK_MS);
  }

  function stopEta() {
    clearInterval(etaTimerId);
    etaTimerId = null;
  }

  function showIdleError(message) {
    idleError.textContent = message;
    idleError.hidden = false;
  }

  function clearIdleError() {
    idleError.hidden = true;
  }

  function setConnecting(active) {
    scanQrBtn.disabled = active;
    urlSubmitBtn.disabled = active;
    serverUrlInput.disabled = active;
    if (activeSource === "manual") {
      urlSubmitCheck.hidden = active;
      urlSubmitSpinner.hidden = !active;
    } else {
      scanQrSpinner.hidden = !active;
      scanQrLabel.textContent = active ? "Connecting…" : scanBtnLabel;
    }
  }

  // The field always shows whatever was last attempted (typed or scanned),
  // so a failure just needs the message - select the value for retry.
  function enterFailedState(message) {
    scanBtnLabel = "Scan again";
    scanQrLabel.textContent = scanBtnLabel;
    showIdleError(message);
    void hidePairingLoading();
    // A scan leaves the field empty (nothing to select); a typed attempt stays.
    if (serverUrlInput.value) {
      serverUrlInput.focus();
      serverUrlInput.select();
    }
  }

  // https-only: the native shell's navigation guard (src-tauri/src/lib.rs)
  // only permits https:// navigation, so accepting http here would silently
  // strand the user after a successful health check.
  function normalizeUrl(raw) {
    const trimmed = raw.trim().replace(/\/+$/, "");
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:") return null;
      return parsed.origin;
    } catch {
      return null;
    }
  }

  function getStoredUrl() {
    try {
      return localStorage.getItem(STORAGE_KEY);
    } catch {
      return null;
    }
  }

  function storeUrl(url) {
    try {
      localStorage.setItem(STORAGE_KEY, url);
    } catch {
      // Ignore: worst case the user re-enters it next launch.
    }
  }

  // Every pairing QR carries `iroh=<endpoint-id>`: today's
  // `conductor://pair?iroh=...` and the https form older desktops minted.
  // A plain URL parse reads searchParams from either scheme the same way.
  function extractIrohParams(raw) {
    try {
      const url = new URL(raw.trim());
      const iroh = url.searchParams.get("iroh");
      if (!iroh) return null;
      return { iroh, pair: url.searchParams.get("pair") };
    } catch {
      return null;
    }
  }

  // Plain app command, not a plugin - no "plugin:name|" prefix needed.
  function tunnelInvoke(cmd, args) {
    return window.__TAURI_INTERNALS__.invoke(cmd, args);
  }

  // This APK's own version. The daemon-served SPA cannot reach it (no Tauri
  // global once we navigate away), so every handoff URL carries it as `shellv`
  // and the SPA keeps it for Settings > About. Null when the bridge is absent
  // or the call fails: the SPA then shows the phone version as unknown.
  const shellVersionPromise = (async () => {
    try {
      const v = await window.__TAURI_INTERNALS__.invoke("plugin:app|version");
      return typeof v === "string" && v ? v : null;
    } catch {
      return null;
    }
  })();

  // The one place the shell leaves for the daemon-served SPA. `navigating` is
  // set before the version lookup so no retry loop fires while it resolves.
  async function handoff(url) {
    navigating = true;
    recordConnectWait();
    stopEta();
    const version = await shellVersionPromise;
    const go = () => {
      window.location.href = HandoffView.handoffUrl(url, version);
    };
    // Never yank Joe off a voice screen he is using (or a running recording):
    // the PC is reachable, so the recorder's strip and the loading screen offer "Open Sir" and wait for the tap.
    if (window.VoiceUi && window.VoiceUi.holdsHandoff()) {
      window.VoiceUi.offerHandoff(go);
      showReadyToOpen(go);
      return;
    }
    showLoadingApp();
    go();
  }

  // Connected: what is left is the PC's own app loading in this window, a different wait from the one timed above,
  // so the screen says that instead of keeping a finished estimate on show.
  function showLoadingApp() {
    setConnectingStatus("Connected. Loading the app from your PC…");
    connectingEta.hidden = true;
    connectingBar.hidden = true;
    connectingRetry.hidden = true;
    connectingCancelBtn.hidden = true;
    connectingSpinner.hidden = false;
  }

  // The PC answered while a recording or the recorder holds the screen: the loading screen stops
  // waiting and offers the way on, so backing out of the recorder never strands Joe on a spinner.
  function showReadyToOpen(go) {
    connectingScreen.classList.remove("is-pairing", "is-faded-out");
    connectingScreen.hidden = false;
    setConnectingStatus("Your PC is ready.");
    connectingEta.hidden = true;
    connectingBar.hidden = true;
    connectingRetry.hidden = true;
    connectingSpinner.hidden = true;
    connectingCancelBtn.hidden = true;
    connectingOpenBtn.hidden = false;
    connectingOpenBtn.onclick = () => {
      VoiceUi.clearHandoff();
      go();
    };
  }

  // Before per-endpoint ports every PC shared 127.0.0.1:27184. The PC paired
  // then keeps that origin (`legacy`), so its rc_token survives the upgrade;
  // any other PC gets the port src-tauri derives from its endpoint id.
  //
  // Older builds stored the id before any connect succeeded, so a stored id
  // may be a stranger's QR that never worked. Only a well-formed id is
  // adopted (the id init() is about to connect to is this same stored value),
  // and tunnelArgs re-checks the shape before asking for the legacy port.
  function isEndpointId(value) {
    return typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
  }

  function migratePortScheme() {
    try {
      if (localStorage.getItem(PORT_SCHEME_KEY)) return;
      const prior = localStorage.getItem(IROH_STORAGE_KEY);
      if (isEndpointId(prior)) localStorage.setItem(LEGACY_IROH_KEY, prior);
      localStorage.setItem(PORT_SCHEME_KEY, "per-endpoint");
    } catch {
      // Ignore: without storage there is no stored PC to carry over anyway.
    }
  }

  function tunnelArgs(endpointId) {
    let legacy = false;
    try {
      legacy = isEndpointId(endpointId) && localStorage.getItem(LEGACY_IROH_KEY) === endpointId;
    } catch {
      // Ignore: falls back to the derived port.
    }
    return { endpointId, legacy };
  }

  // Stored only once a tunnel for it is up: a QR that never connects must
  // not replace the PC the next launch reconnects to.
  function rememberIroh(endpointId) {
    try {
      localStorage.setItem(IROH_STORAGE_KEY, endpointId);
    } catch {
      // Ignore: worst case re-scanning the QR mints a fresh tunnel next time.
    }
  }

  async function connectViaIroh(endpointId, pairCode) {
    if (irohConnectInFlight) return;
    irohConnectInFlight = true;
    setConnecting(true);
    try {
      const port = await tunnelInvoke("start_iroh_tunnel", tunnelArgs(endpointId));
      // A failed page load has no retry (the shell is already gone), so the PC
      // is dialed first. The pairing code is only carried by the handoff URL
      // below, so a failed probe never spends it.
      try {
        await tunnelInvoke("probe_iroh_tunnel", { endpointId });
      } catch (err) {
        console.error("iroh probe failed:", err);
        setConnecting(false);
        enterFailedState(UNREACHABLE_MESSAGE);
        return;
      }
      rememberIroh(endpointId);
      const target = new URL(`http://127.0.0.1:${port}/`);
      if (pairCode) target.searchParams.set("pair", pairCode);
      await handoff(target.toString());
    } catch (err) {
      console.error("iroh tunnel failed:", err);
      const errMsg = (err && err.message) ? err.message : String(err);
      setConnecting(false);
      enterFailedState(`Tunnel error: ${errMsg}`);
    } finally {
      irohConnectInFlight = false;
    }
  }

  // no-cors: cross-origin from the shell's own http://tauri.localhost to the
  // daemon (no CORS headers), so a normal fetch's response is unreadable.
  // An opaque response still REJECTS on a real network failure - enough for a liveness check.
  async function checkHealth(baseUrl, controller = new AbortController()) {
    const timer = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    try {
      await fetch(baseUrl + "/api/health", {
        signal: controller.signal,
        cache: "no-store",
        mode: "no-cors",
      });
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  // `navigateTo`, when given, is the full scanned URL (e.g. the desktop's
  // pairing QR: https://host/?pair=CODE) - navigate to that instead of the
  // bare origin so the SPA's ?pair= gate (remote-gate.ts) can consume the
  // code. Manual entry has no code to carry, so it just uses baseUrl.
  async function connect(baseUrl, navigateTo) {
    setConnecting(true);
    const healthy = await checkHealth(baseUrl);
    if (healthy) {
      await handoff(navigateTo ?? baseUrl);
      return;
    }
    setConnecting(false);
    enterFailedState(UNREACHABLE_MESSAGE);
  }

  // A fade is slow on purpose and every state is plain CSS (style.css), so no
  // frame is ever drawn unstyled. Keep in step with --pairing-fade-ms there.
  const PAIRING_FADE_MS = 600;
  let pairingLoadingShown = false;

  function afterFade(ms = PAIRING_FADE_MS) {
    return new Promise((resolve) => setTimeout(resolve, ms + 40));
  }

  // The scan -> loading hand-off: cross-fades the loading screen in over the
  // pairing screen (no URL ever drawn in the field) and keeps it up through the
  // tunnel probe and the SPA's boot. Only a failed probe takes it down again.
  async function showPairingLoading() {
    pairingLoadingShown = true;
    connectingScreen.classList.add("is-pairing", "is-faded-out");
    setConnectingStatus("Pairing with your PC…");
    connectingRetry.hidden = true;
    // A pairing is not a wait the shell times: the estimate, the bar and a ready button of an earlier boot wait stay off it.
    connectingEta.hidden = true;
    connectingBar.hidden = true;
    connectingOpenBtn.hidden = true;
    connectingSpinner.hidden = false;
    connectingScreen.hidden = false;
    // Commit the faded-out state first, or the transition has nothing to start from.
    void connectingScreen.offsetWidth;
    connectingScreen.classList.remove("is-faded-out");
    await afterFade();
  }

  // A boot retry (stored URL or iroh id) owns the loading screen and the tunnel:
  // showing and then hiding ours would tear its screen down.
  function bootUrlRetryRunning() {
    return retryToken !== null && !retryToken.cancelled;
  }

  // A plain-URL scan never touches the tunnel, so only the iroh scan also waits
  // for a tunnel attempt still in flight (a cancelled retry's call can outlive it).
  function bootRetryOwnsScreen() {
    return irohConnectInFlight || bootUrlRetryRunning();
  }

  async function hidePairingLoading() {
    if (!pairingLoadingShown) return;
    pairingLoadingShown = false;
    connectingScreen.classList.add("is-faded-out");
    await afterFade();
    // A new pairing started during the fade owns the screen now.
    if (pairingLoadingShown) return;
    connectingScreen.hidden = true;
    connectingScreen.classList.remove("is-pairing", "is-faded-out");
  }

  function setConnectingStatus(text) {
    connectingStatus.textContent = text;
  }

  function setConnectingRetryText(seconds) {
    connectingRetry.hidden = false;
    connectingRetry.textContent = `Retrying in ${seconds}s…`;
    VoiceUi.setPc({ status: "offline", retry: seconds });
  }

  // The boot reconnect shows a loading screen with an estimate of when the PC will answer, never the
  // recorder (Joe 2026-12-31): the mic button on its top left is the way into recording, which works with
  // no PC. A recorder already open (the SPA's mic head, the tile) stays on top of it.
  function showConnectingScreen() {
    connectingScreen.classList.remove("is-pairing", "is-faded-out");
    connectingScreen.hidden = false;
    connectingRetry.hidden = true;
    connectingSpinner.hidden = false;
    connectingCancelBtn.hidden = false;
    connectingOpenBtn.hidden = true;
    VoiceUi.setPc({ status: "connecting", retry: 0 });
    startEta();
  }

  // Reveals the setup form underneath (never hidden itself, just covered) -
  // the field already holds the stored value from init(), ready to edit.
  function showSetupScreen() {
    stopEta();
    waitStartedAt = 0;
    connectingScreen.hidden = true;
    VoiceUi.hide();
  }

  function clearRetryTimers() {
    if (countdownTimerId) {
      clearInterval(countdownTimerId);
      countdownTimerId = null;
    }
    countdownResolve = null;
  }

  // One-second ticking wait, resolvable instantly by cancelAutoRetry via the
  // stored countdownResolve rather than waiting for the next tick.
  function countdown(seconds) {
    return new Promise((resolve) => {
      let remaining = seconds;
      countdownResolve = resolve;
      setConnectingRetryText(remaining);
      countdownTimerId = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearRetryTimers();
          resolve();
          return;
        }
        setConnectingRetryText(remaining);
      }, 1000);
    });
  }

  // The manual escape hatch: aborts any in-flight check, resolves any
  // pending backoff wait immediately, and hands control back to the form.
  function cancelAutoRetry() {
    if (retryToken) retryToken.cancelled = true;
    if (activeAbortController) activeAbortController.abort();
    if (countdownResolve) {
      const resolve = countdownResolve;
      clearRetryTimers();
      resolve();
    }
    showSetupScreen();
  }

  // The voice screen's Retry: ends the backoff wait now instead of at the next tick.
  window.__ccRetryNow = () => {
    if (!countdownResolve) return;
    const resolve = countdownResolve;
    clearRetryTimers();
    resolve();
  };

  // Shared driver for both boot-time paths (URL health check, iroh tunnel
  // start). attemptOnce resolves true once it has kicked off navigation
  // itself, false to keep retrying. Exponential backoff 2s/4s/8s/16s/30s,
  // capped at 30s, retries forever - cancelAutoRetry is the only way out.
  async function runAutoRetryLoop(attemptOnce) {
    const token = { cancelled: false };
    retryToken = token;
    navigating = false;
    waitStartedAt = Date.now();
    showConnectingScreen();
    let attempt = 0;
    while (!token.cancelled) {
      setConnectingStatus(attempt === 0 ? "Reaching your PC…" : "Retrying…");
      connectingRetry.hidden = true;
      VoiceUi.setPc({ status: "connecting", retry: 0 });
      const ok = await attemptOnce(token);
      if (token.cancelled || navigating) return;
      if (ok) return;
      setConnectingStatus("Can’t reach your PC.");
      attempt++;
      const delaySec = Math.min(RETRY_BASE_MS * 2 ** (attempt - 1), RETRY_MAX_MS) / 1000;
      await countdown(delaySec);
      if (token.cancelled) return;
    }
  }

  async function attemptUrlConnect(baseUrl, navigateTo, token) {
    const controller = new AbortController();
    activeAbortController = controller;
    const healthy = await checkHealth(baseUrl, controller);
    activeAbortController = null;
    if (token.cancelled) return false;
    if (healthy) {
      await handoff(navigateTo ?? baseUrl);
      return true;
    }
    return false;
  }

  function connectWithRetry(baseUrl, navigateTo) {
    return runAutoRetryLoop((token) => attemptUrlConnect(baseUrl, navigateTo, token));
  }

  async function attemptIrohConnect(endpointId, pairCode, token) {
    try {
      const port = await tunnelInvoke("start_iroh_tunnel", tunnelArgs(endpointId));
      if (token.cancelled) return false;
      // Dials the PC before leaving the shell: a failed page load has no
      // retry, a failed probe returns to the loop's backoff.
      await tunnelInvoke("probe_iroh_tunnel", { endpointId });
      if (token.cancelled) return false;
      const target = new URL(`http://127.0.0.1:${port}/`);
      if (pairCode) target.searchParams.set("pair", pairCode);
      await handoff(target.toString());
      return true;
    } catch (err) {
      console.error("iroh tunnel failed:", err);
      return false;
    }
  }

  // Held for the whole retry loop, not per-attempt, so a manual scan can't
  // race a second start_iroh_tunnel while boot is still retrying.
  async function connectViaIrohWithRetry(endpointId, pairCode) {
    if (irohConnectInFlight) return;
    irohConnectInFlight = true;
    try {
      await runAutoRetryLoop((token) => attemptIrohConnect(endpointId, pairCode, token));
    } finally {
      irohConnectInFlight = false;
    }
  }

  connectingCancelBtn.addEventListener("click", cancelAutoRetry);
  document.getElementById("home-edit").addEventListener("click", cancelAutoRetry);
  // The loading screen's top-left button: the recorder opens on purpose, so a connect finishing offers
  // Open Sir instead of pulling Joe off it.
  connectingVoiceBtn.addEventListener("click", () => {
    VoiceUi.show("recorder");
    VoiceUi.touch();
  });
  document.getElementById("open-voice-btn").addEventListener("click", () => {
    VoiceUi.show("home");
    VoiceUi.touch();
    VoiceUi.setPc({ status: getStoredUrl() || getStoredIroh() ? "offline" : "unpaired", retry: 0 });
  });

  setupForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const iroh = extractIrohParams(serverUrlInput.value);
    if (iroh) {
      clearIdleError();
      activeSource = "manual";
      connectViaIroh(iroh.iroh, iroh.pair);
      return;
    }
    const normalized = normalizeUrl(serverUrlInput.value);
    if (!normalized) {
      showIdleError("Enter a valid https:// URL, e.g. https://your-pc.ts.net");
      return;
    }
    clearIdleError();
    storeUrl(normalized);
    activeSource = "manual";
    connect(normalized);
  });

  // Low-level IPC bridge instead of window.__TAURI__.barcodeScanner (needs
  // withGlobalTauri:true) - that global also leaks into the SPA once we
  // navigate there, making it think it's the native app, not a remote client.
  function scannerInvoke(cmd, args) {
    return window.__TAURI_INTERNALS__.invoke(`plugin:barcode-scanner|${cmd}`, args);
  }

  // Scans the same pairing QR the desktop's Settings > Remote access tab
  // shows (https://host/?pair=CODE) - connect() carries the full URL through
  // so the SPA auto-exchanges the code instead of the user re-pairing by hand.
  function endScanUi() {
    document.body.classList.remove("scanning");
    scanCancelBtn.hidden = true;
  }

  if (!window.__TAURI_INTERNALS__?.invoke) {
    scanQrBtn.hidden = true;
  } else {
    scanQrBtn.addEventListener("click", () => {
      void (async () => {
        scanQrBtn.disabled = true;
        clearIdleError();
        // windowed mode makes the native WebView transparent so the camera
        // shows through - our own painted background has to clear out too.
        document.body.classList.add("scanning");
        scanCancelBtn.hidden = false;
        let normalized = null;
        let scannedContent = null;
        try {
          let { camera: state } = await scannerInvoke("check_permissions");
          if (state !== "granted") ({ camera: state } = await scannerInvoke("request_permissions"));
          if (state !== "granted") {
            showIdleError("Camera permission denied - enable it in app settings.");
            return;
          }
          const result = await scannerInvoke("scan", { windowed: true, formats: ["QR_CODE"] });
          // The scanned text is never put in the field: the screen goes to a
          // loading view instead, and a failure returns to the pairing screen.
          const iroh = extractIrohParams(result.content);
          if (iroh) {
            clearIdleError();
            activeSource = "scan";
            endScanUi();
            if (bootRetryOwnsScreen()) return;
            await showPairingLoading();
            await connectViaIroh(iroh.iroh, iroh.pair);
            // Declined because a boot retry owns the tunnel: nothing is coming.
            if (!navigating) void hidePairingLoading();
            return;
          }
          normalized = normalizeUrl(result.content);
          if (!normalized) {
            showIdleError("That QR code isn't a valid https:// server URL.");
            return;
          }
          scannedContent = result.content;
        } catch (err) {
          // scan() also rejects on user cancel ("cancelled") - not worth surfacing.
          const message = (err && err.message) ? err.message : String(err);
          if (message !== "cancelled") {
            console.error("QR scan failed:", err);
            showIdleError(`Scan error: ${message}`);
          }
        } finally {
          // Drop the camera overlay as soon as the scan itself is done, before
          // the connect step runs.
          endScanUi();
          scanQrBtn.disabled = false;
        }
        if (normalized && !bootUrlRetryRunning()) {
          storeUrl(normalized);
          activeSource = "scan";
          await showPairingLoading();
          await connect(normalized, scannedContent);
        }
      })();
    });

    scanCancelBtn.addEventListener("click", () => {
      void scannerInvoke("cancel");
    });
  }

  function getStoredIroh() {
    try {
      return localStorage.getItem(IROH_STORAGE_KEY);
    } catch {
      return null;
    }
  }

  function init() {
    migratePortScheme();
    const stored = getStoredUrl();
    if (stored) {
      serverUrlInput.value = stored;
      connectWithRetry(stored);
      return;
    }
    const storedIroh = getStoredIroh();
    if (storedIroh) {
      connectViaIrohWithRetry(storedIroh, null);
    }
  }

  init();
})();
