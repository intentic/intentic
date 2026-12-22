package dev.intentic.device.rules

import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.UserManager
import android.provider.Settings
import android.util.Log
import dev.intentic.device.store.KeyValue

/**
 * What this app does as the device's owner, all of it: close and open apps, and [lock] and [release] the few settings that
 * would otherwise be a way round the rules. Every step stands alone, so one that Android refuses never keeps the next from
 * happening, least of all while letting go.
 */
class DeviceOwner(private val context: Context, private val kv: KeyValue) {
    private val policy = context.getSystemService(DevicePolicyManager::class.java)
    private val admin = ComponentName(context, OwnerReceiver::class.java)

    fun held(): Boolean = policy?.isDeviceOwnerApp(context.packageName) == true

    /** Answers the packages Android would not change: the ones it never closes, and ones that are not installed. */
    fun suspend(packages: Set<String>, closed: Boolean): Set<String> {
        if (packages.isEmpty()) {
            return emptySet()
        }
        return try {
            policy.setPackagesSuspended(admin, packages.toTypedArray(), closed).toSet()
        } catch (error: RuntimeException) {
            Log.w(TAG, "could not ${if (closed) "close" else "open"} $packages", error)
            packages
        }
    }

    fun suspended(pkg: String): Boolean =
        try {
            policy.isPackageSuspended(admin, pkg)
        } catch (ignored: Exception) {
            // Not installed, or no longer this app's to ask about.
            false
        }

    fun lock() {
        if (!held()) {
            return
        }
        for (restriction in RESTRICTIONS) {
            step("refuse $restriction") { policy.addUserRestriction(admin, restriction) }
        }
        step("keep this app installed") { policy.setUninstallBlocked(admin, context.packageName, true) }
        if (Build.VERSION.SDK_INT >= 30) {
            step("keep this app running") { policy.setUserControlDisabledPackages(admin, listOf(context.packageName)) }
        }
        // As it was before, so letting go puts it back. Read once: a second lock must not remember the first one's work.
        // The time last, since it is what says both are written.
        if (kv.getString(AUTO_TIME) == null) {
            kv.putString(AUTO_ZONE, global(Settings.Global.AUTO_TIME_ZONE))
            kv.putString(AUTO_TIME, global(Settings.Global.AUTO_TIME))
        }
        clock(time = true, zone = true)
        step("say why something is refused") {
            policy.setShortSupportMessage(admin, SUPPORT)
            policy.setLongSupportMessage(admin, SUPPORT)
        }
    }

    fun release(ours: Set<String>) {
        if (!held()) {
            forgetClock()
            return
        }
        // First, and beyond what is remembered: once this app owns the device no longer, nothing here could open an app again.
        val closed = (ours + context.packageManager.getInstalledPackages(0).map { it.packageName }).filter(::suspended).toSet()
        val stuck = suspend(closed, closed = false)
        stuck.forEach { suspend(setOf(it), closed = false) }
        for (restriction in RESTRICTIONS) {
            step("allow $restriction") { policy.clearUserRestriction(admin, restriction) }
        }
        step("let this app be removed") { policy.setUninstallBlocked(admin, context.packageName, false) }
        if (Build.VERSION.SDK_INT >= 30) {
            step("let this app be stopped") { policy.setUserControlDisabledPackages(admin, emptyList()) }
        }
        kv.getString(AUTO_TIME)?.let { clock(time = it == "1", zone = kv.getString(AUTO_ZONE) == "1") }
        forgetClock()
        step("clear the support message") {
            policy.setShortSupportMessage(admin, null)
            policy.setLongSupportMessage(admin, null)
        }
        giveUp()
    }

    /** Gives the device back. What Android keeps for an owner goes with it. */
    private fun giveUp() {
        if (held()) {
            @Suppress("DEPRECATION") // Deprecated for reasons of setup, and still the one way an owner lets go of a device.
            step("give up owning this phone") { policy.clearDeviceOwnerApp(context.packageName) }
        }
    }

    // As settings an owner may write, and not with setAutoTimeEnabled: Android 16 keeps that as a policy of the owner's, and
    // switches the automatic clock off when the owner goes, whatever it was before.
    private fun clock(time: Boolean, zone: Boolean) {
        step("set the clock's automatic time to $time") { policy.setGlobalSetting(admin, Settings.Global.AUTO_TIME, if (time) "1" else "0") }
        step("set the clock's automatic zone to $zone") { policy.setGlobalSetting(admin, Settings.Global.AUTO_TIME_ZONE, if (zone) "1" else "0") }
    }

    private fun forgetClock() {
        kv.putString(AUTO_TIME, null)
        kv.putString(AUTO_ZONE, null)
    }

    private fun global(name: String): String = Settings.Global.getString(context.contentResolver, name) ?: "1"

    private inline fun step(what: String, act: () -> Unit) {
        try {
            act()
        } catch (error: RuntimeException) {
            Log.w(TAG, "Android would not $what", error)
        }
    }

    companion object {
        private const val TAG = "IntenticRules"
        private const val AUTO_TIME = "clock.auto"
        private const val AUTO_ZONE = "clock.zone"

        /** Android shows this (cut at 200 characters) wherever it refuses something for this app: an app, and a setting alike. */
        private const val SUPPORT = "This phone is managed: a rule closes this app, or keeps this setting as it is. Open Intentic Device to read every rule and until when it holds, and to ask for more time."

        /** Starting without this app, another user it does not run for, and wiping it away from Settings; and the clock, which rules are told by. */
        val RESTRICTIONS: List<String> = listOfNotNull(
            UserManager.DISALLOW_SAFE_BOOT,
            UserManager.DISALLOW_ADD_USER,
            UserManager.DISALLOW_FACTORY_RESET,
            if (Build.VERSION.SDK_INT >= 28) UserManager.DISALLOW_CONFIG_DATE_TIME else null,
        )
    }
}
