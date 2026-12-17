package dev.intentic.app.device

import android.app.Application
import dev.intentic.app.BuildConfig
import dev.intentic.app.R
import dev.intentic.app.push.PushSupport
import dev.intentic.device.DeviceHost

/**
 * This phone as a sandbox's tool, from the store app: the `:device` library Intentic Device is built on
 * (`_devices/android/device`), so pairing, the gate, the tools, the pause switch and Passwords are the same code in both
 * apps. What this app tells it is only who it is. Like Intentic Device's `play` flavor it carries no accessibility
 * service and no updater (Google Play's rules): the agent reads the screen through the screen sharing the person
 * approves, and touches nothing. The sandbox wakes it through this app's own Firebase Messaging, whose `kind: "wake"`
 * messages NotifyService hands over.
 */
class IntenticPhone(private val app: Application) : DeviceHost {
    override val appName: String get() = app.getString(R.string.app_name)

    // The phone's screen opens from More's This phone: titled as that group is.
    override val screenTitle: String get() = app.getString(R.string.shell_mobile_menu_phone)

    override val version: String = BuildConfig.VERSION_NAME

    override val build: String = "play"

    override fun wakeToken(): String? = PushSupport.wakeToken()
}
