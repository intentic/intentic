package dev.intentic.app.benchmark

import android.content.Intent
import android.os.SystemClock
import androidx.benchmark.macro.CompilationMode
import androidx.benchmark.macro.FrameTimingMetric
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.benchmark.macro.junit4.MacrobenchmarkRule
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.runners.Parameterized

/**
 * The agents board over its fixture (PreviewBoard): standing still, flung, and More and a card's conversation each
 * opened from it and left. Still, the number to read is frameCount: with something running, the Run tab's mark turns
 * twelve times a second and a running agent's clock moves once; with nothing running the board has nothing to draw.
 */
@RunWith(Parameterized::class)
class BoardBenchmark(private val mode: CompilationMode) {
    companion object {
        /** How long the board stands still for, ms. */
        const val STILL = 10_000L

        @JvmStatic
        @Parameterized.Parameters(name = "{0}")
        fun parameters() = modes()
    }

    @get:Rule
    val rule = MacrobenchmarkRule()

    @Test
    fun still() = measured(iterations = 2) { SystemClock.sleep(STILL) }

    @Test
    fun boardScroll() = measured(iterations = 3) {
        val list = rows()
        repeat(3) { list.fling(Direction.DOWN); SystemClock.sleep(TURN) }
        repeat(3) { list.fling(Direction.UP); SystemClock.sleep(TURN) }
    }

    @Test
    fun more() = measured(iterations = 3) {
        repeat(4) {
            tiles().last().click()
            SystemClock.sleep(TURN)
            tiles().first().click()
            SystemClock.sleep(TURN)
        }
    }

    /** A card pressed into its conversation, a page of rows long, and back, over and over. */
    @Test
    fun open() = measured(iterations = 3) {
        repeat(6) {
            checkNotNull(device.wait(Until.findObject(By.pkg(packageName).descContains(CARD)), 5_000)) { "no card to press" }.click()
            SystemClock.sleep(TURN)
            device.pressBack()
            SystemClock.sleep(TURN)
        }
    }

    private fun measured(iterations: Int, act: MacrobenchmarkScope.() -> Unit) = rule.measureRepeated(
        packageName = APP,
        metrics = listOf(FrameTimingMetric()),
        compilationMode = mode,
        iterations = iterations,
        setupBlock = {
            // UiAutomator looks at the screen once it has been quiet, which a board whose clocks run never is for long.
            Configurator.getInstance().waitForIdleTimeout = QUIET
            startActivityAndWait(board())
            rows()
            // What the app makes ahead once the board has drawn (its sheets, More, the web engine) is not the board's.
            SystemClock.sleep(SETTLE)
        },
        measureBlock = act,
    )
}

private const val SETTLE = 4_000L

/** The most to wait for a quiet screen, ms. */
private const val QUIET = 100L

/** Longer than a fling runs on, or a tab takes to come up and its tile to light, ms. */
private const val TURN = 500L

/** The title of a card on the board's first screen. */
private const val CARD = "Pick the checkout flow"

fun MacrobenchmarkScope.board(): Intent =
    Intent().setClassName(packageName, "dev.intentic.app.PreviewBoard").putExtra("link", "live").putExtra("rows", 60).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK)

/** The dock's tiles from the start of the row, whatever language the phone speaks: the buttons along the window's foot. */
private fun MacrobenchmarkScope.tiles(): List<UiObject2> {
    val button = By.pkg(packageName).clazz("android.widget.Button")
    device.wait(Until.hasObject(button), 5_000)
    val foot = device.displayHeight * 5 / 6
    return device.findObjects(button).filter { it.visibleBounds.centerY() > foot }.groupBy { it.visibleBounds.centerY() }
        .maxBy { it.value.size }.value.sortedBy { it.visibleBounds.left }
}
