package dev.intentic.app.conversation

import dev.intentic.app.core.Spans
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GrowthTest {
    // A row's ints as the core says them: its view kind, then `[start, end, kind, arg]` per span.
    private fun spans(vararg quads: Int) = intArrayOf(Spans.VIEW_ASSISTANT, *quads)

    private fun same(old: String, was: IntArray, new: String, now: IntArray) = Growth.sameUntil(old, was, new, now)

    @Test
    fun keepsWhatWasWrittenBefore() {
        val old = "One.\n\nTwo"
        val bold = spans(0, 3, Spans.BOLD, 0)
        assertEquals(old.length, same(old, bold, "$old and more", bold))
        assertEquals(0, same("", spans(), old, spans()))
        assertEquals(3, same("One.", spans(), "One, two", spans()))
    }

    @Test
    fun aMarkThatChangedTakesItsWordsWithIt() {
        val text = "One two three four"
        // Coloured anew, gone and come: each from its own start on.
        assertEquals(4, same(text, spans(4, 7, Spans.BOLD, 0), text, spans(4, 7, Spans.SYNTAX, 1)))
        assertEquals(0, same(text, spans(0, 3, Spans.BOLD, 0), text, spans()))
        assertEquals(0, same(text, spans(), text, spans(0, 3, Spans.BOLD, 0)))
        // One in front of others leaves those as they are.
        val two = spans(0, 3, Spans.BOLD, 0, 8, 13, Spans.BOLD, 0)
        assertEquals(4, same(text, two, text, spans(0, 3, Spans.BOLD, 0, 4, 7, Spans.BOLD, 0, 8, 13, Spans.BOLD, 0)))
        // A press, a day and what a prompt said change nothing that is drawn of the words.
        assertEquals(text.length, same(text, two, text, spans(0, 3, Spans.BOLD, 0, 0, 7, Spans.PRESS, 9, 8, 13, Spans.BOLD, 0, 0, 1, Spans.DAY, 3, 0, 13, Spans.TOPIC, 0, 0, 13, Spans.PAST, 0)))
    }

    @Test
    fun aMarkThatWentOnFurtherLeavesWhatItCoveredBefore() {
        val text = "One two three four"
        assertEquals(13, same(text, spans(0, 3, Spans.BOLD, 0, 8, 13, Spans.BOLD, 0), text, spans(0, 3, Spans.BOLD, 0, 8, 18, Spans.BOLD, 0)))
        assertEquals(8, same(text, spans(4, 13, Spans.BOLD, 0), text, spans(4, 8, Spans.BOLD, 0)))
        // A code block being written: its last word was plain before the line's end showed what it is.
        val old = "let a = 1\nlet b"
        val new = "let a = 1\nlet b = 2"
        val was = spans(0, 3, Spans.SYNTAX, 1, 8, 9, Spans.SYNTAX, 4, 10, 13, Spans.SYNTAX, 1, 0, old.length, Spans.BLOCK, 0)
        val now = spans(0, 3, Spans.SYNTAX, 1, 8, 9, Spans.SYNTAX, 4, 10, 13, Spans.SYNTAX, 1, 18, 19, Spans.SYNTAX, 4, 0, new.length, Spans.BLOCK, 0)
        assertEquals(old.length, same(old, was, new, now))
    }

    @Test
    fun aGrowingRowsCodeIsCutBetweenItsLinesAndATableIsNot() {
        val line = "x".repeat(59) + "\n"
        val block = line.repeat(9).dropLast(1)
        val text = "Said.\n\n$block\n\nEnd"
        val runs = intArrayOf(7, 7 + block.length, 1, 0)
        fun cuts(runs: IntArray, grows: Boolean) = Growth.cuts(text, runs, grows).toList().chunked(4)
        // Three lines a piece, each open to the next but the last; the words round it on their own.
        assertEquals(
            listOf(listOf(0, 6, -1, 1), listOf(7, 187, 0, 1), listOf(187, 367, 0, 1), listOf(367, 546, 0, 0), listOf(547, 551, -1, 0)),
            cuts(runs, grows = true),
        )
        val whole = listOf(listOf(0, 6, -1, 1), listOf(7, 546, 0, 0), listOf(547, 551, -1, 0))
        assertEquals(whole, cuts(runs, grows = false))
        // Words with no empty line before the block end where they do.
        assertEquals(listOf(listOf(0, 5, -1, 0), listOf(6, 9, 0, 0)), Growth.cuts("Said:\ntwo", intArrayOf(6, 9, 1, 0), false).toList().chunked(4))
        // A table's columns are as wide as its widest line, and an output's lines hang as one.
        assertEquals(whole, cuts(intArrayOf(7, 7 + block.length, 0, 0), grows = true))
        assertEquals(listOf(listOf(0, 0, -1, 0)), Growth.cuts("", IntArray(0), true).toList().chunked(4))
    }

    @Test
    fun cutsAfterANewlineOnceItHasEnough() {
        val short = "a".repeat(Growth.PIECE - 1)
        assertEquals(Growth.PIECE, Growth.cutAfter("$short\nb", 0, Growth.PIECE + 1))
        // A newline that ends the prose is its last line's own: cut there, the empty line after it would be lost.
        assertEquals(Growth.PIECE, Growth.cutAfter("$short\n", 0, Growth.PIECE))
        val early = "One.\n" + "b".repeat(Growth.PIECE) + "\nend"
        assertEquals(early.length - 3, Growth.cutAfter(early, 0, early.length))
        assertEquals(early.length, Growth.cutAfter(early, early.length - 3, early.length))
    }

    @Test
    fun aCutMadeOnceStands() {
        val whole = (1..40).joinToString("\n\n") { "Paragraph $it says a few words about what was done." }
        fun cuts(text: String): List<Int> {
            val cuts = ArrayList<Int>()
            var at = 0
            while (at < text.length) at = Growth.cutAfter(text, at, text.length).also(cuts::add)
            return cuts.dropLast(1)
        }
        var before = emptyList<Int>()
        for (length in 1..whole.length) {
            val now = cuts(whole.substring(0, length))
            assertEquals(before, now.take(before.size))
            before = now
        }
        assertTrue(before.size > 5)
    }

    @Test
    fun `words are found where something came before them, or went`() {
        val old = "One line.\nAnother line.\nThe line being read, and mo"
        val at = old.indexOf("The line")
        assertEquals(at, Growth.whereTo(old, at, "${old}re of it.\nThe end."))
        assertEquals(at + 6, Growth.whereTo(old, at, "Read.\n${old}re of it."))
        assertEquals(at - 10, Growth.whereTo(old, at, "${old.removePrefix("One line.\n")}re of it."))
        // The last of it reads otherwise once it is whole.
        assertEquals(at, Growth.whereTo(old, at, old.replace("and mo", "and **more**")))
        assertNull(Growth.whereTo(old, at, "Another answer."))
        assertNull(Growth.whereTo("One.\n\n", 5, "One.\n\nTwo."))
    }

    @Test
    fun `of words said twice the nearest are meant`() {
        val round = "The tests pass, and so does the build.\nNext I run the migration.\n"
        val old = round.repeat(20)
        val at = 7 * round.length
        assertEquals(at, Growth.whereTo(old, at, round.repeat(22)))
        assertEquals(at + 5, Growth.whereTo(old, at, "Bash\n${round.repeat(22)}"))
    }
}
