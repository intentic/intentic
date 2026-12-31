package dev.intentic.device.platform

import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import java.util.Collections
import java.util.WeakHashMap

/**
 * What on this phone's screen no agent may read: a disk's recovery key, which the chat app keeps (_editor/android-app,
 * recovery/). A person reads it, and so does TalkBack for them; an agent driving the phone through this library never does.
 *
 * The screen showing one sets FLAG_SECURE on its window, which keeps it out of every screenshot, screen sharing and Recents,
 * marks each view of it with [mark], and says while it is up with [shown] and [gone]. From Android 14 a view marked so is
 * accessibility data sensitive: Android hands it only to a person's own accessibility tools, TalkBack among them, and not to
 * this library's touch and listening services, which are no such tool. Below 14 Android has nothing of the kind, so the mark
 * rides each view's node too ([EXTRA]), and the touch service skips a sealed node with all under it (`:control`,
 * touch/UiNode.kt). While one is up it also reads nothing of this app's screen and takes no screenshot (touch/Rules.kt,
 * touch/ServiceScreenshots.kt), which covers a view left unmarked and an Android 11 that put a secure window into an
 * accessibility screenshot.
 */
object Sealed {
    /** The node extra that says a view was sealed by [mark]. */
    const val EXTRA = "dev.intentic.sealed"

    private val up: MutableSet<Any> = Collections.synchronizedSet(Collections.newSetFromMap(WeakHashMap()))

    /** [owner], a screen, shows something sealed from now until [gone]. */
    fun shown(owner: Any) {
        up += owner
    }

    fun gone(owner: Any) {
        up -= owner
    }

    /** Whether a screen of this app shows something sealed right now. */
    val onScreen: Boolean get() = up.isNotEmpty()

    /**
     * Seals [view] and every view in it: from accessibility services that are not a person's tool, from Android's content
     * capture and from autofill. A view added to it later is not sealed until this is called again.
     */
    fun mark(view: View) {
        if (Build.VERSION.SDK_INT >= 34) view.setAccessibilityDataSensitive(View.ACCESSIBILITY_DATA_SENSITIVE_YES)
        if (Build.VERSION.SDK_INT >= 30) view.importantForContentCapture = View.IMPORTANT_FOR_CONTENT_CAPTURE_NO_EXCLUDE_DESCENDANTS
        view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS
        val before = if (Build.VERSION.SDK_INT >= 29) view.accessibilityDelegate else null
        if (before !is Marker) view.accessibilityDelegate = Marker(before)
        if (view is ViewGroup) {
            for (index in 0 until view.childCount) mark(view.getChildAt(index))
        }
    }

    /** Whether a node of the screen was sealed by the app that drew it. */
    fun of(info: AccessibilityNodeInfo): Boolean =
        (Build.VERSION.SDK_INT >= 34 && info.isAccessibilityDataSensitive) || info.extras?.getBoolean(EXTRA) == true

    // The view's own delegate goes on answering; the mark is added to what it says.
    private class Marker(private val own: View.AccessibilityDelegate?) : View.AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(host: View, info: AccessibilityNodeInfo) {
            if (own != null) own.onInitializeAccessibilityNodeInfo(host, info) else super.onInitializeAccessibilityNodeInfo(host, info)
            info.extras.putBoolean(EXTRA, true)
        }
    }
}
