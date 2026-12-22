package dev.intentic.device.rules

import android.Manifest
import android.app.admin.DevicePolicyManager
import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.UserManager
import android.provider.Settings
import android.util.Log
import dev.intentic.device.Graph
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
        val kept = intentic()
        for (app in kept) {
            step("keep $app installed") { policy.setUninstallBlocked(admin, app, true) }
            notifications(app, DevicePolicyManager.PERMISSION_GRANT_STATE_GRANTED)
        }
        if (Build.VERSION.SDK_INT >= 30) {
            step("keep $kept running") { policy.setUserControlDisabledPackages(admin, kept) }
        }
        // As it was before, so letting go puts it back. Read once: a second lock must not remember the first one's work.
        // The time last, since it is what says both are written.
        if (kv.getString(AUTO_TIME) == null) {
            kv.putString(AUTO_ZONE, global(Settings.Global.AUTO_TIME_ZONE))
            kv.putString(AUTO_TIME, global(Settings.Global.AUTO_TIME))
        }
        clock(time = true, zone = true)
        explain(null)
    }

    /** What Android shows wherever it refuses something for this app; it cuts the short one at 200 characters. [first] is what is most worth reading. */
    fun explain(first: String?) {
        val open = "Open ${Graph.appName} to"
        val always = "This phone is managed: a rule closes this app, or keeps this setting as it is. $open read every rule and until when it holds, and to ask for more time."
        val more = " $open ask for more time."
        step("say why something is refused") {
            policy.setShortSupportMessage(admin, if (first == null) Texts.cut(always, SHORT_CHARS) else Texts.cut(first, SHORT_CHARS - more.length) + more)
            policy.setLongSupportMessage(admin, listOfNotNull(first, always).joinToString(" "))
        }
    }

    /**
     * This app and the other Intentic app, where it is installed: one holds the phone to its rules, the other is where its
     * user and their agent talk. Neither is worth much on a phone that can drop or silence the other.
     */
    private fun intentic(): List<String> =
        (listOf(context.packageName) + INTENTIC).distinct().filter {
            try {
                context.packageManager.getPackageInfo(it, 0)
                true
            } catch (ignored: PackageManager.NameNotFoundException) {
                false
            }
        }

    /** From Android 13 on, whether an app may notify is a permission, and one the owner sets is not the user's to take back. */
    private fun notifications(app: String, state: Int) {
        if (Build.VERSION.SDK_INT >= 33) {
            step("settle notifications of $app") { policy.setPermissionGrantState(admin, app, Manifest.permission.POST_NOTIFICATIONS, state) }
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
        for (app in intentic()) {
            step("let $app be removed") { policy.setUninstallBlocked(admin, app, false) }
            notifications(app, DevicePolicyManager.PERMISSION_GRANT_STATE_DEFAULT)
        }
        if (Build.VERSION.SDK_INT >= 30) {
            step("let these apps be stopped") { policy.setUserControlDisabledPackages(admin, emptyList()) }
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

        private const val SHORT_CHARS = 200

        /** The two apps that carry this library (`_devices/android/app`, `_editor/android-app`). */
        val INTENTIC = listOf("dev.intentic.device", "dev.intentic.app")

        /** Starting without this app, another user it does not run for, and wiping it away from Settings; and the clock, which rules are told by. */
        val RESTRICTIONS: List<String> = listOfNotNull(
            UserManager.DISALLOW_SAFE_BOOT,
            UserManager.DISALLOW_ADD_USER,
            UserManager.DISALLOW_FACTORY_RESET,
            if (Build.VERSION.SDK_INT >= 28) UserManager.DISALLOW_CONFIG_DATE_TIME else null,
        )
    }
}
