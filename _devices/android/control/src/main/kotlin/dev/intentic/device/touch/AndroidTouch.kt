package dev.intentic.device.touch

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.accessibilityservice.GestureDescription.StrokeDescription
import android.content.pm.PackageManager
import android.graphics.Path
import android.os.Build
import android.util.TypedValue
import android.view.ViewConfiguration
import android.view.accessibility.AccessibilityNodeInfo
import dev.intentic.device.platform.ScreenMetrics
import dev.intentic.device.tools.FrameMath
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** [TouchPort] over the bound [TouchService]. Every call finds the service afresh: the person can switch it off between two of them. */
object AndroidTouch : TouchPort {
    private val service: TouchService? get() = TouchService.instance

    override fun bound(): Boolean = service != null

    override fun foreground(): Foreground? {
        val s = service ?: return null
        val pkg = s.rootInActiveWindow?.packageName?.toString() ?: return null
        return Foreground(pkg, labelOf(s.packageManager, pkg))
    }

    override fun root(): UiNode? = service?.rootInActiveWindow?.let(::NodeAdapter)

    override fun screenSize(): FrameMath.Size {
        val s = service ?: throw IllegalStateException("the touch service is off")
        return ScreenMetrics.size(s)
    }

    override fun focusedInput(): UiNode? = service?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let(::NodeAdapter)

    override fun touch(x: Int, y: Int, holdMs: Long): Boolean {
        return dispatch(StrokeDescription(still(x, y), 0, holdMs.coerceAtLeast(1)))
    }

    override fun swipe(fromX: Int, fromY: Int, toX: Int, toY: Int, durationMs: Long): Boolean {
        return dispatch(StrokeDescription(line(fromX, fromY, toX, toY), 0, durationMs.coerceAtLeast(1)))
    }

    override fun navigate(nav: Nav): Boolean {
        val action = when (nav) {
            Nav.BACK -> AccessibilityService.GLOBAL_ACTION_BACK
            Nav.HOME -> AccessibilityService.GLOBAL_ACTION_HOME
            Nav.RECENTS -> AccessibilityService.GLOBAL_ACTION_RECENTS
            Nav.NOTIFICATIONS -> AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS
            Nav.QUICK_SETTINGS -> AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS
        }
        return service?.performGlobalAction(action) ?: false
    }

    override fun doubleTouch(x: Int, y: Int): Boolean =
        dispatch(StrokeDescription(still(x, y), 0, TOUCH_MS), StrokeDescription(still(x, y), TOUCH_MS + BETWEEN_MS, TOUCH_MS))

    // One finger in three parts, each begun where the last one left it: a single stroke moves all the time it is down. The first
    // goes by a pixel, for Android calls a stroke done with its last event, and a finger that is still has none after it came down.
    override fun drag(fromX: Int, fromY: Int, toX: Int, toY: Int, durationMs: Long): Boolean {
        val held = StrokeDescription(line(fromX, fromY, fromX + 1, fromY), 0, PICKS_UP_MS, true)
        if (!dispatch(held)) {
            return false
        }
        val carried = held.continueStroke(line(fromX + 1, fromY, toX, toY), 0, durationMs.coerceAtLeast(1), true)
        return dispatch(carried) && dispatch(carried.continueStroke(still(toX, toY), 0, OVER_IT_MS, false))
    }

    override fun pinchAt(x: Int, y: Int, scale: Double): Pinch? {
        val s = service ?: return null
        val feel = ViewConfiguration.get(s)
        val least = if (Build.VERSION.SDK_INT >= 29) feel.scaledMinimumScalingSpan else TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_MM, LEAST_APART_MM, s.resources.displayMetrics).toInt()
        return Pinch.around(FrameMath.Point(x, y), screenSize(), scale, least, 2 * feel.scaledTouchSlop)
    }

    override fun pinch(x: Int, y: Int, pinch: Pinch, durationMs: Long): Boolean {
        fun finger(side: Int): StrokeDescription {
            val from = side * pinch.from / 2
            val to = side * pinch.to / 2
            return StrokeDescription(if (pinch.upright) line(x, y + from, x, y + to) else line(x + from, y, x + to, y), 0, durationMs.coerceAtLeast(1))
        }
        return dispatch(finger(-1), finger(1))
    }

    override fun <T> settledAfter(act: () -> T): T = service?.settledAfter(act) ?: act()

    private fun still(x: Int, y: Int): Path = Path().apply { moveTo(x.toFloat(), y.toFloat()) }

    private fun line(fromX: Int, fromY: Int, toX: Int, toY: Int): Path = still(fromX, fromY).apply { lineTo(toX.toFloat(), toY.toFloat()) }

    /** Puts one gesture on the screen, of a stroke for each finger or touch, and waits for Android to say it finished. */
    private fun dispatch(vararg strokes: StrokeDescription): Boolean {
        val s = service ?: return false
        val gesture = GestureDescription.Builder().apply { strokes.forEach(::addStroke) }.build()
        val done = CountDownLatch(1)
        var completed = false
        val accepted = s.dispatchGesture(
            gesture,
            object : AccessibilityService.GestureResultCallback() {
                override fun onCompleted(gestureDescription: GestureDescription) {
                    completed = true
                    done.countDown()
                }

                override fun onCancelled(gestureDescription: GestureDescription) {
                    done.countDown()
                }
            },
            null,
        )
        if (!accepted) {
            return false
        }
        done.await(strokes.maxOf { it.startTime + it.duration } + GESTURE_GRACE_MS, TimeUnit.MILLISECONDS)
        return completed
    }

    // An app Android hides from this one (package visibility) is named by its package.
    private fun labelOf(packages: PackageManager, pkg: String): String =
        try {
            packages.getApplicationLabel(packages.getApplicationInfo(pkg, 0)).toString()
        } catch (error: PackageManager.NameNotFoundException) {
            pkg
        }

    private const val GESTURE_GRACE_MS = 3_000L
    private const val TOUCH_MS = 50L

    /** Android takes a second touch 40 to 300 ms after the first for a double tap, and a sooner one for a shaky finger. */
    private const val BETWEEN_MS = 100L

    /** Android calls it a long press after 400 to 500 ms, by the phone's own setting. */
    private const val PICKS_UP_MS = 700L

    /** What is dropped is taken by what it has been over for a moment, and a list stops rolling under it. */
    private const val OVER_IT_MS = 250L

    /** What Android itself starts from (config_minScalingSpan), and says from version 10 on. */
    private const val LEAST_APART_MM = 27f
}
