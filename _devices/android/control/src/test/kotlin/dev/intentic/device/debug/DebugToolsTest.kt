package dev.intentic.device.debug

import dev.intentic.device.FakePhone
import dev.intentic.device.MemoryKv
import dev.intentic.device.adb.AdbShell
import dev.intentic.device.adb.ShellResult
import dev.intentic.device.tools.ToolFailed
import dev.intentic.device.touch.Confirmations
import dev.intentic.device.touch.PromptSink
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.io.InputStream

/** The phone's shell, answering each command by what it holds. */
private class FakeShell : AdbShell {
    val ran = ArrayList<String>()
    val sent = ArrayList<ByteArray>()
    var installs = "Success\n"
    var starts = "Starting: Intent\nStatus: ok\nTotalTime: 412\nComplete\n"
    var pid = "4321\n"
    var log = "12-26 10:00:00.000  4321  4321 I App: hello\n"

    override fun shell(command: String, timeoutMs: Long): ShellResult {
        ran += command
        val said = when {
            command.startsWith("am start") -> starts
            command.startsWith("pidof") -> pid
            command.startsWith("logcat") -> log
            else -> ""
        }
        return ShellResult(0, said, "")
    }

    override fun send(service: String, body: InputStream, size: Long, timeoutMs: Long): String {
        ran += service
        sent += body.readBytes()
        return installs
    }
}

private class FakeDebugPort : DebugPort {
    override var paired = true
    val shell = FakeShell()
    val installed = HashMap<String, DebugApp>()
    var apk: Apk? = Apk("com.example.app", "Example", "version 1.0 (1)")
    val collected = ArrayList<String>()
    var file: File? = null
    var isLocked = false

    override fun <T> through(work: (AdbShell) -> T): T = work(shell)

    override fun app(pkg: String): DebugApp? = installed[pkg]

    override fun collect(ticket: String): File {
        if (ticket == "gone") throw ToolFailed("The sandbox did not hand the file over: it was collected already.")
        collected += ticket
        return File.createTempFile("test", ".apk").also { it.writeBytes(byteArrayOf(1, 2, 3)); file = it }
    }

    override fun read(file: File): Apk? = apk

    override fun locked(): Boolean = isLocked
}

class DebugToolsTest {
    private val port = FakeDebugPort()
    private val apps = AgentApps(MemoryKv())
    private val asked = ArrayList<String>()
    private var allow = true
    private var managed = false
    private lateinit var confirmations: Confirmations
    private val phone: FakePhone = FakePhone { deps ->
        confirmations = Confirmations(
            object : PromptSink {
                override fun show(id: Int, title: String, text: String) {
                    asked += "$title: $text"
                    confirmations.answer(id, allow)
                }

                override fun dismiss(id: Int) = Unit
            },
            { false },
        )
        val env = DebugEnv(port, apps, deps.scopes, confirmations, { managed }, { "dev.intentic.app" }, { act, label, detail -> "$act $label" to detail }, sleep = {})
        listOf(InstallAppTool(env), RunAppTool(env), AppLogsTool(env))
    }

    private fun example(debuggable: Boolean = false, system: Boolean = false, launcher: String? = "com.example.app/.Main") =
        DebugApp("com.example.app", "Example", 10123, debuggable, system, launcher)

    private fun call(name: String, vararg args: Pair<String, Any>): Pair<Boolean, String> {
        val result = phone.toolCall(name, JSONObject(args.toMap()))
        return result.getBoolean("isError") to result.getJSONArray("content").getJSONObject(0).getString("text")
    }

    private fun install(ticket: String = "t1") = call("install_app", "path" to "app.apk", "ticket" to ticket)

