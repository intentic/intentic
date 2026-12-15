package dev.intentic.app.baselineprofile

import android.content.Intent
import android.os.SystemClock
import androidx.benchmark.macro.MacrobenchmarkScope
import androidx.benchmark.macro.junit4.BaselineProfileRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.Until
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/**
 * What the profile is recorded on: a cold start to the sign-in screen (what the launcher opens with nobody signed in);
 * the shell over the board (its bottom bar, the cards, and the sheets it builds once the board is idle), a card's
 * conversation opened from it, and the New agent sheet over it; then the conversation over the spike's fixture opened
 * cold and scrolled, and the same conversation streaming. The board and the conversation come from the preview screens
 * (src/preview), which need no account; the classes they run are the app's own, and the preview's own few rules match
 * nothing in a release build (app/build.gradle.kts).
 */
@RunWith(AndroidJUnit4::class)
class BaselineProfileGenerator {
    @get:Rule
    val rule = BaselineProfileRule()

    private val app = InstrumentationRegistry.getArguments().getString("targetAppId")
        ?: error("no targetAppId: run this through :app:generateBaselineProfile")

    @Test
    // Up to six passes, stopping once three in a row find nothing new: about five minutes on the API 31 emulator.
    fun generate() = rule.collect(packageName = app, maxIterations = 6, includeInStartupProfile = true) {
        pressHome()
        startActivityAndWait()

        // The shell's start: the board and its bar, then what it builds at idle (the sheets, the web page warmed).
        startActivityAndWait(preview("PreviewBoard"))
        device.wait(Until.hasObject(By.text(CARD)), 10_000)
        SystemClock.sleep(IDLE)
        // A card's conversation, opened from the board, and back.
        device.findObject(By.text(CARD))?.click()
        SystemClock.sleep(IDLE)
        device.pressBack()
        device.waitForIdle()

        // The New agent sheet over the board.
        startActivityAndWait(preview("PreviewBoard").putExtra("newagent", true))
        SystemClock.sleep(IDLE)
        device.pressBack()
        device.waitForIdle()

        startActivityAndWait(preview("PreviewConversation"))
        scrollConversation()

        startActivityAndWait(preview("PreviewConversation").putExtra("stream", true).putExtra("streamDelayMs", 500).putExtra("streamMs", 6_000))
        SystemClock.sleep(7_000)
    }

    private fun MacrobenchmarkScope.preview(screen: String) = Intent().setClassName(packageName, "dev.intentic.app.$screen")

    private fun MacrobenchmarkScope.scrollConversation() {
        // The tallest scrollable view: the composer's multi-line field reads as scrollable too.
        device.wait(Until.hasObject(By.scrollable(true)), 5_000)
        val rows = device.findObjects(By.scrollable(true)).maxByOrNull { it.visibleBounds.height() } ?: error("the conversation drew no rows")
        rows.setGestureMargin(device.displayWidth / 5)
        repeat(3) { rows.fling(Direction.UP); device.waitForIdle() }
        repeat(3) { rows.fling(Direction.DOWN); device.waitForIdle() }
    }

    private companion object {
        // A card the board's fixture always shows near its top (PreviewBoard's Attention lane).
        const val CARD = "Annual pricing copy"
        // Long enough for the board's idle work and a screen's first frames.
        const val IDLE = 3_000L
    }
}
