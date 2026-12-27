package dev.intentic.device.platform

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.core.app.NotificationCompat
import dev.intentic.device.DeviceHost
import dev.intentic.device.Graph
import dev.intentic.device.R
import dev.intentic.device.link.ControlReceiver
import dev.intentic.device.link.LinkState
import dev.intentic.device.store.AccessRequest
import dev.intentic.device.store.AppMode
import dev.intentic.device.ui.MainActivity
import java.util.concurrent.atomic.AtomicInteger

/**
 * Every notification the app posts. Three kinds matter to the owner's consent: the persistent one while the agent is
 * connected (with a Pause action), the one that asks to share the screen, and the ones that ask to open something or
 * to allow an app. Each of the asking ones is the only way its action happens: Android does not let a background
 * service start an activity, and nothing is shared, opened or allowed until the owner taps.
 */
class Notifier(private val context: Context, private val watch: Boolean = false, private val wear: DeviceHost.Wear? = null) {
    private val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    private val openCounter = AtomicInteger(0)

    /** Whose question the one about sharing the screen is, while it waits. */
    @Volatile
    private var askedForPerson = false

    fun createChannels() {
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_LINK, context.getString(R.string.device_channel_link), NotificationManager.IMPORTANCE_LOW).apply {
                description = context.getString(R.string.device_channel_link_hint)
                setShowBadge(false)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ASKS, context.getString(R.string.device_channel_asks), NotificationManager.IMPORTANCE_HIGH).apply {
                description = context.getString(R.string.device_channel_asks_hint)
            },
        )
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_SCREEN, context.getString(R.string.device_channel_screen), NotificationManager.IMPORTANCE_LOW).apply {
                description = context.getString(R.string.device_channel_screen_hint)
                setShowBadge(false)
            },
        )
    }

    /**
     * Whether the person can see the persistent "connected" notice: notifications are allowed for the app (Android 13 asks)
     * and its channel is not switched off. The agent is refused while this is false, so it is never connected unseen.
     */
    fun noticeVisible(): Boolean = visible(CHANNEL_LINK)

    /** The same of the notice that somebody watches the screen: nobody does unseen either. */
    fun screenNoticeVisible(): Boolean = visible(CHANNEL_SCREEN)

    private fun visible(channelId: String): Boolean {
        if (!manager.areNotificationsEnabled()) {
            return false
        }
        val channel = manager.getNotificationChannel(channelId)
        return channel == null || channel.importance != NotificationManager.IMPORTANCE_NONE
    }

    /** [managedBy] is who manages the phone: then stopping the agent is theirs, and no Pause is offered. */
    fun link(state: LinkState, paused: Boolean, sandbox: String?, managedBy: String?): Notification {
        val title = context.getString(
            when {
                paused -> R.string.device_link_paused
                state == LinkState.CONNECTED -> R.string.device_link_connected
                state == LinkState.WAITING -> R.string.device_link_waiting
                else -> R.string.device_link_connecting
            },
        )
        val text = when {
            paused -> context.getString(R.string.device_link_paused_text)
            managedBy != null -> context.getString(R.string.device_link_managed_text, managedBy)
            else -> sandbox
        }
        val builder = NotificationCompat.Builder(context, CHANNEL_LINK)
            .setSmallIcon(R.drawable.device_stat_agent)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openApp())
        if (managedBy != null) {
            // Nothing to pause: see above.
        } else if (paused) {
            // Resuming hands the agent the phone again, so it takes an unlocked phone; pausing never does.
            builder.addAction(NotificationCompat.Action.Builder(0, context.getString(R.string.device_resume), control(ControlReceiver.ACTION_RESUME)).setAuthenticationRequired(true).build())
        } else {
            builder.addAction(NotificationCompat.Action.Builder(0, context.getString(R.string.device_pause), control(ControlReceiver.ACTION_PAUSE)).build())
        }
        if (watch) {
            // A watch shows an ongoing notification only in its list; an ongoing activity also puts the agent's icon on the
            // watch face and in the launcher's Recents, one tap from the app and its Pause button.
            wear?.ongoing(context, ID_LINK, builder, title, openApp())
        }
        return builder.build()
    }

    /** This screen is being shown: to a person in the sandbox's editor when [watched], else to the agent. */
    fun screen(watched: Boolean): Notification =
        NotificationCompat.Builder(context, CHANNEL_SCREEN)
            .setSmallIcon(R.drawable.device_stat_agent)
            .setContentTitle(context.getString(if (watched) R.string.device_watched else R.string.device_sharing))
            .setContentText(context.getString(if (watched) R.string.device_watched_text else R.string.device_sharing_text))
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openApp())
            .addAction(0, context.getString(R.string.device_stop_sharing), control(ControlReceiver.ACTION_STOP_SCREEN))
            .build()

    /** Puts [screen] up, says it anew, or takes it down. While Android shares the screen the same notice is its service's own. */
    fun screenShown(sharing: Boolean, watched: Boolean) {
        if (sharing || watched) {
            manager.notify(ID_SCREEN, screen(watched))
        } else {
            manager.cancel(ID_SCREEN)
        }
        if (askedForPerson && (sharing || !watched)) {
            askedForPerson = false
            manager.cancel(ID_SCREEN_ASK)
        }
    }

    /** Asks for the screen, for the agent or [forPerson]: the tap opens the activity that shows Android's own consent dialog. */
    fun askToShareScreen(forPerson: Boolean = false) {
        val tap = PendingIntent.getActivity(
            context, 0,
            Intent(context, ScreenConsentActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        askedForPerson = forPerson
        manager.notify(
            ID_SCREEN_ASK,
            ask(context.getString(if (forPerson) R.string.device_ask_watch else R.string.device_ask_screen), context.getString(R.string.device_ask_screen_text))
                .setContentIntent(tap).setTimeoutAfter(FIVE_MINUTES).build(),
        )
    }

    /** "Your agent wants to open <x>": the tap starts [what], which only a tap on a notification may do from the background. */
    fun askToOpen(label: String, what: Intent) {
        val code = openCounter.getAndIncrement() % MAX_OPEN
        val tap = PendingIntent.getActivity(context, ID_OPEN + code, what.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        manager.notify(
            ID_OPEN + code,
            ask(context.getString(R.string.device_ask_open, label), context.getString(R.string.device_ask_open_text)).setContentIntent(tap).setTimeoutAfter(TEN_MINUTES).build(),
        )
    }

    /** Allow and Deny for an app the agent asked to use; neither happens without the owner's tap, on an unlocked phone. */
    fun askAccess(request: AccessRequest) {
        val title = context.getString(if (request.mode == AppMode.READ) R.string.device_asks_look else R.string.device_asks_act, request.label)
        val reason = request.reason.ifBlank { context.getString(R.string.device_no_reason) }
        val builder = ask(title, reason)
            .setStyle(NotificationCompat.BigTextStyle().bigText(reason))
            .setContentIntent(openApp())
            .setTimeoutAfter(DAY)
            .addAction(NotificationCompat.Action.Builder(0, context.getString(R.string.device_allow), accessIntent(AccessReceiver.ACTION_ALLOW, request)).setAuthenticationRequired(true).build())
            .addAction(NotificationCompat.Action.Builder(0, context.getString(R.string.device_deny), accessIntent(AccessReceiver.ACTION_DENY, request)).build())
        manager.notify(accessId(request.pkg, request.mode), builder.build())
    }

    /**
     * A question for the person with Allow and Deny, shown heads-up. [allow] and [deny] are explicit broadcasts to whoever
     * handles the answer; Allow takes an unlocked phone. No answer within [timeoutMs] and the notification goes away.
     */
    fun prompt(id: Int, title: String, text: String, allow: Intent, deny: Intent, timeoutMs: Long) {
        fun broadcast(code: Int, intent: Intent): PendingIntent = PendingIntent.getBroadcast(context, code, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        manager.notify(
            id,
            ask(title, text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setContentIntent(openApp())
                .setTimeoutAfter(timeoutMs)
                .addAction(NotificationCompat.Action.Builder(0, context.getString(R.string.device_allow), broadcast(id * 2, allow)).setAuthenticationRequired(true).build())
                .addAction(NotificationCompat.Action.Builder(0, context.getString(R.string.device_deny), broadcast(id * 2 + 1, deny)).build())
                .build(),
        )
    }

    fun cancel(id: Int) {
        manager.cancel(id)
    }

    fun cancelAccess(pkg: String, mode: AppMode) {
        manager.cancel(accessId(pkg, mode))
    }

    fun cancelAsks() {
        manager.cancel(ID_SCREEN_ASK)
        for (index in 0 until MAX_OPEN) {
            manager.cancel(ID_OPEN + index)
        }
    }

    private fun ask(title: String, text: String): NotificationCompat.Builder =
        NotificationCompat.Builder(context, CHANNEL_ASKS)
            .setSmallIcon(R.drawable.device_stat_agent)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_RECOMMENDATION)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)

    private fun openApp(): PendingIntent =
        PendingIntent.getActivity(context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)

    private fun control(action: String): PendingIntent =
        PendingIntent.getBroadcast(context, 0, Intent(context, ControlReceiver::class.java).setAction(action), PendingIntent.FLAG_IMMUTABLE)

    // The data URI makes each app's Allow and Deny a different PendingIntent: Intent equality ignores extras.
    private fun accessIntent(action: String, request: AccessRequest): PendingIntent {
        val intent = Intent(context, AccessReceiver::class.java).setAction(action)
            .setData(Uri.parse("intentic-access://$action/${request.pkg}/${request.mode.key}"))
            .putExtra(AccessReceiver.EXTRA_PACKAGE, request.pkg)
            .putExtra(AccessReceiver.EXTRA_MODE, request.mode.key)
        return PendingIntent.getBroadcast(context, 0, intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }

    private fun accessId(pkg: String, mode: AppMode): Int = ID_ACCESS + Math.floorMod("$pkg/${mode.key}".hashCode(), MAX_ACCESS)

    companion object {
        const val CHANNEL_LINK = "link"
        const val CHANNEL_ASKS = "asks"
        const val CHANNEL_SCREEN = "screen"
        const val ID_LINK = 1
        const val ID_SCREEN = 2
        const val ID_SCREEN_ASK = 4
        private const val ID_OPEN = 100
        private const val MAX_OPEN = 50
        private const val ID_ACCESS = 200
        private const val MAX_ACCESS = 100
        private const val FIVE_MINUTES = 5 * 60_000L
        private const val TEN_MINUTES = 10 * 60_000L
        private const val DAY = 24 * 60 * 60_000L
    }
}
