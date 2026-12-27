package dev.intentic.device.adb

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.util.Log
import dev.intentic.device.store.KeyValue
import dev.intentic.device.tools.ToolFailed
import dev.intentic.device.tools.ToolRefused
import java.io.IOException
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/**
 * This app's own way into the phone's shell, through Android's wireless debugging: the phone debugs itself, with no computer
 * and nothing leaving it. The person pairs once, with the code Android shows ([pair]).
 *
 * Wireless debugging opens a port to the Wi-Fi the phone is on, so it is on only while it is used: this switches it on for a
 * call and off once the agent has been quiet for [QUIET_MS], and leaves it alone when the person had it on themselves. That
 * takes WRITE_SECURE_SETTINGS, which pairing lets the app grant itself. Android also switches it off as the phone restarts,
 * and this is what brings it back.
 */
class WirelessDebugging(private val context: Context, private val kv: KeyValue) {
    private val finder = AdbFinder(context)
    private val main = Handler(Looper.getMainLooper())
    private val switchOff = Runnable { switchOffOurs() }

    // One call at a time: a second would find the first's port and could switch it off under it.
    private val turn = ReentrantLock()

    val paired: Boolean get() = kv.getString(DAEMON) != null

    /** Pairs over [port] with the [code] on the screen, and takes what keeps this working after a restart. */
    fun pair(port: Int, code: String) {
        kv.putString(DAEMON, AdbPairing.pair(port, code, KeystoreIdentity, NAME))
        try {
            through { it.shell("pm grant ${context.packageName} ${Manifest.permission.WRITE_SECURE_SETTINGS}") }
        } catch (error: Exception) {
            // Paired all the same: without the permission the person switches wireless debugging on, and a call says so.
            Log.w(TAG, "the app could not be let switch wireless debugging on", error)
        }
    }

    /** Runs [work] as the shell user. Throws what the agent reads when the phone's debugging daemon cannot be reached. */
    fun <T> through(work: (AdbShell) -> T): T = turn.withLock {
        val daemon = kv.getString(DAEMON) ?: throw ToolRefused(NOT_PAIRED)
        main.removeCallbacks(switchOff)
        try {
            connection(daemon).use(work)
        } catch (error: AdbNotPaired) {
            forget()
            throw ToolRefused(LAPSED)
        } catch (error: IOException) {
            throw ToolFailed("The phone's debugging service did not go through with it: ${error.message}.")
        } finally {
            main.postDelayed(switchOff, QUIET_MS)
        }
    }

    private fun connection(daemon: String): AdbConnection {
        val wasOn = on()
        if (wasOn) {
            remembered()?.let { return it }
        }
        // Android's own discovery forgets where the daemon listens once nobody has looked for some seconds, and a daemon says
        // it again only as it is switched on. So one that is on and not found is switched off and on, which also drops a
        // computer debugging this phone over Wi-Fi for that moment.
        val port = (if (wasOn) finder.port(daemon, SOON_MS) else null)
            ?: finder.port(daemon, FIND_MS) { if (wasOn) restart() else switchOn() }
            ?: throw ToolFailed(if (on()) NOT_FOUND else WENT_OFF)
        return AdbConnection.open(port, KeystoreIdentity).also { kv.putString(PORT, port.toString()) }
    }

    /** Where the last call found it, which holds for as long as wireless debugging stays on. */
    private fun remembered(): AdbConnection? {
        val port = kv.getString(PORT)?.toIntOrNull() ?: return null
        return try {
            AdbConnection.open(port, KeystoreIdentity)
        } catch (error: AdbNotPaired) {
            throw error
        } catch (moved: IOException) {
            null
        }
    }

    /** The person turned this off, or the phone left its sandbox: the key goes, so nothing gets in with it again. */
    fun forget() {
        kv.putString(DAEMON, null)
        kv.putString(PORT, null)
        switchOffOurs()
        KeystoreIdentity.forget()
    }

    /** Off again if this app switched it on, also when it was ended before it could ([dev.intentic.device.debug.DebugRuntime.start]). */
    fun switchOffOurs() {
        main.removeCallbacks(switchOff)
        if (!kv.getBoolean(OURS, false) || turn.isLocked) {
            return
        }
        kv.putBoolean(OURS, false)
        if (maySwitch()) {
            Settings.Global.putInt(context.contentResolver, SETTING, 0)
        }
    }

    private fun restart() {
        if (maySwitch()) {
            Settings.Global.putInt(context.contentResolver, SETTING, 0)
            Thread.sleep(RESTART_MS)
            Settings.Global.putInt(context.contentResolver, SETTING, 1)
        }
    }

    private fun switchOn() {
        if (!maySwitch()) {
            throw ToolFailed(OFF)
        }
        kv.putBoolean(OURS, true)
        Settings.Global.putInt(context.contentResolver, SETTING, 1)
    }

    private fun on(): Boolean = Settings.Global.getInt(context.contentResolver, SETTING, 0) == 1

    private fun maySwitch(): Boolean = context.checkSelfPermission(Manifest.permission.WRITE_SECURE_SETTINGS) == PackageManager.PERMISSION_GRANTED

    companion object {
        private const val TAG = "IntenticDebug"

        /** Settings.Global.ADB_WIFI_ENABLED, which Android's own API leaves unnamed. */
        private const val SETTING = "adb_wifi_enabled"
        private const val DAEMON = "debug.daemon"
        private const val OURS = "debug.switchedOn"
        private const val PORT = "debug.port"

        /** What Android lists among the paired devices. */
        private const val NAME = "Intentic"
        private const val SOON_MS = 3_000L
        private const val FIND_MS = 15_000L
        private const val RESTART_MS = 500L
        const val QUIET_MS = 5 * 60_000L

        private const val SET_UP = "the Intentic app on the phone, under \"Install and debug apps\", shows the way"
        const val NOT_PAIRED = "Refused: the person has not let you install and debug apps on this phone yet. They set it up once: $SET_UP. Tell them; there is no other way in."
        private const val LAPSED = "Refused: Android no longer lets the Intentic app in (its pairing was removed, or lapsed unused). The person sets it up again: $SET_UP."
        private const val OFF = "Wireless debugging is off on the phone, and the Intentic app may not switch it on. The person switches it on in Android's Developer options."
        private const val WENT_OFF =
            "Android did not keep wireless debugging on. It needs the phone on Wi-Fi, and on a Wi-Fi it does not know (on Android 11 and 12 also after each " +
                "restart) it asks the person on the phone first. Ask them to tick \"Always allow on this network\" there and allow it, then try again."
        private const val NOT_FOUND = "Wireless debugging is on, but the phone's debugging service did not answer. Try once more in a moment."
    }
}
