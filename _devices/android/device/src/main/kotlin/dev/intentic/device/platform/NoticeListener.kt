package dev.intentic.device.platform

import android.app.Notification
import android.content.pm.PackageManager
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.util.Log
import dev.intentic.device.Graph
import dev.intentic.device.tools.NoticeRecord
import java.util.concurrent.ConcurrentHashMap

/**
 * Notification access, which the person switches on in Android's settings. While it is connected this records what other
 * apps post (never this app's own) into the notice log, which the `notifications` tool reads when its switch is on. A
 * build that holds rules also compares each one with the phrases its policy watches for ([dev.intentic.device.rules.PhoneRules.noticed]),
 * on the phone. It does nothing else: it never dismisses, replies to or acts on a notification.
 */
class NoticeListener : NotificationListenerService() {
    private val labels = ConcurrentHashMap<String, String>()

    override fun onListenerConnected() {
        labels.clear()
        val showing = try {
            activeNotifications?.map(::record).orEmpty()
        } catch (error: RuntimeException) {
            Log.w(TAG, "could not read the notifications showing", error)
            emptyList()
        }
        Graph.notices.connect(showing)
        Graph.changes.fire()
    }

    override fun onListenerDisconnected() {
        labels.clear()
        Graph.notices.disconnect()
        Graph.changes.fire()
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) {
        val record = record(sbn)
        Graph.notices.posted(record)
        Graph.rules?.noticed(record)
    }

    override fun onNotificationRemoved(sbn: StatusBarNotification) {
        Graph.notices.removed(sbn.key)
    }

    private fun record(sbn: StatusBarNotification): NoticeRecord {
        val notification = sbn.notification
        val extras = notification.extras
        val title = (extras?.getCharSequence(Notification.EXTRA_TITLE_BIG) ?: extras?.getCharSequence(Notification.EXTRA_TITLE))?.toString().orEmpty()
        val text = (extras?.getCharSequence(Notification.EXTRA_BIG_TEXT) ?: extras?.getCharSequence(Notification.EXTRA_TEXT))?.toString().orEmpty()
        return NoticeRecord(sbn.key, sbn.packageName, labelOf(sbn.packageName), title, text, sbn.postTime, notification.category)
    }

    // An app Android hides from this one (package visibility) is named by its package.
    private fun labelOf(pkg: String): String {
        labels[pkg]?.let { return it }
        val resolved = try {
            packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
        } catch (error: PackageManager.NameNotFoundException) {
            pkg
        }
        if (labels.size < MAX_LABELS) {
            labels[pkg] = resolved
        }
        return resolved
    }

    private companion object {
        const val TAG = "IntenticNotices"
        const val MAX_LABELS = 256
    }
}
