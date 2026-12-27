package dev.intentic.device.debug

import dev.intentic.device.adb.AdbConnection.Companion.quoted
import dev.intentic.device.adb.AdbShell
import dev.intentic.device.adb.WirelessDebugging
import dev.intentic.device.policy.Confirm
import dev.intentic.device.policy.Scopes
import dev.intentic.device.policy.Switch
import dev.intentic.device.store.KeyValue
import dev.intentic.device.tools.Effect
import dev.intentic.device.tools.Schemas
import dev.intentic.device.tools.Tool
import dev.intentic.device.tools.ToolFailed
import dev.intentic.device.tools.ToolRefused
import dev.intentic.device.tools.ToolResult
import dev.intentic.device.touch.Answer
import dev.intentic.device.touch.AppPolicy
import dev.intentic.device.touch.Confirmations
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** What an APK says it is. */
data class Apk(val pkg: String, val label: String, val version: String)

/** An app on the phone. [launcher] is what its icon opens, as `package/activity`, in [process]; null when it has none. */
data class DebugApp(
    val pkg: String,
    val label: String,
    val uid: Int,
    val debuggable: Boolean,
    val system: Boolean,
    val launcher: String?,
    val process: String = pkg,
)

/** What the debugging tools need of the phone. [DebugRuntime] is Android's; a test supplies its own. */
interface DebugPort {
    /** The person paired this app with the phone's wireless debugging, which is the way to its shell. */
    val paired: Boolean

    fun <T> through(work: (AdbShell) -> T): T

    fun app(pkg: String): DebugApp?

    /** The file the sandbox put aside under [ticket], on this phone. */
    fun collect(ticket: String): File

    /** What [file] installs, or null when Android reads no app in it. */
    fun read(file: File): Apk?

    /** The phone shows its lock screen, over whatever is opened now. */
    fun locked(): Boolean
}

/** The apps the agent installed here, which are the ones it may open, stop and read the logs of. Emptied with the pairing. */
class AgentApps(private val kv: KeyValue) {
    @Synchronized
    fun all(): Set<String> = JSONArray(kv.getString(KEY) ?: "[]").let { list -> (0 until list.length()).map(list::getString).toSet() }

    @Synchronized
    fun add(pkg: String) = kv.putString(KEY, JSONArray((all() + pkg).sorted()).toString())

    @Synchronized
    fun clear() = kv.putString(KEY, null)

    private companion object {
        const val KEY = "debug.apps"
    }
}

/** What the person is asked before the agent does it. */
enum class DebugAct { INSTALL, UPDATE, START, STOP }

/**
 * What the three tools share: the phone, the apps that are the agent's, and who is asked first.
 *
 * The phone's shell could do anything to any app, so what the agent is given is three things to its own: an app it installed
 * here, or one built for debugging, which only a developer has. It never gets a command line.
 */
class DebugEnv(
    private val port: DebugPort,
    private val apps: AgentApps,
    private val scopes: () -> Scopes?,
    private val confirmations: Confirmations,
    private val managed: () -> Boolean,
    private val ownPackage: () -> String,
    private val question: (act: DebugAct, label: String, detail: String) -> Pair<String, String>,
    val sleep: (Long) -> Unit = { Thread.sleep(it) },
) : DebugPort by port {
    /** Before a file is fetched or the person is asked anything. A managed phone's user cannot say no to its agent, so nothing is done there at all. */
    fun requireLetIn() {
        if (managed()) {
            throw ToolRefused("Refused: this phone is managed, and apps are not installed or debugged on a managed phone.")
        }
        if (!port.paired) {
            throw ToolRefused(WirelessDebugging.NOT_PAIRED)
        }
    }

    /** The app the agent named, if it is one of its own; a refusal it can act on otherwise. */
    fun mine(pkg: String): DebugApp {
        requireLetIn()
        val app = port.app(pkg) ?: throw ToolFailed("There is no app \"$pkg\" on this phone. install_app puts one there.")
        if (isIntentic(pkg) || app.system || !(app.debuggable || pkg in apps.all())) {
            throw ToolRefused("Refused: ${app.label} ($pkg) is not an app you installed here or one built for debugging, and those are the only ones you may open, stop or read the logs of.")
        }
        return app
    }

    /** This app, or the other Intentic one: an agent that could replace either would be answering its own questions. */
    fun isIntentic(pkg: String): Boolean = pkg == ownPackage() || pkg in AppPolicy.INTENTIC

    fun installed(pkg: String) = apps.add(pkg)

    /** Asks as the card says: "always" before each act, "sensitive" before an app that is not the agent's yet, "never" not at all. */
    fun confirm(act: DebugAct, label: String, detail: String, pkg: String) {
        val asks = when (scopes()?.confirm ?: Confirm.ALWAYS) {
            Confirm.ALWAYS -> true
            Confirm.SENSITIVE -> (act == DebugAct.INSTALL || act == DebugAct.UPDATE) && pkg !in apps.all()
            Confirm.NEVER -> false
        }
        if (!asks) {
            return
        }
        val (title, text) = question(act, label, detail)
        when (confirmations.ask(title, text)) {
            Answer.ALLOWED -> Unit
            Answer.DENIED -> throw ToolRefused("The person said no on the phone, so nothing was done.")
            Answer.NO_ANSWER -> throw ToolRefused("The person did not answer on the phone within a minute, so that counts as no and nothing was done. Ask them in chat before trying again.")
            Answer.PAUSED -> throw ToolRefused("The person paused the agent on this phone.")
        }
    }

    /** The end of what [app] wrote to the phone's log, its crashes among it. */
    fun logs(shell: AdbShell, app: DebugApp, lines: Int, priority: String, tag: String?): String {
        val filter = if (tag == null) quoted("*:$priority") else "${quoted("$tag:$priority")} ${quoted("*:S")}"
        val said = shell.shell("logcat -d -v threadtime --uid=${app.uid} $filter | grep -v '^--------- ' | tail -n $lines")
        if (said.stdout.isBlank() && said.stderr.isNotBlank()) {
            throw ToolFailed("Android would not show the log: ${said.stderr.trim().take(500)}")
        }
        return said.stdout.trim()
    }

    companion object {
        /** `tools/list`'s word for the app each tool acts on. */
        fun appArgument() = Schemas.string("The app's package name, for example com.example.app.")
    }
}

