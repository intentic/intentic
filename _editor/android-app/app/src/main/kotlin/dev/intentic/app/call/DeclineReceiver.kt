package dev.intentic.app.call

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.util.Log
import dev.intentic.app.core.Calls
import dev.intentic.app.core.CoreStart
import dev.intentic.app.core.Outcome
import dev.intentic.app.core.Request
import dev.intentic.app.core.RequestDeclineCallInner
import dev.intentic.app.push.Answering

/**
 * Decline, pressed on a call's notification or its full screen: this phone is quiet at once, and the sandbox is told, which
 * turns the call away for its caller and stops it ringing everywhere else. One that cannot be told rings on there until it
 * is missed.
 */
class DeclineReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val ring = Ring.of(intent) ?: return
        Ringing.stop(context, ring.tag)
        val pending = goAsync()
        var over = false
        val finish = {
            if (!over) {
                over = true
                pending.finish()
            }
        }
        // Under the ten seconds Android lets a broadcast hold, as a notification's other answers are.
        Handler(Looper.getMainLooper()).postDelayed(finish, Answering.DEADLINE_MS)
        CoreStart.then {
            Calls.send(Request.DeclineCall(RequestDeclineCallInner(sandbox = ring.sandbox, call = ring.id))) { outcome ->
                if (outcome is Outcome.Failed) Log.w("IntenticCall", "a call was not declined: ${outcome.content.message}")
                finish()
            }
        }
    }
}
