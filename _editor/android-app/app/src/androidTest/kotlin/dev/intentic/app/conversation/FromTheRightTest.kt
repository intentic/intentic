package dev.intentic.app.conversation

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import dev.intentic.app.core.Spans
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** Words read from the right (Arabic, Hebrew) in a transcript laid out from the left. */
@RunWith(AndroidJUnit4::class)
class FromTheRightTest {
    private val look = RowLook(InstrumentationRegistry.getInstrumentation().targetContext)
    private val width = look.dp(360f)

    private class Said(val text: String, vararg val spans: Int) : RowSource {
        override fun row(index: Int, out: Array<String?>): IntArray {
            out[0] = text
            return spans
        }

        override fun card(index: Int): String? = null

        override fun pageId(index: Int): String? = null
    }

    private fun laid(source: RowSource): Built {
        var row: Built? = null
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val cache = RowCache(source, look, width).apply { reset(1) }
            row = cache.build(0)
            cache.close()
        }
        return row!!
    }

    @Test
    fun aPersonsWordsStandInTheirBubble() {
        for (text in listOf("הוסף deletedAt לטבלת users, 3 קבצים", "أضف حذفًا ناعمًا\nadd it", "short\nקצר", "add it")) {
            val row = laid(Said(text, Spans.VIEW_USER))
            val layout = row.pieces.single().layout
            for (line in 0 until layout.lineCount) {
                assertTrue("$text: line $line starts at ${layout.getLineLeft(line)}", layout.getLineLeft(line) >= 0f)
                assertTrue("$text: line $line ends at ${layout.getLineRight(line)} of ${row.bubbleWidth}", layout.getLineRight(line) <= row.bubbleWidth + 1)
            }
        }
    }

    /** What the core writes at the bars of a table with Hebrew in it: a left-to-right mark, without which two cells change places. */
    @Test
    fun aTablesCellsStandInTheOrderOfItsColumns() {
        fun at(bar: String): List<Float> {
            val line = listOf("שם", "עיר", "גיל").joinToString(bar)
            val layout = laid(Said(line, Spans.VIEW_ASSISTANT, 0, line.length, Spans.TABLE, 0)).pieces.single().layout
            // The middle of each cell's first letter, which stands at the cell's right.
            return listOf("שם", "עיר", "גיל").map { cell -> line.indexOf(cell).let { (layout.getPrimaryHorizontal(it) + layout.getSecondaryHorizontal(it + 1)) / 2 } }
        }
        val marked = at(" \u200E│ ")
        assertEquals(marked.sorted(), marked)
        assertTrue("the mark is what keeps them", at(" │ ").let { it != it.sorted() })
    }

    @Test
    fun anOutputStartsAtItsLeft() {
        val text = "שלום\n" + "a line far wider than the screen, ".repeat(6)
        val piece = laid(Said(text, Spans.VIEW_ASSISTANT, 0, text.length, Spans.OUTPUT, 0)).pieces.single()
        assertTrue(piece.wide)
        assertEquals(0f, piece.layout.getLineLeft(0), 0.5f)
    }
}
