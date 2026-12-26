package dev.intentic.app.conversation

import dev.intentic.app.conversation.RowEnd.Press.DICTATE
import dev.intentic.app.conversation.RowEnd.Press.SEND
import dev.intentic.app.conversation.RowEnd.Press.STOP
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RowEndTest {
    @Test
    fun sendAndStopEachKeepTheirPlace() {
        assertEquals(RowEnd(beside = null, corner = DICTATE), RowEnd.of(staged = false, running = false))
        assertEquals(RowEnd(beside = DICTATE, corner = SEND), RowEnd.of(staged = true, running = false))
        assertEquals(RowEnd(beside = STOP, corner = DICTATE), RowEnd.of(staged = false, running = true))
        assertEquals(RowEnd(beside = STOP, corner = SEND), RowEnd.of(staged = true, running = true))
    }

    @Test
    fun theSecondTapOfADoubleTapIsNotThePressThatCameInItsPlace() {
        val corner = PlacePresses(within = 400)
        assertTrue(corner.takes(SEND, 1_000))
        // Sent, the box is empty and the corner is dictation, under the finger still tapping.
        assertFalse(corner.takes(DICTATE, 1_150))
        assertFalse(corner.takes(DICTATE, 1_399))
        assertTrue(corner.takes(DICTATE, 1_400))
    }

    @Test
    fun theSamePressTwiceIsTwoPresses() {
        val corner = PlacePresses(within = 400)
        assertTrue(corner.takes(SEND, 0))
        assertTrue(corner.takes(SEND, 100))
        assertFalse(corner.takes(DICTATE, 300))
    }
}
