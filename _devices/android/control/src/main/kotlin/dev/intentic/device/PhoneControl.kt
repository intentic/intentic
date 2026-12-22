package dev.intentic.device

import android.app.Activity
import android.app.Application
import android.provider.Settings
import android.content.Intent
import android.widget.LinearLayout
import dev.intentic.device.control.R
import dev.intentic.device.rules.PhoneRules
import dev.intentic.device.rules.RulesRuntime
import dev.intentic.device.tools.ScreenPort
import dev.intentic.device.tools.Tool
import dev.intentic.device.tools.ToolDeps
import dev.intentic.device.touch.AccessibilityScreen
import dev.intentic.device.touch.ServiceSetting
import dev.intentic.device.touch.TouchRuntime
import dev.intentic.device.touch.TouchService
import dev.intentic.device.ui.AccessRows
import dev.intentic.device.ui.Ui
import dev.intentic.device.update.DirectUpdater

/**
 * What a `direct` build (downloaded from intentic.dev) adds to the common app: it updates itself, it carries the touch
 * service behind ui_elements, ui_act and device, with screenshots that need no prompt, and it holds the phone to rules
 * ([RulesRuntime]). Google Play does not allow an agent to drive other apps through an accessibility service, which is why
 * a store build does not carry this module.
 */
object PhoneControl : DeviceControl {
    override val updates: Updates? get() = DirectUpdater

    /** The tool families this build answers beyond the common ones. */
    override val features: List<String> = listOf("touch")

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
    }

    /** ui_elements, ui_act and device. They refuse until the person switches the touch service on in Android's settings. */
    override fun tools(deps: ToolDeps): List<Tool> = TouchRuntime.tools(deps)

    /** The touch service is switched on and Android has bound it. */
    override fun accessibilityBound(): Boolean = TouchService.instance != null

    /** Screenshots go through the touch service when it is bound (Android 11 and later), else through the screen-sharing session. */
    override fun screen(projection: ScreenPort): ScreenPort = AccessibilityScreen(projection)

    /** The touch service's row in "Access on this phone". */
    override fun accessRows(activity: Activity, ui: Ui, content: LinearLayout) {
        val enabled = ServiceSetting.enabled(
            Settings.Secure.getString(activity.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES),
            activity.packageName,
            TouchService::class.java.name,
        )
        val bound = accessibilityBound()
        if (Graph.watch) {
            watchAccessRows(activity, ui, content, bound, enabled)
            return
        }
        val text = when {
            bound -> "Touch and type (accessibility service): on. Your agent can read the screen and tap, swipe and type in the apps you allowed, when \"Tap, swipe and type\" is on for this phone's card in your sandbox. ${if (Graph.managedBy() == null) "Pause it from Quick Settings." else "On a managed phone that is every app."}"
            enabled -> "Touch and type (accessibility service): switched on, waiting for Android to start it."
            else -> "Touch and type (accessibility service): off. Switch it on in Settings, then Accessibility, then ${activity.getString(R.string.touch_service_label)}."
        }
        content.addView(ui.action(text, if (bound || enabled) "Change" else "Switch on") { activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) })
        if (!bound && !enabled) {
            AccessRows.restrictedSettings(activity, ui, content)
        }
    }

    /** The same row on a watch: stacked, short, and with the way in that a watch's own settings offer. */
    private fun watchAccessRows(activity: Activity, ui: Ui, content: LinearLayout, bound: Boolean, enabled: Boolean) {
        content.addView(
            ui.body(
                when {
                    bound -> "Touch and type: on, in the apps you allowed. Pause it from the Intentic tile."
                    enabled -> "Touch and type: switched on, waiting for Wear OS to start it."
                    else -> "Touch and type: off. Your agent can still see the screen when you allow it."
                },
            ),
        )
        content.addView(ui.button(if (bound || enabled) "Change" else "Switch on") { activity.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS)) })
        if (!bound && !enabled) {
            content.addView(ui.body(WATCH_TOUCH_HELP, muted = true))
        }
    }

    private const val WATCH_TOUCH_HELP =
        "In Settings, Accessibility, switch on the touch service, which Wear OS may list as dev.intentic.device.touch.TouchService, and confirm."
}
