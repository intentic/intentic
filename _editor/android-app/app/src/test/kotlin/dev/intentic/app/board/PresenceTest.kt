package dev.intentic.app.board

import dev.intentic.app.core.Event
import dev.intentic.app.core.EventWaitingInner
import dev.intentic.app.core.SandboxRow
import dev.intentic.app.core.SandboxWaiting
import dev.intentic.app.sandboxRow
import dev.intentic.app.shell.PageShell
import dev.intentic.app.state.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Test

/** How another sandbox than the open one stands in the switcher. */
class PresenceTest {
    private val docs = sandboxRow("s2", "docs")
    private val silent = SandboxWaiting(sandbox = "s2", needsYou = 0u, asleep = true)

    private fun stands(waits: SandboxWaiting?, page: PageShell?, offline: Boolean = false, sandbox: SandboxRow = docs) =
        SandboxSheet.presenceOf(sandbox, open = false, Snapshot().with(Event.Waiting(EventWaitingInner(listOfNotNull(waits)))), waits?.working?.toInt() ?: 0, offline, page)

    @Test
    fun oneThatDoesNotAnswerIsBrokenOnlyWhereItIsKnownNotToSleep() {
        assertEquals(SandboxSheet.Presence.FAULT, stands(silent, PageShell()))
        assertEquals(SandboxSheet.Presence.NONE, stands(silent, PageShell(asleep = setOf("s2"))))
        // An older page says of none, and a phone with no network reaches none.
        assertEquals(SandboxSheet.Presence.NONE, stands(silent, page = null))
        assertEquals(SandboxSheet.Presence.NONE, stands(silent, PageShell(), offline = true))
    }

    @Test
    fun oneWhoseComputerIsOffSaysSoWhicheverWayItWasRead() {
        val page = PageShell(asleep = setOf("s2"), away = setOf("s2"))
        assertEquals(SandboxSheet.Presence.AWAY, stands(silent, page))
        assertEquals(SandboxSheet.Presence.AWAY, stands(null, page, sandbox = docs.copy(asleep = true)))
    }

    @Test
    fun oneThatAnswersStandsAsItSays() {
        assertEquals(SandboxSheet.Presence.WORKING, stands(silent.copy(asleep = false, working = 2u), PageShell()))
        assertEquals(SandboxSheet.Presence.AWAKE, stands(silent.copy(asleep = false, working = 0u), PageShell()))
        // Not read yet, or not this read.
        assertEquals(SandboxSheet.Presence.NONE, stands(silent.copy(asleep = false), PageShell()))
        assertEquals(SandboxSheet.Presence.NONE, stands(null, PageShell()))
    }
}
