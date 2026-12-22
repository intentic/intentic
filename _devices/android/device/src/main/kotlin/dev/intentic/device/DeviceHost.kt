package dev.intentic.device

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.widget.LinearLayout
import androidx.core.app.NotificationCompat
import dev.intentic.device.rules.PhoneRules
import dev.intentic.device.tools.ScreenPort
import dev.intentic.device.tools.Tool
import dev.intentic.device.tools.ToolDeps
import dev.intentic.device.ui.Ui

/**
 * What the app carrying this library tells it about itself. Two apps carry it: Intentic Device (`_devices/android/app`,
 * downloaded from intentic.dev or from the store) and the editor's own app (`_editor/android-app`, from the store). The
 * phone's side of the sandbox (the wire, the gate, the tools, pairing, the screens) is the same code in both; what differs
 * is said here.
 */
interface DeviceHost {
    /** How the person knows the app, in the screens and notifications: "Intentic Device", "intentic". */
    val appName: String

    /** The title of the phone's own screen ([dev.intentic.device.ui.MainActivity]): the app's name where it is the app's main screen. */
    val screenTitle: String get() = appName

    /** The app's version, said in the hello frame, in MCP `initialize` and on the About row. */
    val version: String

    /** `facts.build`: "direct" (downloaded from intentic.dev, can touch and type) or "play" (from the store, cannot). */
    val build: String

    /** Tool families this build answers beyond the common ones (`facts.features`). */
    val features: List<String> get() = emptyList()

    /**
     * The rules this phone holds its apps to by itself, or null in a build that cannot: the store builds carry no
     * accessibility service, so they list no `rules` feature and answer neither `setRules` nor `signals`.
     */
    val rules: PhoneRules? get() = null

    /** The self-updater the About row shows, or null when a store updates the app. */
    val updates: Updates? get() = null

    /** Tools added to the common ones (the direct build's touch tools). */
    fun tools(deps: ToolDeps): List<Tool> = emptyList()

    /** Whether an accessibility service of this app is bound now (`facts.access.accessibility`). */
    fun accessibilityBound(): Boolean = false

    /** How screenshots are taken, given the screen-sharing session the person approves. */
    fun screen(projection: ScreenPort): ScreenPort = projection

    /** Rows this app adds to "Access on this phone". */
    fun accessRows(activity: Activity, ui: Ui, content: LinearLayout) = Unit

    /**
     * The token the sandbox wakes this phone with through the platform's push relay (`facts.wake.fcm`), or null when this
     * build cannot be woken. Each app keeps its own Firebase Messaging; a `kind: "wake"` message it receives goes to
     * [IntenticDevice.woken].
     */
    fun wakeToken(): String?

    /** Wear OS: only an app that runs on a watch has it. Without it the device counts as a phone wherever it runs. */
    val wear: Wear? get() = null

    /** What a watch needs beyond a phone, which only Intentic Device carries (Wear OS libraries, the watch's own screen). */
    interface Wear {
        /** The watch's home screen, which the phone's settings screen hands over to on a watch. */
        val home: Class<out Activity>

        /** The pause switch beside the watch face shows what changed. */
        fun refresh(context: Context)

        /** Puts the agent's icon on the watch face while the "connected" notice shows; a tap on it is [touch]. */
        fun ongoing(context: Context, id: Int, builder: NotificationCompat.Builder, title: String, touch: PendingIntent)

        /** The watches connected to this phone, for a watch card's code scanned here; `why` says why there are none. */
        fun watches(activity: Activity, found: (List<Watch>, String?) -> Unit)

        /** Opens the pairing screen on [watch] with [code]; `done` gets null when it opened, else why not. */
        fun send(activity: Activity, watch: Watch, code: String, done: (String?) -> Unit)
    }

    /** A watch this phone can reach. */
    data class Watch(val id: String, val name: String)
}
