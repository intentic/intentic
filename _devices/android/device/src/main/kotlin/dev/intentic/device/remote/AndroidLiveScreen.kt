package dev.intentic.device.remote

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.display.DisplayManager
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.os.SystemClock
import android.view.Surface
import dev.intentic.device.platform.ScreenMetrics
import dev.intentic.device.platform.ScreenSession
import java.io.IOException

/** The whole screen drawn again and again on a surface, by a build that needs nobody's approval for it. */
interface Stills {
    /** Whether it can now. */
    fun ready(): Boolean

    /** Draws on [surface], [width] by [height], as often as Android allows, until closed. */
    fun draw(surface: Surface, width: Int, height: Int): AutoCloseable

    object None : Stills {
        override fun ready(): Boolean = false

        override fun draw(surface: Surface, width: Int, height: Int): AutoCloseable = AutoCloseable {}
    }
}

/**
 * The phone's screen, encoded for whoever watches. It is drawn from the screen-sharing session the person approved, which
 * is live, or else from [stills], a few pictures a second that need no approval; with neither, the person at the phone is
 * asked. Everything happens on one thread of its own, and the encoder runs only while somebody watches.
 */
class AndroidLiveScreen(
    private val context: Context,
    private val sharing: ScreenSession,
    private val stills: Stills,
    /** Puts Android's question to the person at the phone, who taps it open. */
    private val askToShare: () -> Unit,
    private val note: (String) -> Unit,
) : LiveScreen {
    /** What is drawn now, and how: anything about it changing takes a new encoder. */
    private data class Plan(val live: Boolean, val codec: ScreenCodec, val width: Int, val height: Int, val phoneWidth: Int)

    private inner class Drawing(val plan: Plan, val encoder: ScreenEncoder) {
        var stills: AutoCloseable? = null
        var codec: String? = null
        var lastPicture = 0L

        fun close() {
            if (plan.live) sharing.takeBack() else stills?.close()
            encoder.close()
        }
    }

    private val worker = Handler(HandlerThread("intentic-live").also { it.start() }.looper)
    private val displays = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    private val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    private val pace = Pace(SystemClock::elapsedRealtime)
    private var audience: Audience? = null
    private var drawing: Drawing? = null
    private var box = PictureSize.UNASKED
    private var codec = ScreenCodec.H264
    private var longest = 0
    private var standby: Standby? = null

    @Volatile
    private var rate = 0

    @Volatile
    private var cachedExtent: Extent? = null

    /** The screen's size kept fresh by the display listener while watching; null when idle. */
    fun currentExtent(): Extent? = cachedExtent

    private val turned = object : DisplayManager.DisplayListener {
        override fun onDisplayAdded(displayId: Int) = Unit

        override fun onDisplayRemoved(displayId: Int) = Unit

        override fun onDisplayChanged(displayId: Int) = refresh()
    }

    private val switched = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = refresh()
    }

    override fun start(to: Audience) {
        worker.post {
            audience = to
            displays.registerDisplayListener(turned, worker)
            context.registerReceiver(switched, IntentFilter(Intent.ACTION_SCREEN_ON).apply { addAction(Intent.ACTION_SCREEN_OFF) }, null, worker)
            refresh()
        }
    }

    override fun stop() {
        worker.post {
            worker.removeCallbacksAndMessages(LATER)
            displays.unregisterDisplayListener(turned)
            context.unregisterReceiver(switched)
            audience = null
            standby = null
            cachedExtent = null
            close()
        }
    }

    override fun fit(box: Box) {
        worker.removeCallbacksAndMessages(LATER)
        // A window being dragged larger asks at every step; the pictures follow once it rests.
        worker.postAtTime({
            this.box = box
            refresh()
        }, LATER, SystemClock.uptimeMillis() + REST_MS)
    }

    override fun withoutH264(asked: Boolean) {
        worker.post {
            val wanted = if (asked) ScreenCodec.VP9 else ScreenCodec.H264
            if (wanted != codec) {
                codec = wanted
                // What the other encoder refused says nothing of this one.
                longest = 0
                refresh()
            }
        }
    }

    override fun keyframe() {
        worker.post {
            val now = drawing ?: return@post
            now.encoder.keyframe()
            // A screen that does not change gives the encoder nothing to make one of, so it is drawn once more.
            if (now.plan.live && SystemClock.uptimeMillis() - now.lastPicture > STILL_MS) {
                sharing.lend(now.encoder.surface, now.plan.width, now.plan.height)
            }
        }
    }

    override fun slower() {
        worker.post { if (pace.fellBehind()) aim() }
    }

    override fun rate(): Int = rate

    /** What there is to draw may have changed: the sharing approved or ended, the touch service on or off, the screen. */
    fun changed() {
        worker.post { refresh() }
    }

    private fun refresh() {
        val to = audience ?: return
        val live = sharing.isActive()
        if (!power.isInteractive) {
            return rest(to, Standby.SCREEN_OFF)
        }
        if (!live && !stills.ready()) {
            return rest(to, Standby.APPROVAL)
        }
        standby = null
        val phone = ScreenMetrics.size(context).let { Extent(it.width, it.height) }
        cachedExtent = phone
        while (longest < PictureSize.LONGEST.size) {
            val size = PictureSize.of(phone, box, PictureSize.LONGEST[longest])
            val plan = Plan(live, codec, size.width, size.height, phone.width)
            if (plan == drawing?.plan) {
                return
            }
            close()
            try {
                draw(plan, size)
                return
            } catch (refused: IOException) {
                note("The phone's $codec encoder refused a picture of ${size.width} by ${size.height}")
                longest += 1
            }
        }
    }

    private fun draw(plan: Plan, size: Extent) {
        pace.sized(size)
        rate = pace.rate
        lateinit var mine: Drawing
        val encoder = ScreenEncoder(plan.codec, plan.width, plan.height, rate, worker, object : ScreenEncoder.Listener {
            override fun began(codec: String) {
                mine.codec = codec
                val perPoint = context.resources.displayMetrics.density * plan.width / plan.phoneWidth
                audience?.shape(Shape(plan.width, plan.height, perPoint.toDouble(), codec, stills = !plan.live))
            }

            override fun encoded(picture: Picture) {
                mine.lastPicture = SystemClock.uptimeMillis()
                audience?.picture(picture)
                if (pace.keptUp()) aim()
            }

            override fun broke(why: Exception) {
                note("The phone's encoder stopped: ${why.message}")
                if (drawing === mine) {
                    close()
                    worker.postAtTime({ refresh() }, LATER, SystemClock.uptimeMillis() + RETRY_MS)
                }
            }
        })
        mine = Drawing(plan, encoder)
        drawing = mine
        if (plan.live) {
            // It may have ended between the look and this, which it says, and then this is drawn from what there is.
            sharing.lend(encoder.surface, plan.width, plan.height)
        } else {
            mine.stills = stills.draw(encoder.surface, plan.width, plan.height)
        }
    }

    private fun aim() {
        rate = pace.rate
        drawing?.encoder?.aimFor(rate)
    }

    private fun rest(to: Audience, why: Standby) {
        close()
        if (standby != why) {
            standby = why
            to.standby(why)
            if (why == Standby.APPROVAL) {
                askToShare()
            }
        }
    }

    private fun close() {
        drawing?.close()
        drawing = null
    }

    private companion object {
        const val REST_MS = 250L
        const val RETRY_MS = 1_000L
        const val STILL_MS = 150L
        val LATER = Any()
    }
}
