package dev.intentic.app.benchmark

import android.os.SystemClock
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.StartupTimingMetric
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/**
 * A cold start into a conversation: timeToInitialDisplay is the first frame, timeToFullDisplay the first frame with
 * rows, which the screen reports itself (reportFullyDrawn), the spike's start rule.
 *
 * Macrobenchmark empties the phone's cache of compiled shaders before each cold start, so what it times is the first
 * start after an install, 50 ms or more of it shaders. `-e androidx.benchmark.dropShaders.enable false` times the
 * starts after that one, which are the ones people wait for.
 */
@RunWith(Parameterized::class)
class StartupBenchmark(private val mode: CompilationMode) {
    companion object {
        private const val SHADERS_KEPT = 6_000L

        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun parameters() = modes()
    }

    @get:Rule
    val rule = MacrobenchmarkRule()

    @Test
    fun conversation() = started(StartupMode.COLD)

    /** A conversation as one opens: its last ten turns, nine rows each in the fixture, the rest asked for further up. */
    @Test
    fun conversationTail() = started(StartupMode.COLD, rows = 90)

    /** The same screen with the app already up, as a press on a card or a notification opens it. */
    @Test
    fun conversationWarm() = started(StartupMode.WARM)

    private fun started(from: StartupMode, rows: Int = 2000) = rule.measureRepeated(
        packageName = APP,
        metrics = listOf(StartupTimingMetric()),
        compilationMode = mode,
        startupMode = from,
        iterations = 10,
        setupBlock = {
            // Android writes the shaders a start compiled some four seconds after it, longer than a timed start lives.
            if (iteration == 0) {
                startActivityAndWait(conversation(rows = rows))
                SystemClock.sleep(SHADERS_KEPT)
            }
            pressHome()
        },
    ) {
        startActivityAndWait(conversation(rows = rows))
        rows()
    }
}
