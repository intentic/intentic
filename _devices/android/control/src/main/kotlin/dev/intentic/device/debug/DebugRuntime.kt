package dev.intentic.device.debug

import android.app.Activity
import android.app.Application
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import androidx.appcompat.app.AlertDialog
import androidx.core.content.pm.PackageInfoCompat
import dev.intentic.device.Graph
import dev.intentic.device.R
import dev.intentic.device.adb.AdbShell
import dev.intentic.device.adb.WirelessDebugging
import dev.intentic.device.link.OkHttpSockets
import dev.intentic.device.protocol.PhoneWire
import dev.intentic.device.store.PrefsKeyValue
import dev.intentic.device.tools.Tool
import dev.intentic.device.tools.ToolDeps
import dev.intentic.device.tools.ToolFailed
import dev.intentic.device.touch.TouchRuntime
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.File
import java.io.IOException

/**
 * Installing and debugging the agent's own apps on this phone, with no computer beside it: the tools ([DebugEnv]) wired to
 * wireless debugging ([WirelessDebugging]), and the person's way in and out of it. Phones only, from Android 11, which is the
 * first a phone can debug itself on.
 */
object DebugRuntime : DebugPort {
    val supported: Boolean get() = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && !Graph.watch

    // The preferences a start of the app reads anyway.
    private val kv by lazy { PrefsKeyValue(Graph.appContext().getSharedPreferences("intentic_device", Context.MODE_PRIVATE)) }
    private val apps by lazy { AgentApps(kv) }
    private val http by lazy { OkHttpSockets.client() }

    val wireless: WirelessDebugging by lazy { WirelessDebugging(Graph.appContext(), kv) }

    fun start(app: Application) {
        if (!supported) {
            return
        }
        // An app that was ended with wireless debugging on for its agent puts it back now.
        wireless.switchOffOurs()
        sweep(app)
    }

    fun tools(deps: ToolDeps): List<Tool> {
        if (!supported) {
            return emptyList()
        }
        val env = DebugEnv(this, apps, deps.scopes, TouchRuntime.confirmations, { Graph.managedBy() != null }, { Graph.appContext().packageName }, ::question)
        return listOf(InstallAppTool(env), RunAppTool(env), AppLogsTool(env))
    }

    /** The phone left its sandbox, or the person turned this off: the way in and what was installed through it are forgotten. */
    fun forget() {
        if (supported) {
            wireless.forget()
            apps.clear()
        }
    }

    // --- the phone, for the tools ---------------------------------------------------------------------------------------

    override val paired: Boolean get() = wireless.paired

    override fun <T> through(work: (AdbShell) -> T): T {
        hold()
        return wireless.through(work)
    }

    override fun app(pkg: String): DebugApp? {
        val packages = Graph.appContext().packageManager
        val info = try {
            packages.getApplicationInfo(pkg, 0)
        } catch (missing: PackageManager.NameNotFoundException) {
            return null
        }
        val launcher = packages.getLaunchIntentForPackage(pkg)?.component
        return DebugApp(
            pkg = pkg,
            label = info.loadLabel(packages).toString(),
            uid = info.uid,
            debuggable = info.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0,
            system = info.flags and ApplicationInfo.FLAG_SYSTEM != 0,
            launcher = launcher?.flattenToString(),
            process = launcher?.let { packages.getActivityInfo(it, 0).processName } ?: info.processName,
        )
    }

    override fun collect(ticket: String): File {
        val pairing = Graph.pairings.get() ?: throw ToolFailed("This phone is not connected to a sandbox any more.")
        val request = Request.Builder().url(PhoneWire.fileUrl(pairing.sandboxUrl)).header("Authorization", "Bearer ${pairing.token}")
            .post(JSONObject().put("ticket", ticket).toString().toRequestBody("application/json; charset=utf-8".toMediaType())).build()
        hold()
        val file = File(folder(Graph.appContext()), "${System.nanoTime()}.apk")
        try {
            http.newCall(request).execute().use { response ->
                if (!response.isSuccessful) {
                    val said = runCatching { JSONObject(response.body.string()).optString("error") }.getOrNull().orEmpty()
                    throw ToolFailed("The sandbox did not hand the file over: ${said.ifEmpty { "HTTP ${response.code}" }}")
                }
                val size = response.body.contentLength()
                val room = file.parentFile!!.usableSpace
                if (size * 2 > room) {
                    throw ToolFailed("The phone has ${room / 1_048_576} MB free, too little to install an app of ${size / 1_048_576} MB.")
                }
                file.outputStream().use { response.body.byteStream().copyTo(it) }
            }
        } catch (error: IOException) {
            file.delete()
            throw ToolFailed("The file did not arrive whole: ${error.message ?: "the connection ended"}. Try again.")
        } catch (error: ToolFailed) {
            file.delete()
            throw error
        }
        return file
    }

