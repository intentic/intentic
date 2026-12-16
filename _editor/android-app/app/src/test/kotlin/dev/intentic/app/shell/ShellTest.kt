package dev.intentic.app.shell

import dev.intentic.app.core.Event
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.sandboxRow
import dev.intentic.app.state.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Test

class ShellTest {
    private fun on(role: String) = Snapshot().with(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(sandboxRow("s1", "one", role)), open = "s1")))

    @Test
    fun theDockHoldsTheTabsTheReadersTierCanOpen() {
        assertEquals(setOf(Tab.AGENTS, Tab.MORE), tabsFor(Snapshot()))
        assertEquals(setOf(Tab.AGENTS, Tab.MORE), tabsFor(on("guest")))
        assertEquals(setOf(Tab.AGENTS, Tab.WORKSPACE, Tab.MESSAGES, Tab.MORE), tabsFor(on("writer")))
        assertEquals(Tab.entries.toSet(), tabsFor(on("maintainer")))
        assertEquals(Tab.entries.toSet(), tabsFor(on("owner")))
    }

    @Test
    fun theDockGoesOnARunTowardTheEndAndComesBackOnOneBack() {
        val turn = ScrollTurn(far = 24)
        assertEquals(null, turn.scrolled(10, atStart = false, atEnd = false))
        assertEquals(null, turn.scrolled(10, atStart = false, atEnd = false))
        assertEquals(true, turn.scrolled(10, atStart = false, atEnd = false))
        // A tremor back starts a run of its own, which turns nothing until it is as long.
        assertEquals(null, turn.scrolled(-5, atStart = false, atEnd = false))
        assertEquals(null, turn.scrolled(8, atStart = false, atEnd = false))
        assertEquals(null, turn.scrolled(-20, atStart = false, atEnd = false))
        assertEquals(false, turn.scrolled(-10, atStart = false, atEnd = false))
        assertEquals(null, turn.scrolled(0, atStart = false, atEnd = false))
    }

    @Test
    fun theDockComesBackAtEitherEnd() {
        val turn = ScrollTurn(far = 24)
        assertEquals(true, turn.scrolled(100, atStart = false, atEnd = false))
        assertEquals(false, turn.scrolled(30, atStart = false, atEnd = true))
        assertEquals(false, turn.scrolled(0, atStart = true, atEnd = false))
    }

    @Test
    fun aDockNameShrinksThenGivesUpWordsButNeverItsFirst() {
        // Ten units a character at size 11.
        val wide = { text: String -> text.length * 10f }
        assertEquals("Agents" to 11f, fitName("Agents", room = 60f, base = 11f, least = 9.5f, wide = wide))
        assertEquals("Messages" to 11f * 60 / 80, fitName("Messages", room = 60f, base = 11f, least = 8f, wide = wide))
        assertEquals("Espacio" to 11f * 60 / 70, fitName("Espacio de trabajo", room = 60f, base = 11f, least = 9.5f, wide = wide))
        assertEquals("Przestrzeń" to 11f * 60 / 100, fitName("Przestrzeń robocza", room = 60f, base = 11f, least = 9.5f, wide = wide))
    }

    @Test
    fun aBadgePastNinetyNineSaysSo() {
        assertEquals("7", badgeFigure(7))
        assertEquals("99", badgeFigure(99))
        assertEquals("99+", badgeFigure(100))
    }
}
