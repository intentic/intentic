package dev.intentic.device.ui

import dev.intentic.device.DeviceControl.Touch
import dev.intentic.device.policy.Scopes
import dev.intentic.device.policy.Switch

/**
 * What the agent may do here, one thing per switch on the phone's card in the sandbox: each takes that switch and,
 * for most, something given on the phone. [Gate][dev.intentic.device.policy.Gate] and the tools hold the agent to both;
 * this is the same answer for the person, in one place, saying which half is missing.
 */
object Abilities {
    enum class Stand {
        ON,

        /** The person is asked on the phone each time, by a notification or Android's own question. */
        ASKS,

        /** The screen is shared right now. */
        SHARING,

        /** Given on both sides, and Android has not started it yet. */
        STARTING,

        /** The sandbox allows it; this phone does not yet. */
        OFF_HERE,

        /** The sandbox's switch is off, whatever the phone gives. */
        OFF_THERE,

        /** Allowed, with no folder picked for it. */
        NO_FOLDER,
    }

    data class Ability(val switch: Switch, val stand: Stand)

    /** What this phone gives. */
    data class Here(
        /** The touch service, or null in a build without one. */
        val touch: Touch.State?,
        val managed: Boolean,
        /** Screenshots need no question while the touch service runs (Android 11 and later). */
        val seesByTouch: Boolean,
        val sharing: Boolean,
        /** Android's notification access. */
        val reads: Boolean,
        val folders: Int,
        val writable: Int,
        /** Whether the phone lets the agent install and debug its own apps, or null where it cannot. */
        val debugging: Boolean?,
    )

    /** What people in the sandbox's editor may do here, themselves. A build that cannot touch shows them the screen alone. */
    fun ofPeople(scopes: Scopes, here: Here): List<Ability> =
        Switch.entries
            .filter { it.forPeople && (it != Switch.REMOTE_CONTROL || here.touch != null) }
            .map { Ability(it, if (scopes.allows(it)) given(it, here) else Stand.OFF_THERE) }

    fun of(scopes: Scopes, here: Here): List<Ability> =
        Switch.entries
            .filterNot { it.forPeople }
            // Only touching can be destructive, so without it the switch decides nothing.
            .filter { it != Switch.DESTRUCTIVE || (here.touch != null && scopes.allows(Switch.CONTROL)) }
            .filter { it != Switch.DEBUG || here.debugging != null }
            .map { Ability(it, if (scopes.allows(it)) given(it, here) else Stand.OFF_THERE) }

    private fun given(switch: Switch, here: Here): Stand =
        when (switch) {
            Switch.SCREEN, Switch.REMOTE_VIEW -> when {
                here.sharing -> Stand.SHARING
                here.seesByTouch && here.touch == Touch.State.ON -> Stand.ON
                else -> Stand.ASKS
            }
            // Without a touch service this switch is the clipboard's alone.
            Switch.CONTROL, Switch.REMOTE_CONTROL -> when (here.touch) {
                null, Touch.State.ON -> Stand.ON
                Touch.State.STARTING -> Stand.STARTING
                Touch.State.OFF -> Stand.OFF_HERE
            }
            Switch.FILES -> if (here.folders == 0) Stand.NO_FOLDER else Stand.ON
            Switch.WRITE -> if (here.writable == 0) Stand.NO_FOLDER else Stand.ON
            Switch.NOTIFICATIONS -> if (here.reads) Stand.ON else Stand.OFF_HERE
            // A managed phone's agent opens things itself; any other's asks for a tap.
            Switch.APPS -> if (here.managed && here.touch == Touch.State.ON) Stand.ON else Stand.ASKS
            Switch.DEBUG -> if (here.debugging == true) Stand.ON else Stand.OFF_HERE
            Switch.DESTRUCTIVE -> Stand.ON
        }
}
