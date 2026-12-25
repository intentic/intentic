package dev.intentic.app.board

import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.View.MeasureSpec
import android.widget.LinearLayout.LayoutParams
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.intentic.app.ui.Ui
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A running agent's clock moves once a second for hours. It must ask for no layout (a board laid out draws the whole
 * window), and look at every length as a label that wraps its words does.
 */
@RunWith(AndroidJUnit4::class)
class ClockTickTest {
    private val context = InstrumentationRegistry.getInstrumentation().targetContext

    private fun label(ui: Ui) = ui.text("", Ui.Type.META).apply {
        maxLines = 1
        fontFeatureSettings = "tnum"
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
    }

    private fun laidOut(ui: Ui, clock: TextView) = ui.row(clock).also(::layOut)

    private fun layOut(row: View) {
        row.measure(MeasureSpec.makeMeasureSpec(1000, MeasureSpec.AT_MOST), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
        row.layout(0, 0, row.measuredWidth, row.measuredHeight)
    }

    private fun draw(view: View) = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888).also { view.draw(Canvas(it)) }

    @Test
    fun movesWithoutALayout() = InstrumentationRegistry.getInstrumentation().runOnMainSync {
        val ui = Ui(context)
        val clock = label(ui)
        clock.moveTo("4m 5s")
        val row = laidOut(ui, clock)
        assertFalse(row.isLayoutRequested)

        clock.moveTo("4m 6s")
        assertEquals("4m 6s", clock.text.toString())
        assertFalse("a clock as wide as before asked for a layout", row.isLayoutRequested)

        clock.moveTo("4m 10s")
        assertTrue("a wider clock needs its room", row.isLayoutRequested)
    }

    @Test
    fun looksAsOneThatWraps() = InstrumentationRegistry.getInstrumentation().runOnMainSync {
        val ui = Ui(context)
        val clock = label(ui)
        val row = laidOut(ui, clock)
        val ages = AgeText(context)
        for (seconds in listOf(0L, 9, 10, 59, 60, 61, 245, 246, 3_599, 3_600, 3_660, 86_399, 90_000, 1_000_000)) {
            val words = ages.elapsed(seconds)
            clock.moveTo(words)
            if (row.isLayoutRequested) layOut(row)
            val wrapped = laidOut(ui, label(ui).apply { text = words })
            assertEquals(words, wrapped.width, row.width)
            assertEquals(words, wrapped.height, row.height)
            assertTrue(words, draw(row).sameAs(draw(wrapped)))
        }
    }
}
