package dev.intentic.device.remote

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.accessibilityservice.GestureDescription.StrokeDescription
import android.graphics.Path
import android.os.Handler
import dev.intentic.device.touch.TouchService

/** [Strokes] through the touch service: a stroke that Android is told will continue, and then continues. Answers on [worker]. */
class ServiceStrokes(private val worker: Handler) : Strokes {
    private var down: StrokeDescription? = null

    override fun draw(stretch: Stretch, done: (finished: Boolean) -> Unit) {
        val path = Path().apply {
            moveTo(stretch.from.x.toFloat(), stretch.from.y.toFloat())
            if (stretch.to != stretch.from) {
                lineTo(stretch.to.x.toFloat(), stretch.to.y.toFloat())
            }
        }
        val before = down
        val stroke = if (stretch.first || before == null) StrokeDescription(path, 0, stretch.ms, !stretch.last) else before.continueStroke(path, 0, stretch.ms, !stretch.last)
        down = stroke.takeUnless { stretch.last }
        val taken = TouchService.instance?.dispatchGesture(
            GestureDescription.Builder().addStroke(stroke).build(),
            object : AccessibilityService.GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription) = done(true)

                // A finger on the phone itself, or the screen turning off, ends the gesture.
                override fun onCancelled(gestureDescription: GestureDescription) = done(false)
            },
            worker,
        )
        if (taken != true) {
            worker.post { done(false) }
        }
    }
}
