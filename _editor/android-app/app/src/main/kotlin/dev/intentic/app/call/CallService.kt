package dev.intentic.app.call

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat
import dev.intentic.app.R
import dev.intentic.app.push.Shade

/**
 * What lets a call go on with the phone dark or another app in front: a foreground service of the types the call uses, so
 * Android keeps the process and leaves it the microphone and the camera, and the notification that says so, with Hang up.
 * It holds nothing of the call itself ([OnCall]). Neither type may be claimed before its permission is given (Android 14
 * on), so a call that has neither yet runs as the page alone does, until the page is let to use one ([OnCall.allowed]).
 */
class CallService : Service() {
    private var up = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == HANG_UP) OnCall.hangUp()
        val call = OnCall.call
        if (call == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        try {
            ServiceCompat.startForeground(this, ID, notification(call), typesOf(call.video, holds(this, Manifest.permission.RECORD_AUDIO), holds(this, Manifest.permission.CAMERA)))
            up = true
        } catch (error: RuntimeException) {
            // Out of sight Android hands out neither the microphone nor the camera anew: what the service has, it keeps.
            Log.w("IntenticCall", "the call's service was refused", error)
            if (!up) stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun notification(call: OnCall.Call): Notification {
        channel(this)
        val hangUp = PendingIntent.getService(this, 0, Intent(this, CallService::class.java).setAction(HANG_UP), PendingIntent.FLAG_IMMUTABLE)
        val back = PendingIntent.getActivity(this, 0, Intent(this, ReturnActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE)
        val name = call.name.ifEmpty { getString(R.string.app_name) }
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.glyph_robot)
            .setColor(Shade.BRAND)
            .setContentTitle(name)
            .setContentText(getString(ONGOING))
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setOngoing(true)
            .setSilent(true)
            .setWhen(call.since)
            .setUsesChronometer(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(back)
            .setStyle(NotificationCompat.CallStyle.forOngoingCall(Person.Builder().setName(name).setImportant(true).build(), hangUp).setIsVideo(call.video))
            .build()
    }

    companion object {
        private const val ID = 2
        private const val CHANNEL = "call"
        private const val HANG_UP = "dev.intentic.app.call.HANG_UP"
        private val ONGOING = androidx.core.R.string.call_notification_ongoing_text

        /**
         * Brings the service to what [OnCall] says now. Started plainly rather than as a foreground one: a call begins under
         * a press on this phone's screen, and Android ends an app whose promised foreground service is refused.
         */
        fun sync(context: Context) {
            val service = Intent(context, CallService::class.java)
            val call = OnCall.call
            if (call == null || typesOf(call.video, holds(context, Manifest.permission.RECORD_AUDIO), holds(context, Manifest.permission.CAMERA)) == 0) {
                context.stopService(service)
                return
            }
            try {
                context.startService(service)
            } catch (error: IllegalStateException) {
                Log.w("IntenticCall", "the call's service cannot start out of sight", error)
            }
        }

        /** The service's types for a call: the microphone it may use, and in a video call the camera. None while it may use neither. */
        internal fun typesOf(video: Boolean, microphone: Boolean, camera: Boolean): Int =
            (if (microphone) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0) or
                (if (video && camera) ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA else 0)

        private fun holds(context: Context, permission: String) = context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

        /** Quiet: it is said by the call itself. Named by Android's own words for it, as [Ringing]'s is. */
        fun channel(context: Context) {
            context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
                NotificationChannel(CHANNEL, context.getString(ONGOING), NotificationManager.IMPORTANCE_LOW),
            )
        }
    }
}
