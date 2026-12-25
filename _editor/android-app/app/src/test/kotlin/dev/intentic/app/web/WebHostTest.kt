package dev.intentic.app.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WebHostTest {
    @Test
    fun aLoadThatNeverCameUpIsGivenUpOnAndOneStillGoingIsNot() {
        assertFalse(WebHost.stalled(ready = false, age = 5_000))
        assertTrue(WebHost.stalled(ready = false, age = 60_000))
        assertFalse(WebHost.stalled(ready = true, age = 60_000))
    }

    @Test
    fun aLoadThatFailedIsTriedAgainLessAndLessOftenAndNeverGivenUpOn() {
        val waits = (0..8).map(WebHost::retryAfter)
        assertEquals(waits.sorted(), waits)
        assertTrue(waits.first() <= 5_000)
        assertEquals(60_000, waits.last())
    }
}
