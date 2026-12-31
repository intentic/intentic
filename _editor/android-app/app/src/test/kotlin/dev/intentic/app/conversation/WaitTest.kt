package dev.intentic.app.conversation

import org.junit.Assert.assertEquals
import org.junit.Test

class WaitTest {
    private val now = 1_000_000_000L

    @Test
    fun aWaitIsCountedDownWhileItIsShortAndSaidByTheClockPastThat() {
        assertEquals(Wait.SHORTLY, Wait.of(now - 1, now))
        assertEquals(Wait.NEAR, Wait.of(now + 89 * 60_000, now))
        assertEquals(Wait.FAR, Wait.of(now + 90 * 60_000, now))
    }
}
