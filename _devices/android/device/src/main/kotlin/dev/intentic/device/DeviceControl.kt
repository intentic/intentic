package dev.intentic.device

import android.app.Activity
import android.app.Application
import android.content.Context
import android.widget.LinearLayout
import dev.intentic.device.remote.RemoteHands
import dev.intentic.device.remote.Stills
import dev.intentic.device.rules.PhoneRules
import dev.intentic.device.tools.ScreenPort
import dev.intentic.device.tools.Tool
import dev.intentic.device.tools.ToolDeps
import dev.intentic.device.ui.Ui

/**
 * What a build downloaded from intentic.dev adds to the phone's side of the sandbox: touch and type, rules, and updating
 * itself. The `:control` module (`../control`) is the one that does it, and only a `direct` build carries that module:
 * Google Play does not allow an agent to drive other apps through an accessibility service. Every other build has [None],
 * whose answers are the whole of what a store build says: no touch tools are listed, the facts say the service is off,
 * screenshots always ask the person, and somebody watching the screen from the sandbox's editor cannot touch it.
 */
interface DeviceControl {
    /** The self-updater the About row shows, or null when a store updates the app. */
    val updates: Updates? get() = null

    /** The tool families this build answers beyond the common ones. */
    val features: List<String> get() = emptyList()

    /** The rules this build holds a phone to, or null in one that cannot: holding a rule takes an accessibility service. */
    fun rules(watch: Boolean): PhoneRules? = null

    /** Called once from the app's `onCreate`, after [IntenticDevice.install]. */
    fun start(app: Application) = Unit

    /** Tools added to the common ones. */
    fun tools(deps: ToolDeps): List<Tool> = emptyList()

    /** Whether an accessibility service of this app is bound now. */
    fun accessibilityBound(): Boolean = false

    /** How screenshots are taken, given the screen-sharing session the person approves. */
    fun screen(projection: ScreenPort): ScreenPort = projection

    /** How a person in the sandbox's editor sees this phone before anybody approved sharing its screen. */
    fun stills(): Stills = Stills.None

    /** How that person taps and types here. */
    fun hands(): RemoteHands = RemoteHands.None

    /** Where the touch service stands on this phone, or null in a build that has none. */
    fun touch(context: Context): Touch? = null

    /** The rows a watch's screen shows for the touch service. */
    fun accessRows(activity: Activity, ui: Ui, content: LinearLayout) = Unit

    /** Whether the person let the agent install and debug its own apps here, or null where that cannot be given. */
    fun debugging(): Boolean? = null

    /** Shows the person the way to let it, or to stop it. */
    fun changeDebugging(activity: Activity) = Unit

    /** What the owner granted under the pairing is taken back: this build's own part of it goes with the folders and apps. */
    fun clearGrants() = Unit

    /** The touch service, which only the person can switch on, in Android's settings. */
    data class Touch(val state: State, /** What Android's settings call it. */ val label: String) {
        enum class State {
            OFF,

            /** Switched on, and Android has not started it yet. */
            STARTING,
            ON,
        }
    }

    /** A build that carries none of it. */
    object None : DeviceControl
}
