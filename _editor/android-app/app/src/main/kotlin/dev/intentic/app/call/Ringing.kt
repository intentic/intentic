package dev.intentic.app.call

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import dev.intentic.app.R
import dev.intentic.app.push.Shade
import dev.intentic.app.state.AppState
import java.util.concurrent.ConcurrentHashMap

/**
 * What rings on this phone (2026-12-27): a call's notification with the ringtone, Answer and Decline, and [RingActivity]
 * over the whole screen where the phone lies locked or dark. Android opens that screen itself (a full-screen intent), and
 * on a phone in use, or where it withholds the leave for it (Android 14 on), shows the notification over what is there.
 *
 * It goes by itself when the call stops ringing (Android's own timeout, so a process that is gone takes it along), and
 * before that by an answer here or the daemon's word under the same tag. Under an id of its own: that timeout outlives a
 * notification taken away early (`Shade.settled` says how), and would take the "Missed call" drawn under the tag since.
 */
object Ringing {
    private const val ID = 1
    private const val CHANNEL = "ringing"

    /** Android's own words for a call, in every language the app speaks: what its call notifications say. */
    val INCOMING = androidx.core.R.string.call_notification_incoming_text

    /** What is said of a ring once its sandbox has told it: who calls, and as what. */
    data class Said(val name: String, val line: String)

    private class On(val ring: Ring, val ends: Long)

    private val main = Handler(Looper.getMainLooper())
    private val on = ConcurrentHashMap<String, On>()

    // Those that rang here and do not any more: Android may open a full screen for one a moment after it was stopped.
    private val over = ConcurrentHashMap.newKeySet<String>()

    /** The full-screen ring, while it is up. Main thread. */
    internal var screen: RingActivity? = null

    /** Rings for [ring] at once, for [left] ms, saying no more than that somebody calls. */
    fun begin(context: Context, ring: Ring, left: Long) {
        val ringing = On(ring, SystemClock.elapsedRealtime() + left)
        over.remove(ring.tag)
        on[ring.tag] = ringing
        post(context, ringing, null)
    }

    /** Who calls, once the sandbox has said it; nothing for a ring that is over by then. Main thread. */
    fun told(context: Context, ring: Ring, said: Said) {
        val ringing = on[ring.tag] ?: return
        // Its full screen says it: the notification under that, drawn again, would come up over it.
        val up = screen?.takeIf { it.tag == ring.tag } ?: return post(context, ringing, said)
        up.say(said)
    }

    /** It rings no more: answered, declined or given up, here or elsewhere. */
    fun stop(context: Context, tag: String) {
        hush(context, tag)
        main.post { screen?.takeIf { it.tag == tag }?.finish() }
    }

    /** Quiet, its full-screen ring left up: Answer was pressed there, and the phone asks for its lock first. */
    fun hush(context: Context, tag: String) {
        on.remove(tag)
        over.add(tag)
        NotificationManagerCompat.from(context).cancel(tag, ID)
    }

    /** Every ring here: this phone is in a call now, or nobody is signed in on it any more. */
    fun stopAll(context: Context) {
        val shown = try {
            context.getSystemService(NotificationManager::class.java)?.activeNotifications.orEmpty().filter { it.id == ID }.mapNotNull { it.tag }
        } catch (error: RuntimeException) {
            emptyList()
        }
        (shown + on.keys).toSet().forEach { stop(context, it) }
    }

    fun isOver(tag: String): Boolean = tag in over

    @SuppressLint("MissingPermission") // Checked: areNotificationsEnabled is false without POST_NOTIFICATIONS on 13+.
    private fun post(context: Context, ringing: On, said: Said?) {
        val manager = NotificationManagerCompat.from(context)
        val left = ringing.ends - SystemClock.elapsedRealtime()
        if (left <= 0 || !manager.areNotificationsEnabled()) return
        channel(context)
        try {
            // Android 11 and 12 silence a ringtone whose own notification is drawn again, as they silence every other one
            // while it plays: named there, it is a new one, and starts over.
            if (said != null && Build.VERSION.SDK_INT in Build.VERSION_CODES.R..Build.VERSION_CODES.S) manager.cancel(ringing.ring.tag, ID)
            manager.notify(ringing.ring.tag, ID, notification(context, ringing.ring, said, left))
            // Over while it was drawn: what took it away found nothing to take.
            if (on[ringing.ring.tag] !== ringing) manager.cancel(ringing.ring.tag, ID)
        } catch (denied: SecurityException) {
            // POST_NOTIFICATIONS was taken back between the check and the post: nothing to show.
        }
    }

    private fun notification(context: Context, ring: Ring, said: Said?, left: Long): Notification {
        val sandbox = AppState.snapshot.sandboxes.firstOrNull { it.id == ring.sandbox }?.name
        val name = said?.name ?: sandbox ?: context.getString(R.string.app_name)
        val caller = Person.Builder().setName(name).setImportant(true).build()
        val screen = PendingIntent.getActivity(context, ring.tag.hashCode(), RingActivity.intent(context, ring, said, SystemClock.elapsedRealtime() + left), FLAGS)
        val answer = PendingIntent.getActivity(context, "${ring.tag}#answer".hashCode(), ring.answer(context), FLAGS)
        val decline = PendingIntent.getBroadcast(context, ring.tag.hashCode(), ring.into(Intent(context, DeclineReceiver::class.java)), FLAGS)
        return NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.glyph_robot)
            .setColor(Shade.BRAND)
            .setContentTitle(name)
            .setContentText(said?.line ?: context.getString(INCOMING))
            // Whose it is, once it is not the name already.
            .setSubText(sandbox.takeIf { said != null })
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            // Who calls is on a locked phone's screen, as for any call: [RingActivity] says it there too.
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setTimeoutAfter(left)
            .setContentIntent(screen)
            .setFullScreenIntent(screen, true)
            .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, decline, answer).setIsVideo(ring.video))
            .build()
            // The ringtone, over and over, for as long as it stands. It is not told to alert once: drawn again with the
            // caller's name, a notification that is both falls silent, and one that only insists goes on ringing.
            .apply { flags = flags or Notification.FLAG_INSISTENT }
    }

    /** Named in the reader's language each time, as [Shade.channels] are; its ringtone is the phone's own, to be changed in Android's settings. */
    fun channel(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL, context.getString(INCOMING), NotificationManager.IMPORTANCE_HIGH).apply {
                setSound(
                    Settings.System.DEFAULT_RINGTONE_URI,
                    AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build(),
                )
                enableVibration(true)
                vibrationPattern = longArrayOf(0, 1_000, 1_000)
            },
        )
    }

    private const val FLAGS = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
}
