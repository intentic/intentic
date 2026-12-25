package dev.intentic.app.benchmark

import android.os.SystemClock
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.FrameTimingMetric
import androidx.benchmark.macro.StartupMode
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.uiautomator.Direction
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/** A conversation's frames: flung through its rows, and with rows streaming in. */
@RunWith(Parameterized::class)
class ConversationBenchmark(private val mode: CompilationMode) {
    companion object {
        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun parameters() = modes()
    }

    @get:Rule
    val rule = MacrobenchmarkRule()

    // No startup mode: a cold one kills the process after setupBlock, which is what opens the conversation here.
    @Test
    fun scroll() = rule.measureRepeated(
        packageName = APP,
        metrics = listOf(FrameTimingMetric()),
        compilationMode = mode,
        iterations = 5,
        setupBlock = {
            startActivityAndWait(conversation())
            rows()
        },
    ) {
        val rows = rows()
        repeat(3) { rows.fling(Direction.UP); device.waitForIdle() }
        repeat(3) { rows.fling(Direction.DOWN); device.waitForIdle() }
    }

    @Test
    fun stream() = streamed(prose = 1)

    /** One answer of some 15,000 characters: its next words must cost what a short one's do. */
    @Test
    fun streamLong() = streamed(prose = 40)

    private fun streamed(prose: Int) = rule.measureRepeated(
        packageName = APP,
        metrics = listOf(FrameTimingMetric()),
        compilationMode = mode,
        startupMode = StartupMode.COLD,
        iterations = 3,
        setupBlock = { pressHome() },
    ) {
        startActivityAndWait(conversation(stream = true, prose = prose))
        rows()
        // The fixture streams from 1.5 s after opening for 10 s.
        SystemClock.sleep(12_000)
    }
}
