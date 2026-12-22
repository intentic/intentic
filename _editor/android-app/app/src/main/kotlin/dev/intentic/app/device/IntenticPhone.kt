package dev.intentic.app.device

import android.app.Application
import dev.intentic.app.BuildConfig
import dev.intentic.app.R
import dev.intentic.app.push.PushSupport
import dev.intentic.device.DeviceControl
import dev.intentic.device.DeviceHost

/**
 * This phone as a sandbox's tool, from this app: the `:device` library Intentic Device is built on
 * (`_devices/android/device`), so pairing, the gate, the tools, the pause switch and Passwords are the same code in both
 * apps. What this app tells it is only who it is, and what its flavor adds ([Distribution]). From the store it carries no
 * accessibility service, no rules and no updater (Google Play's rules): the agent reads the screen through the screen
 * sharing the person approves, and touches nothing. Downloaded from intentic.dev it carries all of it, as Intentic
 * Device does. The sandbox wakes it through this app's own Firebase Messaging, whose `kind: "wake"` messages
 * NotifyService hands over.
 */
class IntenticPhone(private val app: Application) : DeviceHost {
    override val appName: String get() = app.getString(R.string.app_name)

    // The phone's screen opens from More's This phone: titled as that group is.
    override val screenTitle: String get() = app.getString(R.string.shell_mobile_menu_phone)

    override val version: String = BuildConfig.VERSION_NAME

    override val build: String = Distribution.BUILD

    override val control: DeviceControl = Distribution.control

    override val updateManifest: String? = Distribution.updateManifest

    override fun wakeToken(): String? = PushSupport.wakeToken()
}
