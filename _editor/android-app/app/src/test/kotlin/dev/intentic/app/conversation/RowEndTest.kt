package dev.intentic.app.conversation

import dev.intentic.app.conversation.RowEnd.Press.DICTATE
import dev.intentic.app.conversation.RowEnd.Press.SEND
import dev.intentic.app.conversation.RowEnd.Press.STOP
import org.junit.Assert.assertEquals
import org.junit.Test

class RowEndTest {
    @Test
    fun sendAndStopEachKeepTheirPlace() {
        assertEquals(RowEnd(beside = null, corner = DICTATE), RowEnd.of(staged = false, running = false))
        assertEquals(RowEnd(beside = DICTATE, corner = SEND), RowEnd.of(staged = true, running = false))
        assertEquals(RowEnd(beside = STOP, corner = DICTATE), RowEnd.of(staged = false, running = true))
        assertEquals(RowEnd(beside = STOP, corner = SEND), RowEnd.of(staged = true, running = true))
    }
}
