package dev.intentic.device.touch

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.concurrent.thread

class StillnessTest {
    private var clock = 0L
    private val still = Stillness { clock }

    private fun at(ms: Long): Long {
        clock = ms
        return still.left()
    }

    @Test
    fun `where nothing changes, it waits as long as it always did, from the end of the act`() {
        assertEquals(600, at(0))
        clock = 300
        still.acted()
        assertEquals(600, at(300))
        assertEquals(0, at(900))
    }

    @Test
    fun `once something changed, it waits until nothing more does`() {
        clock = 340
        still.changed(Stillness.QUIET_MS)
        assertEquals(120, at(340))
        clock = 400
        still.changed(Stillness.QUIET_MS)
        assertEquals(60, at(460))
        assertTrue(at(520) <= 0)
    }

    @Test
    fun `a button's own change does not end the wait for the screen it opens`() {
        clock = 20
        still.changed(Stillness.QUIET_MS)
        assertEquals(160, at(140))
        clock = 250
        still.changed(Stillness.OPENS_MS)
        assertEquals(300, at(300))
    }

    @Test
    fun `a window that opens is given the time it moves for`() {
        clock = 50
        still.changed(Stillness.OPENS_MS)
        clock = 90
        still.changed(Stillness.QUIET_MS)
        assertEquals(190, at(210))
        assertTrue(at(400) <= 0)
    }

    @Test
    fun `a list that rolls on is waited for from one report of it to the next, late ones too`() {
        for (ms in 0L..600L step 200) {
            assertTrue(at(ms) > 0)
            still.changed(Stillness.ROLLS_MS)
        }
        assertEquals(250, at(600))
        assertTrue(at(850) <= 0)
    }

    @Test
    fun `a screen that never holds still is shown as it is after a second and a half`() {
        for (ms in 0L..1_450L step 50) {
            clock = ms
            still.changed(Stillness.QUIET_MS)
        }
        assertEquals(50, at(1_450))
        clock = 1_499
        still.changed(Stillness.OPENS_MS)
        assertTrue(at(1_500) <= 0)
    }

    @Test
    fun `a list flicked hard is waited for longer than that, and not for ever`() {
        for (ms in 0L..2_600L step 200) {
            assertTrue("$ms", at(ms) > 0)
            still.changed(Stillness.ROLLS_MS, Stillness.ROLLING_MS)
        }
        assertEquals(250, at(2_600))
        clock = 2_950
        still.changed(Stillness.ROLLS_MS, Stillness.ROLLING_MS)
        assertEquals(50, at(2_950))
    }

    @Test
    fun `it hears of a change while it waits, from another thread`() {
        val real = Stillness()
        thread {
            Thread.sleep(50)
            real.changed(Stillness.QUIET_MS)
        }
        val began = System.nanoTime()
        real.await()
        val took = (System.nanoTime() - began) / 1_000_000
        assertTrue("$took ms", took in 295..580)
    }
}
