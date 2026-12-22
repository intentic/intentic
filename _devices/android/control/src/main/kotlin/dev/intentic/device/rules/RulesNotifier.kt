package dev.intentic.device.rules

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import dev.intentic.device.R

/** What the rules say outside this app: who manages the phone, who asks to, what changed, and reminders. */
class RulesNotifier(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)

    init {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_MANAGED, "Who manages this phone", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Shown for as long as somebody else sets this phone's rules. Tap it for every rule and everything reported."
                setShowBadge(false)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_RULES, "Rules on this phone", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Apps that close for a while, reminders you or your manager set, changes to the rules, and requests to manage this phone."
            },
        )
    }

    /** Whether what this app says would be seen at all. */
    fun visible(): Boolean = manager.areNotificationsEnabled() && manager.getNotificationChannel(CHANNEL_RULES)?.importance != NotificationManager.IMPORTANCE_NONE

    fun managed(by: String): Notification =
        base(CHANNEL_MANAGED, "Managed by $by", "Tap to see every rule, what is reported, and how this phone is released.")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            // Android lets a person swipe this away; it comes straight back, so who manages the phone is always on show.
            .setDeleteIntent(PendingIntent.getBroadcast(context, 0, Intent(context, RulesReceiver::class.java).setAction(RulesReceiver.ACTION_NOTICE_GONE), PendingIntent.FLAG_IMMUTABLE))
            .build()

    fun askManaged(by: String?) {
        if (by == null) {
            manager.cancel(ID_ASK)
            return
        }
        manager.notify(ID_ASK, base(CHANNEL_RULES, "$by asks to manage this phone", "Tap to read what that means. Nothing changes until you accept.").setOngoing(true).build())
    }

    fun tell(title: String, text: String) = manager.notify(ID_CHANGED, base(CHANNEL_RULES, title, text).setAutoCancel(true).build())

    fun remind(title: String, text: String) = manager.notify(ID_REMINDER, base(CHANNEL_RULES, title, text).setAutoCancel(true).setCategory(NotificationCompat.CATEGORY_REMINDER).build())

    /** Apps close for a while, or no longer do. The button offers what to do instead. */
    fun announce(id: String, title: String, text: String, instead: Instead?, forMs: Long, quiet: Boolean) {
        val builder = base(CHANNEL_RULES, title, text).setAutoCancel(true).setTimeoutAfter(forMs).setSilent(quiet)
        instead?.let { offer ->
            RulesScreens.opening(context, offer)?.let { open ->
                builder.addAction(0, offer.label, PendingIntent.getActivity(context, id.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            }
        }
        manager.notify(id, ID_CLOSURE, builder.build())
    }

    fun cancelAnnounced() = manager.activeNotifications.filter { it.id == ID_CLOSURE }.forEach { manager.cancel(it.tag, it.id) }

    fun showManaged(notification: Notification) = manager.notify(ID_MANAGED, notification)

    fun cancelManaged() = manager.cancel(ID_MANAGED)

    private fun base(channel: String, title: String, text: String): NotificationCompat.Builder =
        NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.device_stat_agent)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(if (channel == CHANNEL_RULES) NotificationCompat.PRIORITY_HIGH else NotificationCompat.PRIORITY_LOW)
            .setContentIntent(PendingIntent.getActivity(context, 0, Intent(context, RulesActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE))

    companion object {
        const val CHANNEL_MANAGED = "managed"
        const val CHANNEL_RULES = "rules"
        const val ID_MANAGED = 20
        private const val ID_ASK = 21
        private const val ID_CHANGED = 22
        private const val ID_REMINDER = 23
        private const val ID_CLOSURE = 24
    }
}
