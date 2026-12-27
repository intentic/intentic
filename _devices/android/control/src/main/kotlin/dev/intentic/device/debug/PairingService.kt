package dev.intentic.device.debug

import android.app.Notification
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.RemoteInput
import androidx.core.content.ContextCompat
import dev.intentic.device.Graph
import dev.intentic.device.R
import dev.intentic.device.adb.AdbFinder
import dev.intentic.device.adb.WrongPairingCode
import dev.intentic.device.platform.Notifier
import java.io.Closeable
import java.util.concurrent.Executors

/**
 * Takes the pairing code while Android's own settings show it. Leaving that screen ends the code, so it is typed into a
 * notification: this waits for the code's dialog to open, asks, and pairs. A foreground service, since Android freezes an app
 * that is behind another one within seconds; it runs from the person's press until the phone is paired, they swipe it away,
 * or [GIVE_UP_MS] pass.
 */
class PairingService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private var search: Closeable? = null

    /** The dialog's own port, new each time it opens. */
    @Volatile
    private var port: Int? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val code = intent?.let(RemoteInput::getResultsFromIntent)?.getCharSequence(CODE)?.filter(Char::isDigit)?.toString()
        when {
            intent?.action == STOP -> stopSelf()
            code != null -> pair(code)
            else -> begin()
        }
        return START_NOT_STICKY
    }

    private fun begin() {
        // Android ends an app whose foreground notice names a channel that is not there yet, and nothing before this needs one.
        Graph.notifier.createChannels()
        val notice = waiting(getString(R.string.device_debug_waiting)).build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(ID, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(ID, notice)
        }
        main.removeCallbacksAndMessages(null)
        main.postDelayed({ stopSelf() }, GIVE_UP_MS)
        search?.close()
        search = AdbFinder(this).watch(AdbFinder.PAIRING, null) { found ->
            port = found
            main.post { show(asking(getString(R.string.device_debug_code))) }
        }
    }

    private fun pair(code: String) {
        // Started by the notification alone, after the app was ended: look for the dialog again.
        val at = port ?: return begin()
        show(notice(getString(R.string.device_debug_pairing), null))
        worker.execute {
            val paired = runCatching { DebugRuntime.wireless.pair(at, code) }
            main.post {
                paired.onSuccess {
                    Graph.log.event("The owner let the agent install and debug apps")
                    Graph.changes.fire()
                    stopForeground(STOP_FOREGROUND_DETACH)
                    show(
                        notice(getString(R.string.device_debug_done), null).setSilent(false).setOnlyAlertOnce(false).setOngoing(false).setAutoCancel(true).setTimeoutAfter(DONE_SHOWN_MS)
                            .setContentIntent(PendingIntent.getActivity(this, 3, Intent(this, Graph.home()), PendingIntent.FLAG_IMMUTABLE)),
                    )
                    stopSelf()
                }.onFailure { error ->
                    Log.w("IntenticDebug", "pairing with wireless debugging failed", error)
                    // Android keeps the same code open after a wrong one; anything else means its window went.
                    show(if (error is WrongPairingCode) asking(getString(R.string.device_debug_wrong)) else waiting(getString(R.string.device_debug_failed)))
                }
            }
        }
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        search?.close()
        worker.shutdown()
        super.onDestroy()
    }

    private fun show(notice: NotificationCompat.Builder) {
        try {
            NotificationManagerCompat.from(this).notify(ID, notice.build())
        } catch (refused: SecurityException) {
            // Notifications are off for this app, which its own screen says first: the agent is refused altogether then.
        }
    }

    private fun waiting(title: String): NotificationCompat.Builder = notice(title, getString(R.string.device_debug_waiting_text))

    private fun asking(title: String): NotificationCompat.Builder {
        val input = RemoteInput.Builder(CODE).setLabel(getString(R.string.device_debug_code_hint)).build()
        // Mutable, since the system writes what was typed into it; it names this service, so nobody else can be sent it.
        val typed = PendingIntent.getService(this, 1, Intent(this, PairingService::class.java), PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        return notice(title, getString(R.string.device_debug_code_text))
            .setOnlyAlertOnce(false)
            .setSilent(false)
            .addAction(NotificationCompat.Action.Builder(0, getString(R.string.device_debug_code_enter), typed).addRemoteInput(input).build())
    }

    private fun notice(title: String, text: String?): NotificationCompat.Builder =
        NotificationCompat.Builder(this, Notifier.CHANNEL_ASKS)
            .setSmallIcon(R.drawable.device_stat_agent)
            .setContentTitle(title)
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_STATUS)
            // It speaks up when there is a code to type, not over the settings it sends the person to.
            .setSilent(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setDeleteIntent(PendingIntent.getService(this, 2, Intent(this, PairingService::class.java).setAction(STOP), PendingIntent.FLAG_IMMUTABLE))

    companion object {
        private const val STOP = "dev.intentic.device.STOP_PAIRING"
        private const val CODE = "code"
        private const val ID = 5
        private const val GIVE_UP_MS = 10 * 60_000L
        private const val DONE_SHOWN_MS = 60_000L

        fun begin(context: Context) = ContextCompat.startForegroundService(context, Intent(context, PairingService::class.java))
    }
}