/** `install_app`: an APK from the sandbox, onto the phone. */
class InstallAppTool(private val env: DebugEnv) : Tool {
    override val name = "install_app"
    override val description =
        "Install an app you built, from one .apk file in the sandbox, with no computer beside the phone. A newer build of the same app " +
            "replaces it and keeps its data. The person is asked on the phone before an app that is new here. Then run_app opens it and app_logs " +
            "reads what it wrote. An .aab or a set of split APKs is not one: build a single APK."
    override val inputSchema = Schemas.obj(
        "path" to Schemas.string("The .apk file in the sandbox."),
        "ticket" to Schemas.string("Added by the sandbox. Never set it yourself."),
        required = listOf("path"),
    )
    override val effect = Effect.WRITE
    override val needs = Switch.DEBUG

    override fun call(args: JSONObject): ToolResult {
        env.requireLetIn()
        // Out of the call, so the activity log does not keep it.
        val ticket = (args.remove("ticket") as? String).orEmpty().ifEmpty { throw ToolFailed("The sandbox did not hand the file over: it is older than this app. Update the sandbox.") }
        val file = env.collect(ticket)
        try {
            val apk = env.read(file) ?: throw ToolFailed("Android reads no app in that file. It has to be one .apk, not an .aab, a split or a bundle of APKs.")
            if (env.isIntentic(apk.pkg)) {
                throw ToolRefused("Refused: ${apk.label} is the app you reach this phone through, and its updates are the person's to install.")
            }
            val held = env.app(apk.pkg)
            if (held?.system == true) {
                throw ToolRefused("Refused: ${held.label} (${apk.pkg}) came with the phone, and those apps are not yours to replace.")
            }
            env.confirm(if (held == null) DebugAct.INSTALL else DebugAct.UPDATE, apk.label, "${apk.pkg}, ${apk.version}", apk.pkg)
            val said = env.through { shell -> file.inputStream().use { shell.send("exec:cmd package install -r -t --user current -S ${file.length()}", it, file.length(), INSTALL_MS) } }.trim()
            if (!said.startsWith("Success")) {
                throw ToolFailed("Android did not install it: ${said.ifEmpty { "it gave no reason" }.take(MAX_REASON)}${hint(said)}")
            }
            env.installed(apk.pkg)
            return ToolResult.text("${if (held == null) "Installed" else "Updated"} ${apk.label} (${apk.pkg}) to ${apk.version}. It is not running: run_app opens it.")
        } finally {
            file.delete()
        }
    }

    private fun hint(said: String): String = HINTS.entries.firstOrNull { it.key in said }?.let { " ${it.value}" }.orEmpty()

    private companion object {
        const val INSTALL_MS = 5 * 60_000L
        const val MAX_REASON = 1000
        val HINTS = mapOf(
            "INSTALL_FAILED_UPDATE_INCOMPATIBLE" to "The one on the phone is signed with another key. Sign yours with that key, or ask the person to uninstall it, which deletes its data.",
            "INSTALL_FAILED_VERSION_DOWNGRADE" to "The one on the phone is newer. Raise the version code.",
            "INSTALL_FAILED_NO_MATCHING_ABIS" to "It carries no native code for this phone's processor. Build it for arm64-v8a.",
        )
    }
}

