package dev.intentic.app.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Which of the page's routes is the one the app sent it to: [Move], and the step back it has from there. */
class MoveTest {
    @Test
    fun `the first route after the page was asked is where it was sent`() {
        val move = Move().apply { asked(); begun() }
        assertTrue(move.under)
        assertTrue(move.landed())
        assertFalse(move.under)
        assertFalse(move.landed())
    }

    @Test
    fun `a route said while the page is yet to be asked is its last one finishing`() {
        val move = Move().apply { asked() }
        assertFalse(move.landed())
        assertTrue(move.under)
        move.begun()
        assertTrue(move.landed())
    }

    @Test
    fun `a refused ask lands nowhere`() {
        val move = Move().apply { asked(); begun(); over() }
        assertFalse(move.under)
        assertFalse(move.landed())
    }

    @Test
    fun `the page older than the app says a step is behind the screen it was just sent to`() {
        val move = Move().apply { asked(); begun() }
        val says = PageMessage.Routed("/sandbox", "Sandbox", canGoBack = true)
        // What the bar and Back go by: the word pressed stays, and Back leaves at once.
        assertEquals(false, says.hasStep(move.landed()))
        // A page opened from there has its step.
        assertEquals(true, says.hasStep(move.landed()))
        assertEquals(false, says.copy(canGoBack = false).hasStep(move.landed()))
    }
}
