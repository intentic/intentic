package dev.intentic.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage

// What the tests on a phone share: the preview screens (src/preview, debug and bench builds only) and what is on them.

internal val context: Context get() = ApplicationProvider.getApplicationContext()

/** A preview screen, named rather than imported: it lives in the preview source set. */
internal fun preview(name: String): Intent = Intent().setClassName(context, "dev.intentic.app.$name")

/** The core answers in milliseconds, but a first start also loads its library and opens its store. */
internal fun settle(ms: Long = 1_500) = Thread.sleep(ms)

internal fun <T> onMain(read: () -> T): T {
    var said: Result<T>? = null
    InstrumentationRegistry.getInstrumentation().runOnMainSync { said = runCatching(read) }
    return said!!.getOrThrow()
}

/** The activities at [stage], the one in front by default. */
internal fun activities(stage: Stage = Stage.RESUMED): List<Activity> =
    onMain { ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(stage).toList() }

internal fun front(): Activity = activities().first()

/**
 * Waits for this app to be what the phone shows, and fails where it does not come: a touch or a key sent to the phone lands on
 * whatever is in front, which on a person's own phone may be anything. Asked before every one.
 */
internal fun ours() {
    val automation = InstrumentationRegistry.getInstrumentation().uiAutomation
    repeat(20) {
        if (automation.rootInActiveWindow?.packageName == context.packageName) return
        Thread.sleep(100)
    }
    error("${automation.rootInActiveWindow?.packageName} is in front, not this app")
}

/**
 * A finger down this view by [by] px and off it again: said to the view itself, so it lands nowhere else, whatever is in front.
 * A list knows a reader's own scroll by it, and goes back where it was from any other.
 */
internal fun View.drag(by: Int) {
    val down = SystemClock.uptimeMillis()
    val from = if (by > 0) height / 4f else height * 3 / 4f
    val steps = 10
    for (step in 0..steps + 1) {
        val action = if (step == 0) MotionEvent.ACTION_DOWN else if (step > steps) MotionEvent.ACTION_UP else MotionEvent.ACTION_MOVE
        val event = MotionEvent.obtain(down, down + step * 40L, action, width / 2f, from + by * minOf(step, steps) / steps, 0)
        dispatchTouchEvent(event)
        event.recycle()
    }
}

/** Every view in sight under [view], itself last. */
internal fun inSight(view: View): List<View> {
    if (view.visibility != View.VISIBLE) return emptyList()
    return (view as? ViewGroup)?.let { group -> (0 until group.childCount).flatMap { inSight(group.getChildAt(it)) } }.orEmpty() + view
}

/** The first [T] in sight on this screen that is [among] those asked for; to read on the main thread. */
internal inline fun <reified T : View> Activity.shown(among: (T) -> Boolean = { true }): T =
    checkNotNull(inSight(window.decorView).filterIsInstance<T>().firstOrNull(among)) { "no ${T::class.simpleName} on ${javaClass.simpleName}" }

/** The words under [view] that are in sight over other words of it, each pair named: a line read through another. */
internal fun overlaps(view: View): List<String> {
    val words = inSight(view).filterIsInstance<TextView>().filter { it.text.isNotEmpty() }
        .mapNotNull { text -> Rect().takeIf(text::getGlobalVisibleRect)?.let { text.text.take(24) to it } }
    return words.flatMapIndexed { at, (said, box) -> words.drop(at + 1).filter { (_, other) -> Rect.intersects(box, other) }.map { (over, _) -> "\"$said\" and \"$over\"" } }
}
