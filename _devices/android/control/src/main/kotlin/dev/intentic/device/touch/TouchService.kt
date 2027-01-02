package dev.intentic.device.touch

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Intent
import android.view.accessibility.AccessibilityEvent
import dev.intentic.device.Graph

/**
 * The touch service, which the person switches on in Android's Accessibility settings and which lets the agent they
 * connected read the screen and tap, swipe and type in the apps they allowed. It holds no logic of its own: the tools
 * (TouchTools) decide what is allowed, and reach the screen through [instance] while this is bound. It hears no key
 * presses. That something on the screen changed it hears only while an act is waited for, and it reads nothing of it.
 */
class TouchService : AccessibilityService() {
    override fun onServiceConnected() {
        instance = this
        Graph.log.event("The touch service connected")
        Graph.changes.fire()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        when {
            event.eventType and WINDOWS != 0 -> watching?.changed(Stillness.OPENS_MS)
            event.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED -> watching?.changed(Stillness.ROLLS_MS, Stillness.ROLLING_MS)
            else -> watching?.changed(Stillness.QUIET_MS)
        }
    }

    @Volatile
    private var watching: Stillness? = null

    /** Runs [act] and waits until what came of it is on the screen. Android is asked to say when something changed, for that long. */
    fun <T> settledAfter(act: () -> T): T {
        val stillness = Stillness()
        val before = adjust { eventTypes = eventTypes or CHANGES; notificationTimeout = 0 }
        watching = stillness
        try {
            return act().also {
                stillness.acted()
                stillness.await()
            }
        } finally {
            watching = null
            if (before != null) {
                adjust { eventTypes = before.eventTypes; notificationTimeout = before.notificationTimeout }
            }
        }
    }

    /** Changes what Android tells this service and lets it do, one at a time; answers with what it was. */
    fun adjust(change: AccessibilityServiceInfo.() -> Unit): AccessibilityServiceInfo? = synchronized(this) {
        val before = serviceInfo ?: return null
        // A new copy at every asking.
        serviceInfo = serviceInfo.apply(change)
        before
    }

    override fun onInterrupt() = Unit

    override fun onUnbind(intent: Intent?): Boolean {
        release()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        release()
        super.onDestroy()
    }

    private fun release() {
        if (instance === this) {
            instance = null
            Graph.log.event("The touch service disconnected")
            Graph.changes.fire()
        }
    }

    companion object {
        private const val WINDOWS = AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED or AccessibilityEvent.TYPE_WINDOWS_CHANGED
        private const val CHANGES = WINDOWS or AccessibilityEvent.TYPE_WINDOW_CONTENT_CHANGED or AccessibilityEvent.TYPE_VIEW_SCROLLED

        /** The bound service, or null while the person has it off. */
        @Volatile
        var instance: TouchService? = null
            private set
    }
}
