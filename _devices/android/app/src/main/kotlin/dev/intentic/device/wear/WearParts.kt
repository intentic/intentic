package dev.intentic.device.wear

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import androidx.core.app.NotificationCompat
import androidx.wear.ongoing.OngoingActivity
import androidx.wear.ongoing.Status
import dev.intentic.device.DeviceHost
import dev.intentic.device.R
import dev.intentic.device.ui.WatchActivity

/** Intentic Device's Wear OS half, which the :device library reaches through [DeviceHost.Wear]. */
object WearParts : DeviceHost.Wear {
    override val home: Class<out Activity> = WatchActivity::class.java

    override fun refresh(context: Context) = PauseWearTile.refresh(context)

    override fun ongoing(context: Context, id: Int, builder: NotificationCompat.Builder, title: String, touch: PendingIntent) {
        OngoingActivity.Builder(context, id, builder)
            .setStaticIcon(R.drawable.device_stat_agent)
            .setTouchIntent(touch)
            .setStatus(Status.Builder().addTemplate(title).build())
            .build()
            .apply(context)
    }

    override fun watches(activity: Activity, found: (List<DeviceHost.Watch>, String?) -> Unit) = WatchHandoff.watches(activity, found)

    override fun send(activity: Activity, watch: DeviceHost.Watch, code: String, done: (String?) -> Unit) = WatchHandoff.send(activity, watch, code, done)
}
