package dev.intentic.device.remote

import android.accessibilityservice.AccessibilityService
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.view.Surface
import androidx.annotation.RequiresApi
import dev.intentic.device.tools.ToolFailed
import dev.intentic.device.touch.ServiceScreenshots
import dev.intentic.device.touch.TouchService
import kotlin.concurrent.thread

/**
 * The screen through the touch service's screenshots, on Android 11 and later: about three a second (one on Android 11),
 * with no question on the phone, since the person there already trusted the service with the screen. What it shows at once,
 * until somebody approves Android's own sharing, which is live.
 */
object ServiceStills : Stills {
    override fun ready(): Boolean = Build.VERSION.SDK_INT >= 30 && TouchService.instance != null

    override fun draw(surface: Surface, width: Int, height: Int): AutoCloseable {
        val service = TouchService.instance
        if (Build.VERSION.SDK_INT < 30 || service == null) {
            return AutoCloseable {}
        }
        return Drawer(service, surface, RectF(0f, 0f, width.toFloat(), height.toFloat()))
    }

    @RequiresApi(30)
    private class Drawer(private val service: AccessibilityService, private val surface: Surface, private val whole: RectF) : AutoCloseable {
        @Volatile
        private var closed = false
        private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
        private val worker = thread(name = "intentic-stills", isDaemon = true, block = ::run)

        // The surface is the encoder's, which goes as this returns: whatever is being drawn is finished first.
        override fun close() {
            closed = true
            worker.interrupt()
            worker.join(FINISH_MS)
        }

        private fun run() {
            var spacing = if (Build.VERSION.SDK_INT >= 31) SOONEST_MS else SOONEST_R_MS
            try {
                while (!closed) {
                    val outcome = ServiceScreenshots.take(service, spacing)
                    val taken = outcome.taken
                    if (taken != null) {
                        taken.use(::show)
                    } else if (outcome.code == ServiceScreenshots.TOO_SOON) {
                        // This Android wants them further apart than the ones known here.
                        spacing += 50
                    } else if (outcome.code == ServiceScreenshots.SEALED) {
                        // A recovery key is up: dark, rather than the last screen before it standing still.
                        blank()
                    }
                }
            } catch (ignored: InterruptedException) {
                // Closed while it waited for its turn.
            } catch (ignored: ToolFailed) {
                // The service went while it was asked, which the phone says to whoever draws the screen.
            }
        }

        private fun blank() {
            if (closed || !surface.isValid) {
                return
            }
            val canvas = surface.lockHardwareCanvas()
            try {
                canvas.drawColor(Color.BLACK)
            } finally {
                surface.unlockCanvasAndPost(canvas)
            }
        }

        private fun show(taken: ServiceScreenshots.Taken) {
            if (closed || !surface.isValid) {
                return
            }
            val canvas = surface.lockHardwareCanvas()
            try {
                canvas.drawBitmap(taken.picture, null, whole, paint)
            } finally {
                surface.unlockCanvasAndPost(canvas)
            }
        }
    }

    // What Android enforces between two screenshots of one service, and a little: 333 ms, and a second on Android 11.
    private const val SOONEST_MS = 340L
    private const val SOONEST_R_MS = 1_010L
    private const val FINISH_MS = 500L
}