    @Test
    fun `none of the three answers while the card's own switch is off, whatever else is on`() {
        phone.grant("screen", "control", "files", "write", "notifications", "apps", "destructive", confirm = "never")
        for ((name, args) in listOf("install_app" to mapOf("path" to "a.apk"), "run_app" to mapOf("app" to "com.example.app", "action" to "start"), "app_logs" to mapOf("app" to "com.example.app"))) {
            val (error, said) = call(name, *args.toList().toTypedArray())
            assertTrue(name, error)
            assertTrue(said, said.contains("Install and debug apps"))
        }
        assertEquals(emptyList<String>(), port.shell.ran)
    }

    @Test
    fun `an app that is new here is asked about, installed whole, and is the agent's from then on`() {
        phone.grant("debug")
        val (error, said) = install()
        assertFalse(said, error)
        assertEquals(listOf("INSTALL Example: com.example.app, version 1.0 (1)"), asked)
        assertEquals(listOf("exec:cmd package install -r -t --user current -S 3"), port.shell.ran)
        assertEquals(listOf<Byte>(1, 2, 3), port.shell.sent.single().toList())
        assertEquals(setOf("com.example.app"), apps.all())
        assertFalse("the file is not left on the phone", port.file!!.exists())
        assertEquals("the activity log keeps the file, and not the ticket", """{"path":"app.apk"}""", phone.audit.entries.single().second.toString())

        port.installed["com.example.app"] = example()
        assertTrue(install("t2").second.startsWith("Updated Example"))
        assertEquals("its next build is not asked about again", 1, asked.size)
    }

    @Test
    fun `somebody else's app is asked about before a build replaces it, and a no installs nothing`() {
        phone.grant("debug")
        port.installed["com.example.app"] = example()
        allow = false
        val (error, said) = install()
        assertTrue(error)
        assertTrue(said, said.contains("said no"))
        assertEquals(listOf("UPDATE Example: com.example.app, version 1.0 (1)"), asked)
        assertEquals(emptyList<String>(), port.shell.ran)
        assertFalse(port.file!!.exists())
        assertEquals(emptySet<String>(), apps.all())
    }

    @Test
    fun `the card decides how often the person is asked`() {
        port.installed["com.example.app"] = example()
        phone.grant("debug", confirm = "never")
        install()
        call("run_app", "app" to "com.example.app", "action" to "start")
        assertEquals(emptyList<String>(), asked)

        phone.grant("debug", confirm = "always")
        install()
        call("run_app", "app" to "com.example.app", "action" to "restart")
        call("run_app", "app" to "com.example.app", "action" to "stop")
        call("app_logs", "app" to "com.example.app")
        assertEquals(listOf("UPDATE", "START", "STOP"), asked.map { it.substringBefore(' ') })
    }

    @Test
    fun `it never installs over the app it is reached through, one that came with the phone, or what is no app at all`() {
        phone.grant("debug", confirm = "never")
        for (own in listOf("dev.intentic.app", "dev.intentic.device")) {
            port.apk = Apk(own, "Intentic", "version 9 (9)")
            assertTrue(install().second.startsWith("Refused"))
        }
        port.apk = Apk("com.example.app", "Example", "version 1 (1)")
        port.installed["com.example.app"] = example(system = true)
        assertTrue(install().second.contains("came with the phone"))
        port.apk = null
        assertTrue(install().second.contains("no app in that file"))
        assertEquals(emptyList<String>(), port.shell.ran)
    }

    @Test
    fun `why Android would not install it is said, with the way on where there is one`() {
        phone.grant("debug", confirm = "never")
        port.shell.installs = "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]"
        val (error, said) = install()
        assertTrue(error)
        assertTrue(said, said.contains("signatures do not match") && said.contains("another key"))
        assertEquals(emptySet<String>(), apps.all())
        assertTrue(install("gone").second.contains("collected already"))
        assertTrue(call("install_app", "path" to "a.apk").second.contains("Update the sandbox"))
    }

