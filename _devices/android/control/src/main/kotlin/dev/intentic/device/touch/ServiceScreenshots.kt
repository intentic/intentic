package dev.intentic.device.touch

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.hardware.HardwareBuffer
import android.os.SystemClock
import android.view.Display
import androidx.annotation.RequiresApi
import dev.intentic.device.platform.Sealed
import dev.intentic.device.tools.ToolFailed
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The touch service's own screenshots, which Android gives only so often: one that comes too soon after the last fails. Both
 * who take them, the agent's screenshot and a person watching live, take turns here, and neither gets one while this app shows
 * a recovery key ([Sealed]).
 */
@RequiresApi(30)
object ServiceScreenshots {
    /** One picture, still in the screen's own memory: closed by whoever took it, once drawn. */
    class Taken(val picture: Bitmap, private val buffer: HardwareBuffer) : AutoCloseable {
        override fun close() {
            picture.recycle()
            buffer.close()
        }
    }

    /** [taken], or the [code] Android refused it with (`AccessibilityService.ERROR_TAKE_SCREENSHOT_*`). */
    class Outcome(val taken: Taken?, val code: Int = 0)

    private val executor = Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "intentic-screenshot").apply { isDaemon = true } }
    private var last = 0L

    /** The screen now, once [spacing] milliseconds have passed since the last one. */
    @Synchronized
    fun take(service: AccessibilityService, spacing: Long): Outcome {
        val wait = last + spacing - SystemClock.uptimeMillis()
        if (wait > 0) {
            Thread.sleep(wait)
        }
        last = SystemClock.uptimeMillis()
        // After the wait, so whoever takes them in a loop (ServiceStills) still waits its turn between two refusals.
        if (Sealed.onScreen) {
            return Outcome(null, SEALED)
        }
        val done = CountDownLatch(1)
        var outcome: Outcome? = null
        service.takeScreenshot(
            Display.DEFAULT_DISPLAY,
            executor,
            object : AccessibilityService.TakeScreenshotCallback {
                override fun onSuccess(screenshot: AccessibilityService.ScreenshotResult) {
                    val buffer = screenshot.hardwareBuffer
                    val picture = Bitmap.wrapHardwareBuffer(buffer, screenshot.colorSpace)
                    if (picture == null) buffer.close()
                    outcome = Outcome(picture?.let { Taken(it, buffer) }, if (picture == null) INTERNAL else 0)
                    done.countDown()
                }

                override fun onFailure(errorCode: Int) {
                    outcome = Outcome(null, errorCode)
                    done.countDown()
                }
            },
        )
        if (!done.await(WAIT_MS, TimeUnit.MILLISECONDS)) {
            throw ToolFailed("The phone did not answer the screenshot in time. Try again.")
        }
        return outcome!!
    }

    private const val WAIT_MS = 6_000L

    const val INTERNAL = 1
    const val NO_ACCESS = 2
    const val TOO_SOON = 3

    /** Refused here, not by Android: this app has a recovery key on screen. */
    const val SEALED = -1
}
