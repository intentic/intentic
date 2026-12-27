package dev.intentic.device

import android.app.Activity
import android.app.Application
import android.provider.Settings
import android.content.Context
import android.content.Intent
import android.widget.LinearLayout
import dev.intentic.device.control.R
import dev.intentic.device.debug.DebugRuntime
import dev.intentic.device.remote.RemoteHands
import dev.intentic.device.remote.ServiceHands
import dev.intentic.device.remote.ServiceStills
import dev.intentic.device.remote.Stills
import dev.intentic.device.rules.PhoneRules
import dev.intentic.device.rules.RulesRuntime
import dev.intentic.device.tools.ScreenPort
import dev.intentic.device.tools.Tool
import dev.intentic.device.tools.ToolDeps
import dev.intentic.device.touch.AccessibilityScreen
import dev.intentic.device.touch.ServiceSetting
import dev.intentic.device.touch.TouchRuntime
import dev.intentic.device.touch.TouchService
import dev.intentic.device.ui.Ui
import dev.intentic.device.update.DirectUpdater

/**
 * What a `direct` build (downloaded from intentic.dev) adds to the common app: it updates itself, it carries the touch
 * service behind ui_elements, ui_act and device, with screenshots that need no prompt and a person's own hands on the live
 * screen, it installs and debugs the agent's own apps ([DebugRuntime]), and it holds the phone to rules ([RulesRuntime]).
 * Google Play does not allow an agent to drive other apps through an accessibility service, which is why
 * a store build does not carry this module.
 */
object PhoneControl : DeviceControl {
    override val updates: Updates? get() = DirectUpdater

    /** The tool families this build answers beyond the common ones. */
    override val features: List<String> get() = if (DebugRuntime.supported) listOf("touch", "debug") else listOf("touch")

    /** The rules this build holds a phone to. A watch has no feed to scroll and no settings to switch the service on with. */
    override fun rules(watch: Boolean): PhoneRules? = if (watch) null else RulesRuntime

    override fun start(app: Application) {
        if (!Graph.watch) {
            RulesRuntime.start(app)
        }
        Graph.settings.onPauseChanged { paused ->
            if (paused) {
                TouchRuntime.confirmations.pauseAll()
            }
        }
        DirectUpdater.start(app)
        DebugRuntime.start(app)
    }

    /**
     * ui_elements, ui_act and device, which refuse until the person switches the touch service on in Android's settings, then
     * install_app, run_app and app_logs, which refuse until they pair the app with the phone's wireless debugging.
     */
    override fun tools(deps: ToolDeps): List<Tool> = TouchRuntime.tools(deps) + DebugRuntime.tools(deps)

    /** Never on a managed phone: whoever carries it could not say no to what is installed. */
    override fun debugging(): Boolean? = if (DebugRuntime.supported && Graph.managedBy() == null) DebugRuntime.paired else null

    override fun changeDebugging(activity: Activity) = DebugRuntime.pressed(activity)

    override fun clearGrants() = DebugRuntime.forget()

    /** The touch service is switched on and Android has bound it. */
    override fun accessibilityBound(): Boolean = TouchService.instance != null

    /** Screenshots go through the touch service when it is bound (Android 11 and later), else through the screen-sharing session. */
    override fun screen(projection: ScreenPort): ScreenPort = AccessibilityScreen(projection)

    override fun stills(): Stills = ServiceStills

    override fun hands(): RemoteHands = ServiceHands

    override fun touch(context: Context): DeviceControl.Touch {
        val state = when {
            accessibilityBound() -> DeviceControl.Touch.State.ON
            switchedOn(context) -> DeviceControl.Touch.State.STARTING
            else -> DeviceControl.Touch.State.OFF
        }
        return DeviceControl.Touch(state, context.getString(R.string.touch_service_label))
    }

    private fun switchedOn(context: Context): Boolean =
        ServiceSetting.enabled(
            Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES),
            context.packageName,
            TouchService::class.java.name,
        )

    /** Stacked, short, and with the way in that a watch's own settings offer. */
    override fun accessRows(activity: Activity, ui: Ui, content: LinearLayout) {
        val state = touch(activity).state
        val on = state != DeviceControl.Touch.State.OFF
        content.addView(
            ui.body(
                when (state) {
                    DeviceControl.Touch.State.ON -> "Touch and type: on, in the apps you allowed. Pause it from the Intentic tile."
                    DeviceControl.Touch.State.STARTING -> "Touch and type: switched on, waiting for Wear OS to start it."
                    DeviceControl.Touch.State.OFF -> "Touch and type: off. Your agent can still see the screen when you allow it."
                },
            ),
        )
        content.addView(ui.button(if (on) "Change" else "Switch on") { activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) })
        if (!on) {
            content.addView(ui.body(WATCH_TOUCH_HELP, muted = true))
        }
    }

    private const val WATCH_TOUCH_HELP =
        "In Settings, Accessibility, switch on the touch service, which Wear OS may list as dev.intentic.device.touch.TouchService, and confirm."
}