    @Test
    fun `it opens, stops and reads only what it installed here or a build made for debugging`() {
        phone.grant("debug", confirm = "never")
        port.installed["com.example.app"] = example()
        for (args in listOf(arrayOf("run_app", "start"), arrayOf("run_app", "stop"), arrayOf("app_logs"))) {
            val rest = if (args.size > 1) arrayOf("app" to "com.example.app", "action" to args[1]) else arrayOf("app" to "com.example.app")
            assertTrue(call(args[0], *rest).second.startsWith("Refused"))
        }
        assertTrue(call("app_logs", "app" to "com.missing").second.contains("no app"))
        assertEquals(emptyList<String>(), port.shell.ran)

        port.installed["com.example.app"] = example(debuggable = true)
        assertFalse(call("app_logs", "app" to "com.example.app").first)
        port.installed["com.example.app"] = example(debuggable = true, system = true)
        assertTrue("a part of the phone is not one, however it was built", call("app_logs", "app" to "com.example.app").first)
    }

    @Test
    fun `a start says that it runs, and one that crashed brings the crash`() {
        phone.grant("debug")
        port.installed["com.example.app"] = example(debuggable = true)
        assertEquals("Opened Example in 412 ms, and it is running.", call("run_app", "app" to "com.example.app", "action" to "start").second)
        port.isLocked = true
        assertTrue(call("run_app", "app" to "com.example.app", "action" to "start").second.contains("behind the lock screen"))
        port.shell.ran.clear()
        port.shell.pid = ""
        port.shell.log = "E AndroidRuntime: java.lang.IllegalStateException: boom\n"
        val (error, said) = call("run_app", "app" to "com.example.app", "action" to "restart")
        assertFalse("the call did what it was asked", error)
        assertTrue(said, said.contains("gone again") && said.contains("boom"))
        assertEquals("am force-stop --user current 'com.example.app'", port.shell.ran.first())
        port.shell.starts = "Error type 3\nError: Activity class does not exist.\n"
        assertTrue(call("run_app", "app" to "com.example.app", "action" to "start").first)
        port.installed["com.example.app"] = example(debuggable = true, launcher = null)
        assertTrue(call("run_app", "app" to "com.example.app", "action" to "start").second.contains("no icon"))
    }

    @Test
    fun `a log is this app's alone, narrowed as asked, and keeps its end when it is too long`() {
        phone.grant("debug")
        port.installed["com.example.app"] = example(debuggable = true)
        call("app_logs", "app" to "com.example.app", "lines" to 9999, "priority" to "W", "tag" to "My'Tag")
        assertEquals("""logcat -d -v threadtime --uid=10123 'My'\''Tag:W' '*:S' | grep -v '^--------- ' | tail -n 2000""", port.shell.ran.single())
        port.shell.log = "first\n" + "y".repeat(120_000) + "\nlast"
        val said = call("app_logs", "app" to "com.example.app").second
        assertTrue(said.startsWith("(the start was cut)") && said.endsWith("last") && said.length < 101_000)
        port.shell.log = ""
        assertTrue(call("app_logs", "app" to "com.example.app").second.contains("holds nothing from Example"))
    }

    @Test
    fun `before the person set it up nothing is fetched and nobody is asked`() {
        phone.grant("debug", confirm = "always")
        port.paired = false
        port.installed["com.example.app"] = example(debuggable = true)
        for (said in listOf(install(), call("run_app", "app" to "com.example.app", "action" to "start"), call("app_logs", "app" to "com.example.app"))) {
            assertTrue(said.second, said.second.contains("not let you install"))
        }
        assertEquals(emptyList<String>(), port.collected + asked + port.shell.ran)
    }

    @Test
    fun `on a managed phone nothing is installed or debugged, whatever the switch says`() {
        phone.grant("debug", confirm = "never")
        managed = true
        port.installed["com.example.app"] = example(debuggable = true)
        assertTrue(install().second.contains("managed"))
        assertTrue(call("app_logs", "app" to "com.example.app").second.contains("managed"))
        assertEquals(emptyList<String>(), port.shell.ran)
    }
}
