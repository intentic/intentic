package dev.intentic.device.platform

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager
import android.os.Build
import dev.intentic.device.DeviceHost
import dev.intentic.device.protocol.Battery
import dev.intentic.device.protocol.FactsJson
import dev.intentic.device.protocol.PhoneSnapshot
import dev.intentic.device.protocol.PhoneWire
import dev.intentic.device.store.AppAllowList
import dev.intentic.device.store.FolderStore
import dev.intentic.device.store.Settings
import dev.intentic.device.tools.NoticeLog
import dev.intentic.device.tools.ScreenCapture
import org.json.JSONObject
import java.util.Locale

/** What this phone reports as PhoneFacts. */
class DeviceFacts(
    private val context: Context,
    private val settings: Settings,
    private val folders: FolderStore,
    private val allowList: AppAllowList,
    private val notices: NoticeLog,
    private val form: Form,
    private val host: DeviceHost,
) {
    fun json(): JSONObject = FactsJson.of(snapshot())

    fun snapshot(): PhoneSnapshot =
        PhoneSnapshot(
            device = name(form),
            androidRelease = Build.VERSION.RELEASE,
            sdk = Build.VERSION.SDK_INT,
            build = host.build,
            paused = settings.paused,
            // True only while the person has the touch service switched on and Android has bound it; a store build has none.
            accessibility = host.control.accessibilityBound(),
            // True only while notification access is switched on and Android has connected the listener.
            notifications = notices.connected,
            screenCapture = ScreenCapture.mode(host.control.accessibilityBound(), Build.VERSION.SDK_INT, form == Form.WATCH),
            folders = folders.all(),
            apps = allowList.all(),
            battery = battery(),
            fcmToken = host.wakeToken(),
            features = commonFeatures(form) + host.control.features,
            form = if (form == Form.WATCH) form.key else null,
            rules = host.control.rules(form == Form.WATCH)?.facts(),
            debugging = host.control.debugging(),
        )

    /** What every build answers here: a watch has no folders, no notification access to read with, and shows nobody its screen. */
    private fun commonFeatures(form: Form): List<String> =
        if (form == Form.WATCH) listOf("screenshot", "apps", "clipboard") else listOf("screenshot", "files", "apps", "clipboard", "notifications", PhoneWire.REMOTE_FEATURE)

    private fun battery(): Battery? {
        val sticky = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return null
        val level = sticky.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = sticky.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        if (level < 0 || scale <= 0) {
            return null
        }
        val status = sticky.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        return Battery(level * 100 / scale, status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL)
    }

    companion object {
        /** "Google Pixel 8": the maker and the model, without saying the maker twice. */
        fun name(form: Form): String {
            val maker = Build.MANUFACTURER.orEmpty().trim()
            val model = Build.MODEL.orEmpty().trim()
            return when {
                model.isEmpty() -> maker.ifEmpty { if (form == Form.WATCH) "Wear OS watch" else "Android phone" }
                maker.isEmpty() || model.startsWith(maker, ignoreCase = true) -> model
                else -> maker.replaceFirstChar { it.titlecase(Locale.ROOT) } + " " + model
            }
        }
    }
}
