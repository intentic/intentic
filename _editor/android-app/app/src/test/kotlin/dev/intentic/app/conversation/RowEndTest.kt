package dev.intentic.app.conversation

import dev.intentic.app.conversation.RowEnd.Press.DICTATE
import dev.intentic.app.conversation.RowEnd.Press.SEND
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RowEndTest {
    @Test
    fun sendAndStopEachKeepTheirPlace() {
        assertEquals(RowEnd(drafts = false, stops = false, corner = DICTATE), RowEnd.of(staged = false, running = false))
        assertEquals(RowEnd(drafts = true, stops = false, corner = SEND), RowEnd.of(staged = true, running = false))
        assertEquals(RowEnd(drafts = false, stops = true, corner = DICTATE), RowEnd.of(staged = false, running = true))
        // A turn under way is when a message is most worth keeping for later.
        assertEquals(RowEnd(drafts = true, stops = true, corner = SEND), RowEnd.of(staged = true, running = true))
    }

    // An answer to a card, an earlier message being changed: there is nothing of its own to keep.
    @Test
    fun whatCannotWaitOffersNoDraft() =
        assertEquals(RowEnd(drafts = false, stops = false, corner = SEND), RowEnd.of(staged = true, running = false, keeps = false))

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
