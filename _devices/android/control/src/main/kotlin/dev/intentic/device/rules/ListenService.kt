package dev.intentic.device.rules

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.Build
import android.view.accessibility.AccessibilityEvent
import dev.intentic.device.Graph

/**
 * Hears which app is in front and the rhythm of using it, and nothing else. A phone's rules need both, and Android tells
 * them only to an accessibility service. This is not the touch service ([dev.intentic.device.touch.TouchService]), which
 * reads the screen for the agent and listens to no events: this one listens and cannot read the screen at all
 * (`canRetrieveWindowContent` is off in res/xml/listen_service.xml).
 *
 * Android puts an app's words into some of the events it hands over. [Heard.of] takes the package, the class of the window,
 * whether it scrolled and that something was tapped or typed, and drops the event: no text is read from one anywhere.
 */
class ListenService : AccessibilityService() {
    override fun onServiceConnected() {
        instance = this
        Graph.log.event("The listening service connected")
        RulesRuntime.listening()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent) {
        if (!RulesRuntime.isAwake) {
            return
        }
        Heard.of(event)?.let(RulesRuntime::heard)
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
            Graph.log.event("The listening service disconnected")
            RulesRuntime.listening()
        }
    }

    companion object {
        /** The bound service, or null while the person has it off. */
        @Volatile
        var instance: ListenService? = null
            private set
    }
}

/** All that is kept of one event. */
data class Heard(val what: What, val pkg: String, val window: String?) {
    enum class What { WINDOW, SCROLLED, TAPPED, TYPED }

    companion object {
        fun of(event: AccessibilityEvent): Heard? {
            val pkg = event.packageName?.toString()?.ifEmpty { null } ?: return null
            return when (event.eventType) {
                AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED -> Heard(What.WINDOW, pkg, event.className?.toString())
                AccessibilityEvent.TYPE_VIEW_SCROLLED -> if (sideways(event)) null else Heard(What.SCROLLED, pkg, null)
                AccessibilityEvent.TYPE_VIEW_CLICKED -> Heard(What.TAPPED, pkg, null)
                AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED -> Heard(What.TYPED, pkg, null)
                else -> null
            }
        }

        // A strip of pictures that turns by itself scrolls sideways for as long as the screen is on, with nobody touching it.
        private fun sideways(event: AccessibilityEvent): Boolean = Build.VERSION.SDK_INT >= 28 && event.scrollDeltaX != 0 && event.scrollDeltaY == 0
    }
}
