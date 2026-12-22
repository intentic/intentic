package dev.intentic.device.rules

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * What starts the rules again when nothing else would: the phone restarted, this app was updated, somebody changed the clock
 * or the time zone, or a moment came that a rule had been waiting for. Any of them starts this process, which holds the
 * rules as it starts; this only makes it look once more.
 */
class RulesReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // The rules' own thread does the work; the broadcast is held open so the phone does not sleep before it has.
        val work = goAsync()
        RulesRuntime.look()
        RulesRuntime.onWorker {
            try {
                RulesRuntime.checkIn()
            } finally {
                work.finish()
            }
        }
    }

    companion object {
        const val ACTION_LOOK = "dev.intentic.device.RULES_LOOK"
        const val ACTION_NOTICE_GONE = "dev.intentic.device.RULES_NOTICE_GONE"
    }
}