    override fun read(file: File): Apk? {
        val packages = Graph.appContext().packageManager
        val info = packages.getPackageArchiveInfo(file.path, 0) ?: return null
        val app = info.applicationInfo ?: return null
        // Its label is read out of its own resources, which Android looks for where these say it is.
        app.sourceDir = file.path
        app.publicSourceDir = file.path
        // The file's own words, on their way into a question to the person: one short line of them.
        val label = app.loadLabel(packages).toString().replace(Regex("\\s+"), " ").trim().take(MAX_LABEL)
        return Apk(info.packageName, label, "version ${info.versionName ?: "?"} (${PackageInfoCompat.getLongVersionCode(info)})")
    }

    override fun locked(): Boolean = Graph.appContext().getSystemService(KeyguardManager::class.java).isKeyguardLocked

    /** Keeps the phone awake and connected for one long step of a call: the link closes on its own while nothing is asked. */
    private fun hold() {
        Graph.awake.hold(LONGEST_CALL_MS)
        Graph.link.activity()
    }

    private fun folder(context: Context): File = File(context.cacheDir, "installs").apply { mkdirs() }

    /** An APK whose install was cut short stays behind: nothing installs as the app starts, so whatever is there goes. */
    private fun sweep(context: Context) = Thread({ File(context.cacheDir, "installs").listFiles()?.forEach { it.delete() } }, "intentic-installs-sweep").start()

    private fun question(act: DebugAct, label: String, detail: String): Pair<String, String> {
        val context = Graph.appContext()
        val title = when (act) {
            DebugAct.INSTALL -> R.string.device_debug_ask_install
            DebugAct.UPDATE -> R.string.device_debug_ask_update
            DebugAct.START -> R.string.device_ask_open
            DebugAct.STOP -> R.string.device_debug_ask_stop
        }
        return context.getString(title, label) to context.getString(R.string.device_debug_ask_text, detail)
    }

    // --- the person's way in and out ------------------------------------------------------------------------------------

    /** The row of the phone's screen was pressed: set it up, or turn it off. */
    fun pressed(activity: Activity) = if (paired) askToEnd(activity) else askToBegin(activity)

    private fun askToBegin(activity: Activity) {
        val developer = Settings.Global.getInt(activity.contentResolver, Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0) == 1
        val steps = activity.getString(if (developer) R.string.device_debug_steps else R.string.device_debug_developer)
        AlertDialog.Builder(activity)
            .setTitle(R.string.device_debug_title)
            .setMessage("${activity.getString(R.string.device_debug_body)}\n\n$steps")
            .setPositiveButton(R.string.device_open_settings) { _, _ ->
                if (developer) {
                    PairingService.begin(activity)
                    // A task of its own, so the app's icon goes on leading to the app while the settings are open.
                    activity.startActivity(developerOptions().addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                } else {
                    activity.startActivity(Intent(Settings.ACTION_DEVICE_INFO_SETTINGS))
                }
            }
            .setNegativeButton(R.string.device_cancel, null)
            .show()
    }

    /** Developer options, scrolled to its wireless debugging row where the phone's Settings knows how. */
    private fun developerOptions(): Intent {
        val row = Bundle().apply { putString(ROW, "toggle_adb_wireless") }
        return Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS).putExtra(ROW, "toggle_adb_wireless").putExtra(":settings:show_fragment_args", row)
    }

    private fun askToEnd(activity: Activity) {
        AlertDialog.Builder(activity)
            .setTitle(R.string.device_debug_end)
            .setMessage(R.string.device_debug_end_body)
            .setPositiveButton(R.string.device_debug_end_yes) { _, _ ->
                forget()
                Graph.log.event("The owner stopped the agent installing and debugging apps")
                Graph.changes.fire()
            }
            .setNegativeButton(R.string.device_cancel, null)
            .show()
    }

    private const val ROW = ":settings:fragment_args_key"
    private const val MAX_LABEL = 60
    private const val LONGEST_CALL_MS = 6 * 60_000L
}
