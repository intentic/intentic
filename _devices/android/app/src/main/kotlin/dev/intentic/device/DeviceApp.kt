package dev.intentic.device

import android.app.Activity
import android.app.Application
import android.widget.LinearLayout
import dev.intentic.device.app.BuildConfig
import dev.intentic.device.platform.FirebaseSupport
import dev.intentic.device.rules.PhoneRules
import dev.intentic.device.tools.ScreenPort
import dev.intentic.device.tools.Tool
import dev.intentic.device.tools.ToolDeps
import dev.intentic.device.ui.Ui
import dev.intentic.device.wear.WearParts

class DeviceApp : Application() {
    override fun onCreate() {
        super.onCreate()
        IntenticDevice.install(this, Host)
        FirebaseSupport.init(this)
        Distribution.start(this)
    }

    /** Intentic Device as the :device library sees it: its name and version, what its flavor adds, and Wear OS. */
    private object Host : DeviceHost {
        override val appName = "Intentic Device"
        override val version: String = BuildConfig.VERSION_NAME
        override val build: String = BuildConfig.DISTRIBUTION
        override val features: List<String> get() = Distribution.features
        override val rules: PhoneRules? get() = Distribution.rules(Graph.watch)
        override val updates: Updates? get() = Distribution.updates
        override val wear: DeviceHost.Wear = WearParts

        override fun tools(deps: ToolDeps): List<Tool> = Distribution.tools(deps)

        override fun accessibilityBound(): Boolean = Distribution.accessibilityBound()

        override fun screen(projection: ScreenPort): ScreenPort = Distribution.screen(projection)

        override fun accessRows(activity: Activity, ui: Ui, content: LinearLayout) = Distribution.accessRows(activity, ui, content)

        override fun wakeToken(): String? = if (FirebaseSupport.configured) Graph.settings.fcmToken else null
    }
}
