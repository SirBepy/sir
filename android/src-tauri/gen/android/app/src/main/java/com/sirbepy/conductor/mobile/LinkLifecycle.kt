package com.sirbepy.conductor.mobile

import android.app.Activity
import android.app.ActivityManager
import android.app.Application
import android.app.ApplicationExitInfo
import android.app.usage.UsageStatsManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import androidx.core.content.ContextCompat
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.File

// What Android does to the app, written into the tunnel journal
// (android/src-tauri/src/link_life.rs) so a stretch with no link to the PC can be
// read: the app was in the background or frozen, the screen was off, the phone
// changed network or was in Doze, or the link failed with the app in front.
// Every line comes from one Android callback or broadcast; nothing here polls,
// so it costs no battery while nothing happens. A process that Android froze
// gets its broadcasts and network callbacks when it thaws, so those lines carry
// the time they were delivered, not the time the change happened.
object LinkLifecycle {
  private const val TAG = "LinkLifecycle"
  // Events from before the Rust side subscribed (the process start, the first
  // network callback); a cap so a subscribe that never comes cannot grow it.
  private const val PENDING_MAX = 64
  private const val PREFS = "link_lifecycle"
  private const val EXIT_SEEN = "exit_seen_ms"
  private const val DESCRIPTION_MAX = 80

  private val lock = Any()
  private var channel: Channel? = null
  private val pending = ArrayDeque<JSObject>()
  private var registered = false
  private var stoppedAt: Long? = null
  private var pausedAt: Long? = null
  // Touched only on the connectivity callback thread.
  private var currentNetwork: Network? = null

  // Once per process, from MainActivity.onCreate: a second activity (a
  // recreation) finds everything registered already.
  fun register(activity: Activity) {
    if (registered) return
    registered = true
    val app = activity.application
    emit("life", "process start sdk=${Build.VERSION.SDK_INT}")
    guarded("exit") { reportExits(app) }
    app.registerActivityLifecycleCallbacks(activityCallbacks)
    guarded("broadcasts") { registerBroadcasts(app) }
    guarded("net") { registerNetwork(app) }
  }

  // The Rust side's channel; the events held until now go first, in order.
  fun attach(next: Channel) {
    synchronized(lock) {
      channel = next
      while (pending.isNotEmpty()) send(next, pending.removeFirst())
    }
  }

  // The external files dir, like the voice notes, so `adb pull` reads it on a
  // phone that never reaches the PC.
  fun journalDir(context: Context): String {
    val base = context.getExternalFilesDir(null) ?: context.filesDir
    return File(base, "link-journal").absolutePath
  }

  private fun guarded(what: String, block: () -> Unit) {
    try {
      block()
    } catch (e: Exception) {
      Log.w(TAG, "could not watch $what", e)
      emit("life", "watch_failed what=$what")
    }
  }

  private val activityCallbacks = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityStarted(activity: Activity) {
      if (activity !is MainActivity) return
      val awayMs = stoppedAt?.let { SystemClock.elapsedRealtime() - it }
      stoppedAt = null
      emit("life", "start" + (awayMs?.let { " away_ms=$it" } ?: ""))
      // Back from the background: the tunnel redials now (link_life.rs, iroh_tunnel::wake),
      // not when the page's first request after visibilitychange finds the link down.
      // Runs inside MainActivity.onStart, Android's first word of the return.
      awayMs?.let { emitObject("wake", JSObject().put("away_ms", it)) }
      guarded("power") { emit("power", powerSnapshot(activity.applicationContext)) }
    }

    override fun onActivityResumed(activity: Activity) {
      if (activity !is MainActivity) return
      val paused = pausedAt?.let { " paused_ms=${SystemClock.elapsedRealtime() - it}" } ?: ""
      pausedAt = null
      emit("life", "resume$paused")
    }

    override fun onActivityPaused(activity: Activity) {
      if (activity !is MainActivity) return
      pausedAt = SystemClock.elapsedRealtime()
      emit("life", "pause")
    }

    override fun onActivityStopped(activity: Activity) {
      if (activity !is MainActivity) return
      stoppedAt = SystemClock.elapsedRealtime()
      emit("life", "stop")
    }

