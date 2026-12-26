package dev.intentic.app.screens

import android.content.Intent
import android.graphics.Bitmap
import android.util.Log
import androidx.webkit.WebViewFeature
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.state.AppState
import dev.intentic.app.state.Snapshot
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.annotation.LooperMode
import org.robolectric.annotation.experimental.LazyApplication
import org.robolectric.shadows.ShadowLog
import java.io.File
import java.security.Security

/** The JVM has no Chromium, so none of what the app asks a phone's own for: its page is made, and stays blank. */
@Implements(WebViewFeature::class)
class NoWebFeatures {
    companion object {
        @JvmStatic
        @Implementation
        @Suppress("UNUSED_PARAMETER")
        fun isFeatureSupported(feature: String) = false
    }
}

/**
 * Draws the app's screens on this computer, with no phone and no emulator: Robolectric runs Android's own views, text and
 * canvas on the JVM, the core is the same Blood a phone runs (hostCore in app/build.gradle.kts), and what is on them are the
 * preview activities' fixtures. scripts/screens.mjs asks for it and says how; the request is the JSON file named by the
 * property `intentic.screens`, and the answer `drawn.json` in the folder it names.
 */
@RunWith(RobolectricTestRunner::class)
// Android 16, as the app targets. Robolectric 4.18's Android 17 hands back a frame already drawn (robolectric#11392).
@Config(sdk = [36], shadows = [NoWebFeatures::class], instrumentedPackages = ["androidx.webkit"])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@LooperMode(LooperMode.Mode.PAUSED)
// Not before the test asks for it, by when there is a Keystore for the core's secret.
@LazyApplication(LazyApplication.LazyLoad.ON)
class Screens {
    // One test for them all: the app and its core start once per process, as on a phone.
    @Test
    fun draw() {
        Security.addProvider(JvmKeystore())
        val request = JSONObject(File(System.getProperty("intentic.screens")!!).readText())
        val out = File(request.getString("out"))
        val looks = request.getJSONArray("looks").objects().map(::Look)
        val phone = Phone()
        // The core's own first words (nobody signed in, no sandboxes) would otherwise wipe part of the first fixture.
        var said = AppState.snapshot
        var since = System.nanoTime()
        val started = phone.until(CORE_MS) {
            if (AppState.snapshot !== said) {
                said = AppState.snapshot
                since = System.nanoTime()
            }
            said.failure != null || said.session != null && System.nanoTime() - since > QUIET_MS * NANOS_PER_MS
        }
        check(started && said.failure == null) { "the core did not start: ${said.failure ?: "it said nothing in $CORE_MS ms"}" }
        val scenes = request.getJSONArray("scenes").objects().map { scene ->
            val name = scene.getString("name")
            val shots = looks.map { look ->
                startOver(said)
                shoot(phone, scene, look)
            }
            val sheet = File(out, "$name.png").also { write(sheetOf(scene.getString("title"), shots), it) }
            shots.forEach { shot -> shot.picture?.let { write(it, File(out, "$name-${shot.look.name}.png")) } }
            JSONObject().put("name", name).put("sheet", sheet.path).put(
                "shots",
                JSONArray(shots.map { JSONObject().put("look", it.look.name).put("ms", it.ms).put("notes", JSONArray(it.notes)).put("failed", it.failed) }),
            )
        }
        File(out, "drawn.json").writeText(JSONObject().put("scenes", JSONArray(scenes)).put("errors", JSONArray(errors())).toString())
    }

    // The app as freshly started, whatever the scene before did to it: some previews wait for the core's [first] words, which
    // it says only once, and a session that merely stopped would have signing in say it ended. Somebody signed in, then
    // nobody known yet, leaves none to have ended (shell/SignOut.kt).
    private fun startOver(first: Snapshot) {
        val replace = AppState::class.java.getDeclaredMethod("replace", Snapshot::class.java).apply { isAccessible = true }
        listOf(Snapshot(session = SessionState.SignedIn(SessionStateSignedInInner(""))), Snapshot(), first).forEach { replace.invoke(AppState, it) }
    }

    private fun shoot(phone: Phone, scene: JSONObject, look: Look): Shot {
        val began = System.nanoTime()
        val said = ArrayList<String>()
        var failed = false
        var picture: Bitmap? = null
        try {
            phone.become(look)
            phone.open(intentOf(scene))
            phone.settle(opening = true)?.let(said::add)
            for (step in scene.getJSONArray("steps").arrays()) {
                val before = phone.arranged()
                phone.act(step.getString(0), step.optString(1))
                phone.settle()?.let(said::add)
                if (phone.arranged() == before) said += "${step.getString(0)} ${step.optString(1)}".trim() + " changed nothing on the screen"
            }
        } catch (error: Throwable) {
            // The screen as it was when it went wrong is drawn all the same, and says more than the trace.
            failed = true
            said += "${error.javaClass.simpleName}: ${error.message}${error.stackTrace.firstOrNull { "dev.intentic" in it.className && "screens" !in it.className }?.let { " at $it" } ?: ""}"
        }
        runCatching {
            phone.missing()?.let(said::add)
            if (phone.empty()) said += "nothing is on this screen".also { failed = true }
            picture = phone.picture()
        }.onFailure { said += "no picture: $it" }
        runCatching { phone.close() }.onFailure { said += "closing it: $it" }
        return Shot(look, picture, (System.nanoTime() - began) / NANOS_PER_MS, said.distinct(), failed || picture == null)
    }

    // The scene as `am start` would open it: --es, --ez, --ei and --ef.
    private fun intentOf(scene: JSONObject): Intent {
        val intent = Intent().setClassName(RuntimeEnvironment.getApplication(), "dev.intentic.app.${scene.getString("activity")}")
        for (extra in scene.getJSONArray("extras").arrays()) {
            val key = extra.getString(1)
            val value = extra.getString(2)
            when (extra.getString(0)) {
                "es" -> intent.putExtra(key, value)
                "ez" -> intent.putExtra(key, value.toBooleanStrict())
                "ei" -> intent.putExtra(key, value.toInt())
                "ef" -> intent.putExtra(key, value.toFloat())
                else -> error("an extra is --es, --ez, --ei or --ef")
            }
        }
        return intent
    }

    // What was logged as an error, which on a phone would be in logcat. Play services say each time that they are not here.
    private fun errors(): List<String> = ShadowLog.getLogs()
        .filter { it.type >= Log.ERROR && it.tag !in PLAY_SERVICES }
        .map { "${it.tag}: ${it.msg}${it.throwable?.let { error -> " ($error)" } ?: ""}" }
        .distinct()

    private fun write(bitmap: Bitmap, file: File) = file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }

    private companion object {
        const val CORE_MS = 30_000L
        const val QUIET_MS = 500L
        const val NANOS_PER_MS = 1_000_000L
        val PLAY_SERVICES = setOf("FirebaseMessaging", "Metadata", "ContentValues")
    }
}

internal fun JSONArray.objects(): List<JSONObject> = (0 until length()).map(::getJSONObject)
internal fun JSONArray.arrays(): List<JSONArray> = (0 until length()).map(::getJSONArray)
