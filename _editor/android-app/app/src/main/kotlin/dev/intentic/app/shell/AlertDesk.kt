package dev.intentic.app.shell

import android.app.Activity
import android.app.NotificationManager
import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Handler
import android.os.Looper
import dev.intentic.app.R
import dev.intentic.app.core.AlertRow
import dev.intentic.app.core.AlertStands
import dev.intentic.app.push.Notice
import dev.intentic.app.state.AppState
import dev.intentic.app.web.WebActivity
import dev.intentic.app.web.WebHost
import java.net.URLEncoder
import kotlin.math.max
import kotlin.math.min

/** The one alert the strip over a screen shows, [missed] how many ran out unseen where that is what it is about. */
data class AlertFront(val row: AlertRow, val missed: Int = 0)

/** How much of an open alert's time is left: in milliseconds, as a part of the whole, and whether that is little (`alertClock`, alertDesk.ts). */
data class AlertClock(val leftMs: Long, val part: Float, val late: Boolean) {
    companion object {
        /** With less than this left it counts seconds; above it, whole minutes. */
        const val SECONDS_UNDER_MS = 120_000L
        private const val LAST_PART = 0.2f

        fun of(row: AlertRow, now: Long): AlertClock {
            val left = max(0L, row.expiresAt.toLong() - now)
            val part = min(1f, left / max(1.0, row.expiresAt - row.raisedAt).toFloat())
            return AlertClock(left, part, part <= LAST_PART)
        }
    }
}

/**
 * What an agent raised for a person to answer in the next few minutes. The web's own card draws and answers it, over
 * every page; over the app's own screens a strip says it ([Overhead]) and leads there. It rings here as it does there,
 * once as it comes, whichever screen is up: the page is told to leave the ringing to the app (`shell=app`). Main thread only.
 */
object AlertDesk {
    // One met later than this has rung already, wherever the reader was.
    private const val NEWS_MS = 60_000L

    // The part of its time after which one left alone rings again, as the daemon tells the phones again (alerts-store.ts).
    private const val AGAIN_AFTER = 1.0 / 3

    private val main = Handler(Looper.getMainLooper())
    private val met = HashSet<String>()
    private val touched = HashSet<String>()
    private val putAway = HashSet<String>()
    private val again = HashMap<String, Runnable>()
    private val watchers = LinkedHashSet<() -> Unit>()
    private var player: MediaPlayer? = null

    fun start(app: Context) {
        AppState.watch { snapshot -> heard(app, snapshot.barCounts?.alerts.orEmpty()) }
    }

    /** What the strip shows now: what waits, soonest to run out first, then what did not go out, then what was missed. */
    fun front(rows: List<AlertRow>): AlertFront? {
        val one = rows.firstOrNull { it.stands == AlertStands.Open } ?: rows.firstOrNull { it.stands == AlertStands.Failed && it.id !in putAway }
        if (one != null) return AlertFront(one)
        val missed = rows.filter { it.stands == AlertStands.Missed }
        return missed.firstOrNull()?.let { AlertFront(it, missed.size) }
    }

    /** Those of [rows] to ring for: open, not met before, and young enough to interrupt for. */
    internal fun news(rows: List<AlertRow>, met: Set<String>, now: Long): List<AlertRow> =
        rows.filter { it.stands == AlertStands.Open && it.id !in met && now - it.raisedAt < NEWS_MS }

    /** The page whose card answers an alert [agent] raised: its conversation as the web draws it, or, raised by none, the workspace. */
    fun page(agent: String?): String = if (agent == null) "/workspace" else "/agents/${URLEncoder.encode(agent, "UTF-8")}?view=whole"

    fun open(activity: Activity, front: AlertFront) {
        touched.add(front.row.id)
        // The daemon tells of it for some minutes yet; the reader has it in front of them.
        if (front.row.stands == AlertStands.Failed && putAway.add(front.row.id)) watchers.toList().forEach { it() }
        WebActivity.open(activity, WebActivity.onSandbox(page(front.row.agent), AppState.snapshot.open))
    }

    /** Calls [changed] when something was put away here, until the answer is called. */
    fun observe(changed: () -> Unit): () -> Unit {
        watchers.add(changed)
        return { watchers.remove(changed) }
    }

    private fun heard(app: Context, rows: List<AlertRow>) {
        val now = System.currentTimeMillis()
        for (row in news(rows, met, now)) {
            // Its notification has rung, and brought them here.
            if (!noticed(app, row.id)) ring(app)
            val due = (row.raisedAt + (row.expiresAt - row.raisedAt) * AGAIN_AFTER - now).toLong()
            val ring = Runnable {
                again.remove(row.id)
                if (row.id !in touched && !notifies(app)) ring(app)
            }
            again[row.id] = ring
            main.postDelayed(ring, max(0L, due))
        }
        met.addAll(rows.map(AlertRow::id))
        val open = rows.filter { it.stands == AlertStands.Open }.map(AlertRow::id).toSet()
        for (id in again.keys - open) again.remove(id)?.let(main::removeCallbacks)
    }

    private fun shade(app: Context): NotificationManager? = app.getSystemService(NotificationManager::class.java)

    // This phone is told again by the daemon, with a sound of its own.
    private fun notifies(app: Context): Boolean = shade(app)?.areNotificationsEnabled() == true

    private fun noticed(app: Context, id: String): Boolean =
        try {
            shade(app)?.activeNotifications.orEmpty().any { it.tag == Notice.ALERT + id }
        } catch (error: RuntimeException) {
            // The system's list is a call to another process, which may refuse it.
            false
        }

    // At the notification volume, so a silenced phone stays silent; the switch is the page's (Settings, Notifications).
    private fun ring(app: Context) {
        if (!PageShells.rings(WebHost.isUp)) return
        val sound = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_EVENT).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build()
        player?.release()
        player = MediaPlayer.create(app, R.raw.alert, sound, AudioManager.AUDIO_SESSION_ID_GENERATE)?.apply {
            setOnCompletionListener {
                it.release()
                if (player === it) player = null
            }
            start()
        }
    }
}
