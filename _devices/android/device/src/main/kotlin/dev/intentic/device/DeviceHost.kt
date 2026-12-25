package dev.intentic.device

import android.app.Activity
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import dev.intentic.device.store.Pairing
import dev.intentic.device.ui.Look
import dev.intentic.device.ui.PlainLook

/**
 * What the app carrying this library tells it about itself. Two apps carry it: Intentic Device (`_devices/android/app`)
 * and the editor's own app (`_editor/android-app`), each downloaded from intentic.dev or from the store. The phone's side of the sandbox (the wire, the gate, the tools, pairing, the screens) is the same code in both; what differs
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

    /** Touch, rules and the updater, in a build that carries them; [DeviceControl.None] in one that does not. */
    val control: DeviceControl get() = DeviceControl.None

    /** Where a build that updates itself asks for a newer one: the address of its release manifest. Null when a store updates it. */
    val updateManifest: String? get() = null

    /**
     * The token the sandbox wakes this phone with through the platform's push relay (`facts.wake.fcm`), or null when this
     * build cannot be woken. Each app keeps its own Firebase Messaging; a `kind: "wake"` message it receives goes to
     * [IntenticDevice.woken].
     */
    fun wakeToken(): String?

    /** How the app draws, so the phone's own screens look like the rest of it. */
    val look: Look get() = PlainLook

    /** The sandbox at [url] by the name its owner gave it, or null when this app does not know it: its address stands in. */
    fun sandboxName(url: String): String? = null

    /** The page with this phone's switches in the sandbox it is paired with, or null in an app that cannot open one. */
    fun sandboxCard(context: Context, pairing: Pairing): Intent? = null

    /** The sandboxes this app connects the phone to in a press, the one it has open first; none where only a pairing code does. */
    fun doors(context: Context): List<Door> = emptyList()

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

    /** A sandbox by its name, and the page there that connects this phone. */
    data class Door(val sandbox: String, val open: Intent)

    /** A watch this phone can reach. */
    data class Watch(val id: String, val name: String)
}
