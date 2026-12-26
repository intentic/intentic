package dev.intentic.app

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.view.View
import android.view.ViewGroup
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

/** Every view in sight under [view], itself last. */
internal fun inSight(view: View): List<View> {
    if (view.visibility != View.VISIBLE) return emptyList()
    return (view as? ViewGroup)?.let { group -> (0 until group.childCount).flatMap { inSight(group.getChildAt(it)) } }.orEmpty() + view
}

/** The first [T] in sight on this screen that is [among] those asked for; to read on the main thread. */
internal inline fun <reified T : View> Activity.shown(among: (T) -> Boolean = { true }): T =
    checkNotNull(inSight(window.decorView).filterIsInstance<T>().firstOrNull(among)) { "no ${T::class.simpleName} on ${javaClass.simpleName}" }
