package dev.intentic.app.conversation

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class GrowthTest {
    private fun bold(start: Int, end: Int) = Mark(start, end, Style.BOLD)

    @Test
    fun keepsWhatWasWrittenBefore() {
        val old = "One.\n\nTwo"
        assertEquals(old.length, Growth.sameUntil(old, listOf(bold(0, 3)), "$old and more", listOf(bold(0, 3))))
        assertEquals(0, Growth.sameUntil("", emptyList(), old, emptyList()))
        assertEquals(3, Growth.sameUntil("One.", emptyList(), "One, two", emptyList()))
    }

    @Test
    fun aMarkThatChangedTakesItsWordsWithIt() {
        val text = "One two three four"
        // Grown at its end, coloured anew, gone and come: each from its own start on.
        assertEquals(8, Growth.sameUntil(text, listOf(bold(0, 3), bold(8, 13)), text, listOf(bold(0, 3), bold(8, 18))))
        assertEquals(4, Growth.sameUntil(text, listOf(bold(4, 7)), text, listOf(Mark(4, 7, Style.INK, 1))))
        assertEquals(0, Growth.sameUntil(text, listOf(bold(0, 3)), text, emptyList()))
        // One in front of others moves none of them, but which is which is not known: from the earliest on.
        assertEquals(4, Growth.sameUntil(text, listOf(bold(0, 3), bold(8, 13)), text, listOf(bold(0, 3), bold(4, 7), bold(8, 13))))
        // One over the whole row, as thinking's is, grows with it: nothing is kept.
        assertEquals(0, Growth.sameUntil("One", listOf(bold(0, 3)), "One two", listOf(bold(0, 7))))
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