/** `run_app`: open, stop or restart an app of the agent's own. */
class RunAppTool(private val env: DebugEnv) : Tool {
    override val name = "run_app"
    override val description =
        "Open, stop or restart an app you installed here with install_app, or one built for debugging. start opens it as its icon does, at once and " +
            "over whatever is on the screen; restart stops it first, for a clean start. The answer says whether it is still running a moment " +
            "later, with the crash when it is not. Any other app is opened with `open`."
    override val inputSchema = Schemas.obj(
        "app" to DebugEnv.appArgument(),
        "action" to Schemas.choice("What to do with it.", START, STOP, RESTART),
        required = listOf("app", "action"),
    )
    override val effect = Effect.WRITE
    override val needs = Switch.DEBUG

    override fun call(args: JSONObject): ToolResult {
        val app = env.mine(args.getString("app").trim())
        val action = args.getString("action")
        val opens = action != STOP
        if (opens && app.launcher == null) {
            throw ToolFailed("${app.label} has no icon to open it by: its manifest names no launcher activity.")
        }
        env.confirm(if (opens) DebugAct.START else DebugAct.STOP, app.label, app.pkg, app.pkg)
        return env.through { shell ->
            if (action != START) {
                val stopped = shell.shell("am force-stop --user current ${quoted(app.pkg)}")
                if (stopped.exitCode != 0) {
                    throw ToolFailed("Android did not stop it: ${(stopped.stderr + stopped.stdout).trim().take(500)}")
                }
            }
            if (opens) opened(shell, app) else ToolResult.text("Stopped ${app.label}.")
        }
    }

    private fun opened(shell: AdbShell, app: DebugApp): ToolResult {
        val said = shell.shell("am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${quoted(app.launcher!!)}")
        val text = said.stdout + said.stderr
        if (said.exitCode != 0 || "Error" in text) {
            throw ToolFailed("Android did not open it: ${text.trim().take(500)}")
        }
        env.sleep(SETTLE_MS)
        if (shell.shell("pidof ${quoted(app.process)}").stdout.isBlank()) {
            val crash = env.logs(shell, app, CRASH_LINES, "E", null)
            return ToolResult.text("Opened ${app.label}, and it was gone again a moment later.${if (crash.isEmpty()) " Its log holds no error." else " The end of its log:\n$crash"}", outcome = "it closed again")
        }
        val took = Regex("TotalTime: (\\d+)").find(text)?.let { " in ${it.groupValues[1]} ms" }.orEmpty()
        val behind = if (env.locked()) " The phone is locked, so it is behind the lock screen until the person unlocks it." else ""
        return ToolResult.text("Opened ${app.label}$took, and it is running.$behind")
    }

    private companion object {
        const val START = "start"
        const val STOP = "stop"
        const val RESTART = "restart"
        const val SETTLE_MS = 1500L
        const val CRASH_LINES = 60
    }
}

/** `app_logs`: what one of the agent's own apps wrote to the phone's log. */
class AppLogsTool(private val env: DebugEnv) : Tool {
    override val name = "app_logs"
    override val description =
        "The end of what an app you installed here, or one built for debugging, wrote to the phone's log (logcat), crashes with their stack " +
            "traces included, also after it stopped. Narrow it with `priority` (E for errors only) or `tag`. No other app's log is readable."
    override val inputSchema = Schemas.obj(
        "app" to DebugEnv.appArgument(),
        "lines" to Schemas.integer("How many of the last lines to read. Default $DEFAULT_LINES, at most $MAX_LINES."),
        "priority" to Schemas.choice("The lowest priority shown. Default V, everything.", "V", "D", "I", "W", "E", "F"),
        "tag" to Schemas.string("Only lines with this tag, for example AndroidRuntime."),
        required = listOf("app"),
    )
    override val effect = Effect.READ
    override val needs = Switch.DEBUG

    override fun call(args: JSONObject): ToolResult {
        val app = env.mine(args.getString("app").trim())
        val lines = args.optInt("lines", DEFAULT_LINES).coerceAtMost(MAX_LINES)
        val said = env.through { env.logs(it, app, lines, args.optString("priority").ifEmpty { "V" }, args.optString("tag").trim().ifEmpty { null }) }
        // The end is what was asked for, so a log too long to send loses its start.
        val shown = if (said.length <= MAX_CHARS) said else "(the start was cut)\n" + said.takeLast(MAX_CHARS).substringAfter('\n')
        return ToolResult.text(shown.ifEmpty { "The phone's log holds nothing from ${app.label} that matches. Android keeps only the last while of it." })
    }

    private companion object {
        const val DEFAULT_LINES = 200
        const val MAX_LINES = 2000
        const val MAX_CHARS = 100_000
    }
}
