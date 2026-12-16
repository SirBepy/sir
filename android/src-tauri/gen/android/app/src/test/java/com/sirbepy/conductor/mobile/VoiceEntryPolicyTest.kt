package com.sirbepy.conductor.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceEntryPolicyTest {
  private val idle = RecorderState.Status.IDLE

  @Test
  fun shellUrlNamesOnlyKnownScreens() {
    assertEquals("http://tauri.localhost/#voice=recorder", VoiceEntryPolicy.shellUrl("recorder"))
    assertEquals("http://tauri.localhost/#voice=list", VoiceEntryPolicy.shellUrl("list"))
    assertEquals("http://tauri.localhost/#voice=home", VoiceEntryPolicy.shellUrl(null))
    // A name from a page is never put into the URL.
    assertEquals("http://tauri.localhost/#voice=home", VoiceEntryPolicy.shellUrl("x&evil=1"))
  }

  @Test
  fun tileStopsWhateverTheOtherConditions() {
    for (status in listOf(RecorderState.Status.RECORDING, RecorderState.Status.PAUSED)) {
      assertEquals(VoiceEntryPolicy.TileAction.STOP, VoiceEntryPolicy.tileAction(28, status, false))
    }
  }

  @Test
  fun tileStartsOnlyWithTheMicrophone() {
    assertEquals(VoiceEntryPolicy.TileAction.START, VoiceEntryPolicy.tileAction(34, idle, true))
    assertEquals(VoiceEntryPolicy.TileAction.ASK_IN_APP, VoiceEntryPolicy.tileAction(34, idle, false))
    assertEquals(VoiceEntryPolicy.TileAction.UNSUPPORTED, VoiceEntryPolicy.tileAction(28, idle, true))
  }

  @Test
  fun tileIsLitWhileRecordingOrPaused() {
    assertFalse(VoiceEntryPolicy.tileActive(idle))
    assertTrue(VoiceEntryPolicy.tileActive(RecorderState.Status.RECORDING))
    assertTrue(VoiceEntryPolicy.tileActive(RecorderState.Status.PAUSED))
  }

  @Test
  fun quickStartNotificationOnlyWhenIdleSupportedAndAllowed() {
    assertTrue(VoiceEntryPolicy.quickStartWanted(34, idle, true))
    assertFalse(VoiceEntryPolicy.quickStartWanted(34, idle, false))
    assertFalse(VoiceEntryPolicy.quickStartWanted(28, idle, true))
    assertFalse(VoiceEntryPolicy.quickStartWanted(34, RecorderState.Status.RECORDING, true))
  }

  @Test
  fun aVoiceScreenIsOpenedOnlyOnceThePageHasLoadedOrTheWaitIsSpent() {
    assertEquals(false, VoiceEntryPolicy.openNow(null, 100, 0))
    assertEquals(false, VoiceEntryPolicy.openNow("about:blank", 100, 0))
    assertEquals(false, VoiceEntryPolicy.openNow("http://tauri.localhost/", 40, 12))
    assertEquals(true, VoiceEntryPolicy.openNow("http://tauri.localhost/", 100, 12))
    assertEquals(true, VoiceEntryPolicy.openNow("http://127.0.0.1:5000/", 100, 0))
    assertEquals(true, VoiceEntryPolicy.openNow(null, 10, VoiceEntryPolicy.OPEN_MAX_TRIES))
  }

  @Test
  fun theAppRecorderOpensOnlyWhileTheAppIsWhatTheWebViewShows() {
    // The daemon-served app, over the tunnel or a plain https URL.
    assertEquals(VoiceEntryPolicy.Face.APP, VoiceEntryPolicy.recorderFace("http://127.0.0.1:27184/#sessions"))
    assertEquals(VoiceEntryPolicy.Face.APP, VoiceEntryPolicy.recorderFace("https://pc.example.ts.net/"))
  }

  @Test
  fun theShellRecorderIsTheOfflineFaceForEveryOtherPage() {
    // Cold start, no PC, a dropped tunnel: the bundled shell is what is loaded.
    assertEquals(VoiceEntryPolicy.Face.SHELL, VoiceEntryPolicy.recorderFace("http://tauri.localhost/"))
    assertEquals(VoiceEntryPolicy.Face.SHELL, VoiceEntryPolicy.recorderFace("http://tauri.localhost/#voice=home"))
    assertEquals(VoiceEntryPolicy.Face.SHELL, VoiceEntryPolicy.recorderFace(null))
    assertEquals(VoiceEntryPolicy.Face.SHELL, VoiceEntryPolicy.recorderFace("about:blank"))
    assertEquals(VoiceEntryPolicy.Face.SHELL, VoiceEntryPolicy.recorderFace("file:///android_asset/index.html"))
  }

  @Test
  fun theAppScriptNamesOnlyTheTwoRecorderScreensAndChecksTheyExist() {
    val recorder = VoiceEntryPolicy.appOpenJs("recorder")
    assertTrue(recorder.contains("window.navigateTo(\"voice\")"))
    assertTrue(recorder.contains("isMigratedView(\"voice\")"))
    assertTrue(VoiceEntryPolicy.appOpenJs("home").contains("navigateTo(\"voice\")"))
    assertTrue(VoiceEntryPolicy.appOpenJs("list").contains("navigateTo(\"voice-list\")"))
    // A name from a page is never put into the script.
    assertFalse(VoiceEntryPolicy.appOpenJs("x\");evil()").contains("evil"))
  }

  @Test
  fun anAppThatCannotShowTheRecorderFallsBackToTheShellAfterAFewTries() {
    assertFalse(VoiceEntryPolicy.appOpenGiveUp(1))
    assertFalse(VoiceEntryPolicy.appOpenGiveUp(VoiceEntryPolicy.APP_MAX_TRIES - 1))
    assertTrue(VoiceEntryPolicy.appOpenGiveUp(VoiceEntryPolicy.APP_MAX_TRIES))
  }

  @Test
  fun openExtraIsHeldWhileLocked() {
    assertEquals(VoiceEntryPolicy.OpenAction.NONE, VoiceEntryPolicy.openAction(null, false))
    assertEquals(VoiceEntryPolicy.OpenAction.HOLD, VoiceEntryPolicy.openAction("record", true))
    assertEquals(VoiceEntryPolicy.OpenAction.OPEN, VoiceEntryPolicy.openAction("record", false))
  }
}