    override fun onActivityDestroyed(activity: Activity) {
      if (activity !is MainActivity) return
      emit("life", "destroy finishing=${activity.isFinishing} config_change=${activity.isChangingConfigurations}")
    }

    override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
    override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
  }

  private fun registerBroadcasts(app: Application) {
    val filter = IntentFilter().apply {
      addAction(Intent.ACTION_SCREEN_ON)
      addAction(Intent.ACTION_SCREEN_OFF)
      addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
      addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
      addAction(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED)
    }
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(context: Context, intent: Intent) {
        val power = context.getSystemService(PowerManager::class.java)
        when (intent.action) {
          Intent.ACTION_SCREEN_ON -> emit("screen", "on")
          Intent.ACTION_SCREEN_OFF -> emit("screen", "off")
          PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED -> emit("power", "doze=${onOff(power?.isDeviceIdleMode)}")
          PowerManager.ACTION_POWER_SAVE_MODE_CHANGED -> emit("power", "saver=${onOff(power?.isPowerSaveMode)}")
          ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED ->
            emit("power", "bg_data=${backgroundData(context.getSystemService(ConnectivityManager::class.java))}")
        }
      }
    }
    // All five are system broadcasts, which reach a not-exported receiver.
    ContextCompat.registerReceiver(app, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
  }

  private fun registerNetwork(app: Application) {
    val cm = app.getSystemService(ConnectivityManager::class.java) ?: return
    cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
      override fun onCapabilitiesChanged(network: Network, caps: NetworkCapabilities) {
        val state = if (network == currentNetwork) "changed" else "up"
        currentNetwork = network
        val event = JSObject()
          .put("state", state)
          .put("transport", transport(caps))
          .put("validated", caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED))
          .put("metered", !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED))
          .put("down_kbps", caps.linkDownstreamBandwidthKbps)
          .put("up_kbps", caps.linkUpstreamBandwidthKbps)
        emitObject("net", event)
      }

      override fun onLost(network: Network) {
        if (network != currentNetwork) return
        currentNetwork = null
        emitObject("net", JSObject().put("state", "lost"))
      }
    })
  }

  // How the last processes of this app ended (killed for memory, swiped away,
  // crashed, frozen), each at its own time, once: a cold start after Android
  // killed the app is otherwise invisible.
  private fun reportExits(app: Application) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) return
    val am = app.getSystemService(ActivityManager::class.java) ?: return
    val prefs = app.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    val seen = prefs.getLong(EXIT_SEEN, 0L)
    val exits = am.getHistoricalProcessExitReasons(app.packageName, 0, 5).filter { it.timestamp > seen }.sortedBy { it.timestamp }
    for (info in exits) {
      val why = info.description?.let { " why=${it.take(DESCRIPTION_MAX)}" } ?: ""
      emit(
        "exit",
        "reason=${exitReason(info.reason)} status=${info.status} importance=${info.importance} pss_kb=${info.pss} rss_kb=${info.rss}$why",
        info.timestamp,
      )
    }
    exits.lastOrNull()?.let { prefs.edit().putLong(EXIT_SEEN, it.timestamp).apply() }
  }

  private fun powerSnapshot(context: Context): String {
    val power = context.getSystemService(PowerManager::class.java)
    val usage = context.getSystemService(UsageStatsManager::class.java)
    val cm = context.getSystemService(ConnectivityManager::class.java)
    val bucket = usage?.appStandbyBucket?.let { standbyBucket(it) } ?: "unknown"
    val exempt = power?.isIgnoringBatteryOptimizations(context.packageName)
    return "bucket=$bucket exempt=${exempt ?: "unknown"} doze=${onOff(power?.isDeviceIdleMode)} saver=${onOff(power?.isPowerSaveMode)} bg_data=${backgroundData(cm)}"
  }

  private fun emit(kind: String, detail: String, t: Long = System.currentTimeMillis()) {
    emitObject(kind, JSObject().put("d", ascii(detail)), t)
  }

  private fun emitObject(kind: String, event: JSObject, t: Long = System.currentTimeMillis()) {
    event.put("k", kind).put("t", t)
    synchronized(lock) {
      val ch = channel
      if (ch == null) {
        if (pending.size >= PENDING_MAX) pending.removeFirst()
        pending.addLast(event)
      } else {
        send(ch, event)
      }
    }
  }

  // Never throws into an Android callback: a lost journal line must not crash the app.
  private fun send(ch: Channel, event: JSObject) {
    try {
      ch.send(event)
    } catch (e: Exception) {
      Log.w(TAG, "journal event not sent", e)
    }
  }
}

