package dev.intentic.app.conversation

import dev.intentic.app.core.NextMessage
import dev.intentic.app.core.NextStart
import dev.intentic.app.core.NextWay
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NextStartsTest {
    private fun says(suggested: NextWay, cold: Boolean) =
        NextMessage(suggested, NextWay.entries.map { NextStart(it, tokens = 1.0, summarized = false) }, cold)

    @Test
    fun aColdChatSaysItBeforeAWordAndAWarmOneOverWords() {
        val next = NextStarts()
        assertNull(next.way(typed = true, settled = false))
        next.says = says(NextWay.Trim, cold = true)
        assertEquals(NextWay.Trim, next.way(typed = false, settled = false))
        assertNull(next.way(typed = true, settled = true))
        next.says = says(NextWay.Carry, cold = false)
        assertNull(next.way(typed = false, settled = false))
        assertEquals(NextWay.Carry, next.way(typed = true, settled = false))
    }

    @Test
    fun aWayAskedForStaysAndTheSandboxsOwnAsksForNothing() {
        val next = NextStarts()
        next.says = says(NextWay.Trim, cold = true)
        next.pick(NextWay.Fresh)
        assertEquals(NextWay.Fresh, next.way(typed = false, settled = true))
        next.pick(NextWay.Trim)
        assertNull(next.asked)
        next.says = says(NextWay.Carry, cold = false)
        next.pick(NextWay.Carry)
        assertNull(next.asked)
    }
}
