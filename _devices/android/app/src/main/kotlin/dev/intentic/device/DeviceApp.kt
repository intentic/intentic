package dev.intentic.device

import android.app.Application
import dev.intentic.device.app.BuildConfig
import dev.intentic.device.platform.FirebaseSupport
import dev.intentic.device.wear.WearParts

class DeviceApp : Application() {
    override fun onCreate() {
        super.onCreate()
        IntenticDevice.install(this, Host)
        FirebaseSupport.init(this)
        Distribution.control.start(this)
    }

    /** Intentic Device as the :device library sees it: its name and version, what its flavor adds, and Wear OS. */
    private object Host : DeviceHost {
        override val appName = "Intentic Device"
        override val version: String = BuildConfig.VERSION_NAME
        override val build: String = BuildConfig.DISTRIBUTION
        override val control: DeviceControl get() = Distribution.control
        override val updateManifest = "https://github.com/intentic/intentic/releases/latest/download/intentic-device.json"
        override val wear: DeviceHost.Wear = WearParts

        override fun wakeToken(): String? = if (FirebaseSupport.configured) Graph.settings.fcmToken else null
    }
}
