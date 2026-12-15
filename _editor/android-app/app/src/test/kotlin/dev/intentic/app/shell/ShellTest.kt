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
    fun theBarHoldsTheTabsTheReadersTierCanOpen() {
        assertEquals(setOf(Tab.AGENTS, Tab.MORE), tabsFor(Snapshot()))
        assertEquals(setOf(Tab.AGENTS, Tab.MORE), tabsFor(on("guest")))
        assertEquals(setOf(Tab.AGENTS, Tab.WORKSPACE, Tab.MESSAGES, Tab.MORE), tabsFor(on("writer")))
        assertEquals(Tab.entries.toSet(), tabsFor(on("maintainer")))
        assertEquals(Tab.entries.toSet(), tabsFor(on("owner")))
    }

    @Test
    fun aBadgePastNinetyNineSaysSo() {
        assertEquals("7", badgeFigure(7))
        assertEquals("99", badgeFigure(99))
        assertEquals("99+", badgeFigure(100))
    }
}
