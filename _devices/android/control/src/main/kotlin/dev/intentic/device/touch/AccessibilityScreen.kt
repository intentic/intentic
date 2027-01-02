package dev.intentic.device.touch

import android.accessibilityservice.AccessibilityService
import android.graphics.Bitmap
import android.os.Build
import android.os.PowerManager
import androidx.annotation.RequiresApi
import dev.intentic.device.tools.FrameMath
import dev.intentic.device.tools.ScreenCapture
import dev.intentic.device.tools.ScreenPort
import dev.intentic.device.tools.Shot
import dev.intentic.device.tools.ToolFailed
import java.io.ByteArrayOutputStream

/**
 * Screenshots through the bound touch service on Android 11 and later, which need no prompt (Android's consent dialog is for
 * screen sharing; an accessibility service the person switched on is already trusted with the screen). Otherwise the
 * person-approved screen-sharing session answers, and asks for one when there is none.
 */
class AccessibilityScreen(private val projection: ScreenPort) : ScreenPort {
    override fun capture(): Shot? {
        val service = TouchService.instance
        if (service != null && Build.VERSION.SDK_INT >= ScreenCapture.ACCESSIBILITY_SCREENSHOT_SDK) {
            return take(service)
        }
        return projection.capture()
    }

    override fun askToShare() = projection.askToShare()

    @RequiresApi(30)
    private fun take(service: AccessibilityService): Shot {
        val power = service.getSystemService(PowerManager::class.java)
        if (!power.isInteractive) {
            throw ToolFailed("The phone's screen is off, so there is nothing to show.")
        }
        var attempts = 0
        while (true) {
            attempts += 1
            val outcome = once(service)
            if (outcome.shot != null) {
                return outcome.shot
            }
            if (outcome.code == ServiceScreenshots.TOO_SOON && attempts < 3) {
                Thread.sleep(MIN_INTERVAL_MS)
                continue
            }
            throw ToolFailed(
                when (outcome.code) {
                    ServiceScreenshots.TOO_SOON -> "Android allows a screenshot about once a second; try again in a moment."
                    ServiceScreenshots.NO_ACCESS -> "Android says the touch service may not take screenshots. The person can switch it off and on again in Accessibility settings."
                    ServiceScreenshots.SEALED -> "The Intentic app is showing a recovery key, which no agent may see. Take one once the person has closed it."
                    else -> "Android could not take the screenshot (code ${outcome.code})."
                },
            )
        }
    }

    private class Outcome(val shot: Shot?, val code: Int)

    @RequiresApi(30)
    private fun once(service: AccessibilityService): Outcome {
        val outcome = ServiceScreenshots.take(service, spacing = 0)
        val taken = outcome.taken ?: return Outcome(null, outcome.code)
        val full = taken.use { it.picture.copy(Bitmap.Config.ARGB_8888, false) }
        val shown = FrameMath.fit(full.width, full.height)
        val scaled = if (shown.width == full.width && shown.height == full.height) full else Bitmap.createScaledBitmap(full, shown.width, shown.height, true)
        val out = ByteArrayOutputStream(64 * 1024)
        scaled.compress(Bitmap.CompressFormat.JPEG, JPEG_QUALITY, out)
        val shot = Shot(out.toByteArray(), scaled.width, scaled.height, full.width, full.height)
        if (scaled !== full) scaled.recycle()
        full.recycle()
        return Outcome(shot, 0)
    }

    private companion object {
        const val MIN_INTERVAL_MS = 1_100L
        const val JPEG_QUALITY = 80
    }
}
