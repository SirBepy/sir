package com.sirbepy.conductor.mobile

// The pure half of the ways into the recorder that need no page: the Quick
// Settings tile, the notification's Record action, and the SPA's mic head
// asking the shell to open the bundled recorder. Unit-tested without Android.
object VoiceEntryPolicy {
  // The bundled shell page the voice screens live on. The daemon-served SPA has
  // no way back to it except through the native side, which loads this origin
  // (the same one app.js's health check names as the shell's own).
  const val SHELL_ORIGIN = "http://tauri.localhost/"

  // The only screens a caller may name; anything else opens Home.
  private val VIEWS = setOf("home", "recorder", "list")

  fun shellUrl(view: String?): String {
    val v = if (view != null && view in VIEWS) view else "home"
    return "$SHELL_ORIGIN#voice=$v"
  }

  // What a tap on the tile does.
  enum class TileAction { STOP, START, ASK_IN_APP, UNSUPPORTED }

  fun tileAction(sdk: Int, status: RecorderState.Status, micGranted: Boolean): TileAction = when {
    // Stopping is always allowed: it only ends a recording.
    status != RecorderState.Status.IDLE -> TileAction.STOP
    sdk < VoiceBridgePolicy.MIN_SDK -> TileAction.UNSUPPORTED
    // The system permission dialog needs an activity, so the tile opens the app.
    !micGranted -> TileAction.ASK_IN_APP
    else -> TileAction.START
  }

  // The tile's face: lit while a note is being taken.
  fun tileActive(status: RecorderState.Status): Boolean = status != RecorderState.Status.IDLE

  // The idle "Record" notification is useful only while nothing records and the
  // recorder can run at all; the ongoing recording notification replaces it.
  fun quickStartWanted(sdk: Int, status: RecorderState.Status, notificationsAllowed: Boolean): Boolean =
    sdk >= VoiceBridgePolicy.MIN_SDK && status == RecorderState.Status.IDLE && notificationsAllowed

  // Intent extra the tile and the notification set when they need the app open
  // (the microphone permission dialog) and the screen they land on.
  const val EXTRA_VOICE_OPEN = "com.sirbepy.conductor.mobile.voice.OPEN"

  // What the activity does with that extra. Held while the lock screen is up, so
  // a tap never shows the recorder behind it.
  enum class OpenAction { NONE, HOLD, OPEN }

  fun openAction(extra: String?, locked: Boolean): OpenAction = when {
    extra == null -> OpenAction.NONE
    locked -> OpenAction.HOLD
    else -> OpenAction.OPEN
  }

  // On a cold start the app loads the shell itself, and a voice screen asked for
  // before that load finished would be replaced by it. So the request waits for a
  // finished page, and after OPEN_MAX_TRIES goes out anyway rather than be lost.
  const val OPEN_RETRY_MS = 250L
  const val OPEN_MAX_TRIES = 60

  fun openNow(url: String?, progress: Int, attempt: Int): Boolean =
    attempt >= OPEN_MAX_TRIES || (url != null && url != "about:blank" && progress >= 100)

  // Which recorder a native entry (tile, Record notification) opens. The app's own
  // recorder screen (src/views/voice) is the face while the WebView already shows the
  // daemon-served app, which is exactly when the PC was reachable: Joe lands in the app
  // without a page reload and the bar and the other screens stay in reach. Any other
  // page (cold start, no PC, tunnel down: the shell) gets the bundled shell recorder,
  // which records, lists and uploads later with no PC at all.
  enum class Face { APP, SHELL }

  fun recorderFace(currentUrl: String?): Face = if (isAppPage(currentUrl)) Face.APP else Face.SHELL

  // The daemon-served app is any http(s) page that is neither the bundled shell nor blank.
  private fun isAppPage(url: String?): Boolean {
    if (url == null || url.startsWith(SHELL_ORIGIN.trimEnd('/'))) return false
    return url.startsWith("http://") || url.startsWith("https://")
  }

  // Runs in the app page and answers true once the app has switched to its recorder
  // screen. `isMigratedView` is false on an older daemon whose app has no recorder screen
  // yet, so that case falls back to the shell recorder instead of a blank view.
  fun appOpenJs(view: String?): String {
    val name = if (view == "list") "voice-list" else "voice"
    return "(function(){if(window.navigateTo&&window.isMigratedView&&window.isMigratedView(\"$name\")){" +
      "window.navigateTo(\"$name\");return true}return false})()"
  }

  // The app may not have mounted its router yet right after a load, so a miss is retried
  // briefly; past this the shell recorder opens instead, so the request is never lost.
  const val APP_MAX_TRIES = 8

  fun appOpenGiveUp(attempt: Int): Boolean = attempt >= APP_MAX_TRIES
}
