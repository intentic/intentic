package dev.intentic.device.rules

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.provider.Settings
import android.util.Log
import dev.intentic.device.touch.ServiceSetting
import dev.intentic.device.touch.TouchService

/**
 * The accessibility services a managed phone's rules and agent work with, switched back on by this app when somebody switches
 * them off.
 * Android gives that to an app that holds WRITE_SECURE_SETTINGS, which nobody can tap Allow for: a computer grants it once,
 * as the phone is set up (README, "Keeping the services on"). Without it a service that is switched off stays off, and the
 * manager is told. Called only while the phone is managed, and other apps' services are never touched. Notification access
 * is not among them: Android keeps that list where only its own settings and a computer can write.
 */
class KeptServices(private val context: Context) {
    fun may(): Boolean = context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

    fun switchOn() {
        if (!may()) {
            return
        }
        write {
            val now = Settings.Secure.getString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
            ServiceSetting.with(now, context.packageName, listOf(TouchService::class.java.name, ListenService::class.java.name))
                ?.let { Settings.Secure.putString(context.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, it) }
        }
        write { if (Settings.Secure.getInt(context.contentResolver, Settings.Secure.ACCESSIBILITY_ENABLED, 0) != 1) Settings.Secure.putInt(context.contentResolver, Settings.Secure.ACCESSIBILITY_ENABLED, 1) }
    }

    private inline fun write(act: () -> Unit) {
        try {
            act()
        } catch (refused: SecurityException) {
            Log.w("IntenticRules", "Android would not switch a service on", refused)
        }
    }
}
