package dev.intentic.device

import android.app.Activity
import android.app.Application
import android.widget.LinearLayout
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
 * and screenshots always ask the person.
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

    /** Rows added to "Access on this phone". */
    fun accessRows(activity: Activity, ui: Ui, content: LinearLayout) = Unit

    /** A build that carries none of it. */
    object None : DeviceControl
}
