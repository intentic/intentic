package dev.intentic.device.ui

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import android.widget.LinearLayout
import androidx.appcompat.app.AlertDialog
import androidx.core.app.NotificationManagerCompat
import dev.intentic.device.Graph
import dev.intentic.device.R
import dev.intentic.device.platform.NoticeListener

/** The ways into the settings only Android can switch on for this app: notification access, and the touch service. */
object AccessRows {
    /** Whether the person switched notification access on for this app, which is not the same moment Android connects it. */
    fun notificationAccessOn(activity: Activity): Boolean = NotificationManagerCompat.getEnabledListenerPackages(activity).contains(activity.packageName)

    fun openNotificationAccess(activity: Activity) {
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                activity.startActivity(
                    Intent(Settings.ACTION_NOTIFICATION_LISTENER_DETAIL_SETTINGS)
                        .putExtra(Settings.EXTRA_NOTIFICATION_LISTENER_COMPONENT_NAME, ComponentName(activity, NoticeListener::class.java).flattenToString()),
                )
                return
            } catch (error: ActivityNotFoundException) {
                // Fall through to the list.
            }
        }
        activity.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS))
    }

    /** Says what is about to be given and where Android keeps its switch, then opens it with [open]. */
    fun explain(activity: Activity, title: String, body: String, open: () -> Unit) {
        val dialog = AlertDialog.Builder(activity)
            .setTitle(title)
            .setMessage(if (restricted()) "$body\n\n${activity.getString(R.string.device_restricted)}" else body)
            .setPositiveButton(R.string.device_open_settings) { _, _ -> open() }
            .setNegativeButton(R.string.device_cancel, null)
        if (restricted()) dialog.setNeutralButton(R.string.device_app_info) { _, _ -> openAppInfo(activity) }
        dialog.show()
    }

    /** The same said on a screen, under a switch that is off: the rules' screens. */
    fun restrictedSettings(activity: Activity, ui: Ui, content: LinearLayout) {
        if (restricted()) {
            content.addView(ui.action(activity.getString(R.string.device_restricted), activity.getString(R.string.device_app_info)) { openAppInfo(activity) })
        }
    }

    // For an app installed from outside the Play Store, Android 13 and later block the accessibility and notification-access
    // switches until the person allows restricted settings in App info. Whether they have is not something an app can ask.
    private fun restricted(): Boolean = Build.VERSION.SDK_INT >= 33 && Graph.host.build == "direct"

    private fun openAppInfo(activity: Activity) =
        activity.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:${activity.packageName}")))
}
