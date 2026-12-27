package dev.intentic.device.remote

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.media.AudioManager
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.ViewConfiguration
import dev.intentic.device.Graph
import dev.intentic.device.platform.AndroidClipboard
import dev.intentic.device.platform.ScreenConsentActivity
import dev.intentic.device.platform.ScreenMetrics
import dev.intentic.device.touch.TouchService

/**
 * A person's pointer and keyboard on this phone, through the touch service. Everything runs in turn on one thread, so a key
 * never overtakes the tap that gave its field the cursor, and a slow app holds up nobody's socket.
 *
 * The agent's rules (its allowed apps, its confirmations) are not asked: this is a person using the phone, with a switch of
 * their own on its card.
 */
object ServiceHands : RemoteHands {
    private val worker by lazy { Handler(HandlerThread("intentic-hands").also { it.start() }.looper) }
    private val keyboard = Keyboard { TouchService.instance }
    private val touch by lazy {
        LiveTouch(
            strokes = ServiceStrokes(worker),
            later = { ms, task ->
                val run = Runnable(task)
                worker.postDelayed(run, ms)
                return@LiveTouch { worker.removeCallbacks(run) }
            },
            now = SystemClock::uptimeMillis,
            screen = { ScreenMetrics.size(Graph.appContext()).let { Extent(it.width, it.height) } },
            slop = ViewConfiguration.get(Graph.appContext()).scaledTouchSlop + 1,
        )
    }

    override fun ready(): Boolean = TouchService.instance != null

    override fun finger(press: Press, x: Int, y: Int) = turn { touch.finger(press, x, y) }

    override fun scroll(x: Int, y: Int, dx: Double, dy: Double) = turn { touch.scroll(x, y, dx, dy) }

    override fun text(text: String) = turn { keyboard.type(text) }

    override fun clipboard(text: String) = turn { AndroidClipboard(Graph.appContext()).put(text) }

    override fun release() = turn { touch.release() }

    override fun attended(here: Boolean) = turn { keyboard.attach(here) }

    override fun key(press: KeyPress, copied: (String) -> Unit) = turn {
        when (press.key) {
            PhoneKeys.BACK, "BrowserBack", "Escape" -> act(AccessibilityService.GLOBAL_ACTION_BACK)
            PhoneKeys.HOME, "BrowserHome" -> act(AccessibilityService.GLOBAL_ACTION_HOME)
            PhoneKeys.RECENTS -> act(AccessibilityService.GLOBAL_ACTION_RECENTS)
            PhoneKeys.NOTIFICATIONS -> act(AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS)
            PhoneKeys.WAKE -> wake()
            PhoneKeys.SHARE -> open(ScreenConsentActivity::class.java)
            "AudioVolumeUp" -> volume(AudioManager.ADJUST_RAISE)
            "AudioVolumeDown" -> volume(AudioManager.ADJUST_LOWER)
            else -> if (press.key.codePointCount(0, press.key.length) == 1 && (press.ctrl == press.alt)) keyboard.type(press.key) else keyboard.press(press, copied)
        }
    }

    private fun act(action: Int) {
        TouchService.instance?.performGlobalAction(action)
    }

    private fun volume(way: Int) {
        val audio = Graph.appContext().getSystemService(Context.AUDIO_SERVICE) as AudioManager
        audio.adjustSuggestedStreamVolume(way, AudioManager.USE_DEFAULT_STREAM_TYPE, AudioManager.FLAG_SHOW_UI)
    }

    /**
     * Turns the screen on. A wake lock does it on most phones; Android 14 and later ignore one from an app without a special
     * access of its own, and there an activity that may show over the lock screen does it, and asks for the lock to open.
     */
    private fun wake() {
        val power = Graph.appContext().getSystemService(Context.POWER_SERVICE) as PowerManager
        if (power.isInteractive) {
            return
        }
        @Suppress("DEPRECATION")
        power.newWakeLock(PowerManager.SCREEN_BRIGHT_WAKE_LOCK or PowerManager.ACQUIRE_CAUSES_WAKEUP, "intentic:wake").acquire(WAKE_MS)
        open(WakeActivity::class.java)
    }

    // An app whose accessibility service is on may open its own screens from the background.
    private fun open(screen: Class<*>) {
        TouchService.instance?.startActivity(Intent(Graph.appContext(), screen).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION))
    }

    private fun turn(task: () -> Unit) {
        worker.post {
            try {
                task()
            } catch (error: Exception) {
                // The service can go between two touches, and an app can refuse any of them: the next one is tried all the same.
                Log.w("IntenticHands", "a remote touch or key failed", error)
            }
        }
    }

    private const val WAKE_MS = 3_000L
}
