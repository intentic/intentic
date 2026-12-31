package dev.intentic.app.call

import android.annotation.SuppressLint
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import dev.intentic.app.web.WebHost

/**
 * The call the page is in (2026-12-27). The page holds it: its connection, its microphone, its camera. The app keeps what
 * a page cannot: the page awake with no screen showing it ([WebHost.calling]), the process and its microphone with the
 * phone dark ([CallService]), and the sound where a call's belongs ([CallSound]). All of it stands from the page's word
 * that a call began to its word that it ended, or to the page itself going: loaded again, signed out, or dead. Main thread.
 */
@SuppressLint("StaticFieldLeak") // Holds the application context, never an activity.
object OnCall {
    data class Call(val name: String, val video: Boolean, val since: Long)

    /** Past a press of Hang up the page answers with, a slow phone's included. */
    private const val HANG_UP_MS = 5_000L

    private val main = Handler(Looper.getMainLooper())
    private val unanswered = Runnable(::cutOff)
    private var app: Context? = null
    private var sound: CallSound? = null

    var call: Call? = null
        private set(value) {
            field = value
            watchers.toList().forEach { it() }
        }
    private val watchers = LinkedHashSet<() -> Unit>()

    /** Calls [changed] as a call begins, changes or ends, until the answer is called. */
    fun observe(changed: () -> Unit): () -> Unit {
        watchers.add(changed)
        return { watchers.remove(changed) }
    }

    /** A call began, or the one going on is another kind now, or named. */
    fun began(context: Context, name: String, video: Boolean) {
        val was = call
        if (was?.name == name && was.video == video) return
        val app = context.applicationContext.also { this.app = it }
        call = Call(name, video, was?.since ?: System.currentTimeMillis())
        // Answered, whichever way: this phone rings for nobody else while it is on.
        if (was == null) Ringing.stopAll(app)
        val sound = sound ?: CallSound(app).also { sound = it }
        sound.route(video)
        WebHost.calling(true, video)
        CallService.sync(app)
    }

    /** The microphone or the camera was let to the app after the call began: what its service is there for counts it now. */
    fun allowed() {
        if (call != null) app?.let(CallService::sync)
    }

    /** Hang up, pressed outside the page: the page ends its call and says so. */
    fun hangUp() {
        if (call == null) return
        main.removeCallbacks(unanswered)
        main.postDelayed(unanswered, HANG_UP_MS)
        WebHost.hangUp { heard -> if (!heard && call != null) cutOff() }
    }

    fun over() {
        if (call == null) return
        call = null
        main.removeCallbacks(unanswered)
        sound?.close()
        sound = null
        WebHost.calling(false, false)
        app?.let(CallService::sync)
    }

    // The page did not hang up: it is loaded again, which ends its call for it. Its microphone must not stay open.
    private fun cutOff() {
        main.removeCallbacks(unanswered)
        Log.w("IntenticCall", "the page did not hang up; loading it again")
        over()
        WebHost.again()
    }
}
