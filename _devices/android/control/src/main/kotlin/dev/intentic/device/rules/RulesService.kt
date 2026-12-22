package dev.intentic.device.rules

import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.content.ContextCompat

/**
 * "Managed by Ada", for as long as that is so. A foreground service, because it does two jobs at once: its notice is how the
 * phone's user always sees that somebody else sets its rules, and it keeps the process that opens and closes apps on time
 * from being ended while nobody is looking at it. A phone nobody manages never runs it.
 */
class RulesService : Service() {
    override fun onCreate() {
        super.onCreate()
        running = this
    }

    override fun onDestroy() {
        running = null
        super.onDestroy()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val manager = managedBy()
        if (manager == null) {
            // Android insists that what was started for the foreground shows a notice, even one that is about to go.
            foreground("nobody")
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
            return START_NOT_STICKY
        }
        foreground(manager)
        return START_STICKY
    }

    override fun onBind(intent: Intent?): IBinder? = null

    private fun managedBy(): String? = RulesRuntime.keeper.view().let { view -> view.manager.takeIf { view.management == Management.ACCEPTED } }

    private fun foreground(manager: String) {
        val notice = RulesRuntime.notifier.managed(manager)
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(RulesNotifier.ID_MANAGED, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(RulesNotifier.ID_MANAGED, notice)
        }
    }

    companion object {
        @Volatile
        private var running: RulesService? = null

        /** Shows who manages this phone, or that nobody does any more (null). */
        fun show(context: Context, manager: String?) {
            val service = Intent(context, RulesService::class.java)
            if (manager == null) {
                // Only one that runs. A start still on its way finds nobody managing the phone and stops itself: Android ends an
                // app that takes back a foreground service it asked for.
                running?.stopSelf()
                RulesRuntime.notifier.cancelManaged()
                return
            }
            try {
                ContextCompat.startForegroundService(context, service)
            } catch (refused: RuntimeException) {
                // Android lets a device's owner start it any time, and any other app only while it is in use. The notice is
                // owed to the person either way; the service follows when the app is next opened.
                RulesRuntime.notifier.showManaged(RulesRuntime.notifier.managed(manager))
            }
        }
    }
}
