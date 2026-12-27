package dev.intentic.app.conversation

import dev.intentic.app.core.Spans
import org.junit.Assert.assertEquals
import org.junit.Test

class RowMarksTest {
    private val inks = Inks(content = 1, muted = 2, subtle = 3, accent = 4, link = 5, danger = 6, success = 7, warning = 8, inset = 9)

    private fun marks(vararg quads: Int, length: Int = 100) = marksOf(intArrayOf(Spans.VIEW_ASSISTANT, *quads), 1, length, inks)

    @Test
    fun theViewKindIsSkippedAndEachQuadBecomesItsStyles() {
        assertEquals(listOf(Mark(0, 4, Style.BOLD)), marks(0, 4, Spans.BOLD, 0))
        // Code's grounds are the look's (the wash and the well), never a colour from the core.
        assertEquals(
            listOf(Mark(2, 9, Style.MONO), Mark(2, 9, Style.SCALE, scale = 0.92f), Mark(2, 9, Style.BACKGROUND, 9)),
            marks(2, 9, Spans.CODE, 0),
        )
        assertEquals(
            listOf(Mark(0, 20, Style.MONO), Mark(0, 20, Style.SCALE, scale = 0.88f), Mark(0, 20, Style.BLOCK, 9)),
            marks(0, 20, Spans.BLOCK, 0),
        )
        assertEquals(listOf(Mark(0, 3, Style.INK, 5), Mark(0, 3, Style.UNDERLINE)), marks(0, 3, Spans.LINK, 0))
        assertEquals(listOf(Mark(0, 3, Style.SCALE, scale = 1.4f), Mark(0, 3, Style.BOLD)), marks(0, 3, Spans.HEADING, 1))
    }

    @Test
    fun aCodeTokenTakesTheLooksInkForItsRole() {
        val looked = inks.copy(well = 10, code = 11, keyword = 21, string = 22, function = 23, number = 24, comment = 25)
        fun syntax(role: Int) = marksOf(intArrayOf(Spans.VIEW_ASSISTANT, 0, 4, Spans.SYNTAX, role), 1, 100, looked)
        assertEquals(listOf(Mark(0, 4, Style.INK, 21)), syntax(Spans.SYNTAX_KEYWORD))
        assertEquals(listOf(Mark(0, 4, Style.INK, 22)), syntax(Spans.SYNTAX_STRING))
        assertEquals(listOf(Mark(0, 4, Style.INK, 23)), syntax(Spans.SYNTAX_FUNCTION))
        assertEquals(listOf(Mark(0, 4, Style.INK, 24)), syntax(Spans.SYNTAX_NUMBER))
        assertEquals(listOf(Mark(0, 4, Style.INK, 25)), syntax(Spans.SYNTAX_COMMENT))
        // A role the app does not know keeps the text's own ink.
        assertEquals(listOf(Mark(0, 4, Style.INK, 1)), syntax(99))
        assertEquals(Mark(0, 4, Style.BLOCK, 10), marksOf(intArrayOf(Spans.VIEW_ASSISTANT, 0, 4, Spans.BLOCK, 0), 1, 100, looked).last())
        assertEquals(Mark(0, 4, Style.BACKGROUND, 11), marksOf(intArrayOf(Spans.VIEW_ASSISTANT, 0, 4, Spans.CODE, 0), 1, 100, looked).last())
    }

    @Test
    fun aRowGoingOnIsMarkedFromWhereItDoesAndCodeStandsOnItsViewsGround() {
        val spans = intArrayOf(Spans.VIEW_ASSISTANT, 0, 4, Spans.BOLD, 0, 2, 20, Spans.BLOCK, 0, 8, 12, Spans.ITALIC, 0)
        val code = listOf(Mark(2, 20, Style.MONO), Mark(2, 20, Style.SCALE, scale = 0.88f))
        // What ends before it is on words laid out already; what reaches it is said whole.
        assertEquals(code + Mark(2, 20, Style.BLOCK, 9) + Mark(8, 12, Style.ITALIC), marksOf(spans, 1, 100, inks, over = 4))
        assertEquals(code, marksOf(spans, 1, 100, inks, over = 12, ground = false))
    }