// Printable ASCII only: the line crosses into Rust as a string, and the PC's log is plain text.
private fun ascii(s: String): String = s.map { if (it in ' '..'~') it else '?' }.joinToString("")

private fun onOff(v: Boolean?): String = when (v) {
  true -> "on"
  false -> "off"
  null -> "unknown"
}

// A VPN rides another transport, so it is checked first.
private fun transport(caps: NetworkCapabilities): String = when {
  caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "vpn"
  caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "wifi"
  caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "cell"
  caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "ethernet"
  else -> "other"
}

private fun backgroundData(cm: ConnectivityManager?): String = when (cm?.restrictBackgroundStatus) {
  ConnectivityManager.RESTRICT_BACKGROUND_STATUS_DISABLED -> "allowed"
  ConnectivityManager.RESTRICT_BACKGROUND_STATUS_WHITELISTED -> "exempt"
  ConnectivityManager.RESTRICT_BACKGROUND_STATUS_ENABLED -> "restricted"
  else -> "unknown"
}

private fun standbyBucket(bucket: Int): String = when (bucket) {
  UsageStatsManager.STANDBY_BUCKET_ACTIVE -> "active"
  UsageStatsManager.STANDBY_BUCKET_WORKING_SET -> "working_set"
  UsageStatsManager.STANDBY_BUCKET_FREQUENT -> "frequent"
  UsageStatsManager.STANDBY_BUCKET_RARE -> "rare"
  UsageStatsManager.STANDBY_BUCKET_RESTRICTED -> "restricted"
  else -> "b$bucket"
}

private fun exitReason(reason: Int): String = when (reason) {
  ApplicationExitInfo.REASON_EXIT_SELF -> "exit_self"
  ApplicationExitInfo.REASON_SIGNALED -> "signaled"
  ApplicationExitInfo.REASON_LOW_MEMORY -> "low_memory"
  ApplicationExitInfo.REASON_CRASH -> "crash"
  ApplicationExitInfo.REASON_CRASH_NATIVE -> "crash_native"
  ApplicationExitInfo.REASON_ANR -> "anr"
  ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> "init_failure"
  ApplicationExitInfo.REASON_PERMISSION_CHANGE -> "permission_change"
  ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> "excessive_resource_usage"
  ApplicationExitInfo.REASON_USER_REQUESTED -> "user_requested"
  ApplicationExitInfo.REASON_USER_STOPPED -> "user_stopped"
  ApplicationExitInfo.REASON_DEPENDENCY_DIED -> "dependency_died"
  ApplicationExitInfo.REASON_OTHER -> "other"
  ApplicationExitInfo.REASON_FREEZER -> "freezer"
  ApplicationExitInfo.REASON_PACKAGE_STATE_CHANGE -> "package_state_change"
  ApplicationExitInfo.REASON_PACKAGE_UPDATED -> "package_updated"
  else -> "unknown"
}

@InvokeArg
class LinkSubscribeArgs {
  lateinit var channel: Channel
}

// The Rust half (link_life.rs) calls linkSubscribe once at start with the
// channel the events go to, and learns the folder its journal is kept in.
@TauriPlugin
class LinkLifecyclePlugin(private val activity: Activity) : Plugin(activity) {
  @Command
  fun linkSubscribe(invoke: Invoke) {
    try {
      val args = invoke.parseArgs(LinkSubscribeArgs::class.java)
      LinkLifecycle.attach(args.channel)
      invoke.resolve(JSObject().put("dir", LinkLifecycle.journalDir(activity)))
    } catch (e: Exception) {
      invoke.reject(e.message ?: "subscribe failed")
    }
  }
}