    @Test
    fun aToolLineIsInkedByItsState() {
        assertEquals(4, marks(0, 5, Spans.TOOL, 0).first().value)
        assertEquals(2, marks(0, 5, Spans.TOOL, 1).first().value)
        assertEquals(6, marks(0, 5, Spans.TOOL, 2).first().value)
    }

    @Test
    fun theNewKindsReadAsTheWebDrawsThem() {
        assertEquals(listOf(Mark(0, 5, Style.INK, 2), Mark(0, 5, Style.ITALIC)), marks(0, 5, Spans.THINKING, 0))
        assertEquals(emptyList<Mark>(), marks(0, 5, Spans.TODO, 0))
        assertEquals(listOf(Mark(0, 5, Style.INK, 4)), marks(0, 5, Spans.TODO, 1))
        assertEquals(listOf(Mark(0, 5, Style.INK, 2), Mark(0, 5, Style.STRIKE)), marks(0, 5, Spans.TODO, 2))
        assertEquals(listOf(Mark(0, 5, Style.INK, 2)), marks(0, 5, Spans.MUTED, 0))
        assertEquals(listOf(Mark(0, 5, Style.BOLD)), marks(0, 5, Spans.TITLE, 0))
        assertEquals(listOf(Mark(0, 5, Style.QUOTE, 3), Mark(0, 5, Style.INK, 2)), marks(0, 5, Spans.QUOTE, 0))
    }

    @Test
    fun aRowsDayAndThePromptsWordsStyleNothing() {
        assertEquals(emptyList<Mark>(), marks(0, 40, Spans.DAY, 20381, 12, 40, Spans.SAID, 0))
    }

    @Test
    fun theRowKindsReadTheirInksSizesAndPlaces() {
        // An icon's glyph is its argument's low byte and its ink the tone above it.
        assertEquals(listOf(Mark(0, 1, Style.ICON, Glyphs.COPY, ink = 6)), marks(0, 1, Spans.ICON, Glyphs.COPY or (Spans.TONE_DANGER shl 8)))
        assertEquals(listOf(Mark(0, 5, Style.INK, 8)), marks(0, 5, Spans.TONE, Spans.TONE_WARNING))
        assertEquals(listOf(Mark(0, 5, Style.INK, 1)), marks(0, 5, Spans.TONE, 42))
        assertEquals(listOf(Mark(0, 5, Style.SCALE, scale = 0.87f)), marks(0, 5, Spans.SIZE, 87))
        assertEquals(listOf(Mark(0, 5, Style.MONO)), marks(0, 5, Spans.MONO, 0))
        assertEquals(listOf(Mark(0, 5, Style.INDENT, 18)), marks(0, 5, Spans.INDENT, 18))
        assertEquals(listOf(Mark(0, 5, Style.HANG, 18)), marks(0, 5, Spans.HANG, 18))
        assertEquals(
            listOf(Mark(0, 5, Style.MONO), Mark(0, 5, Style.SCALE, scale = 0.88f), Mark(0, 5, Style.BLOCK, 9)),
            marks(0, 5, Spans.OUTPUT, 0),
        )
        assertEquals(listOf(Mark(0, 5, Style.END)), marks(0, 5, Spans.END, 0))
        // A press is no style: the row reads it apart (RowCache).
        assertEquals(emptyList<Mark>(), marks(0, 5, Spans.PRESS, (Spans.ACT_FOLD shl 16) or 3))
    }

    @Test
    fun aDiffLineIsWashedInItsColour() {
        assertEquals(listOf(Mark(0, 5, Style.LINE, 0x2E000007)), marks(0, 5, Spans.DIFF, 1))
        assertEquals(listOf(Mark(0, 5, Style.LINE, 0x2E000006)), marks(0, 5, Spans.DIFF, 2))
    }

    @Test
    fun aSpanPastTheTextIsClippedAndAnEmptyOneOrAnUnknownKindIsDropped() {
        assertEquals(listOf(Mark(3, 10, Style.BOLD)), marks(3, 50, Spans.BOLD, 0, length = 10))
        assertEquals(emptyList<Mark>(), marks(12, 20, Spans.BOLD, 0, length = 10))
        assertEquals(emptyList<Mark>(), marks(0, 5, 99, 0))
        assertEquals(emptyList<Mark>(), marks(0, 5, Spans.BOLD))
    }
}
