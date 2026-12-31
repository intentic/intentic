package dev.intentic.app.shell

import dev.intentic.app.core.Event
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.sandboxRow
import dev.intentic.app.state.AppState
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** What the page says of its frame, as the app keeps it, and the badges its tiles wear of it. */
class PageShellTest {
    private val busy = PageShell(run = PageShell.Tile(count = 1, tone = "danger"), needs = emptyList(), phones = "/ext/phones", asleep = setOf("c"), rings = false)

    private fun open(sandbox: String?) =
        AppState.apply(Event.Sandboxes(EventSandboxesInner(sandboxes = listOf(sandboxRow("a", "one"), sandboxRow("b", "two")), open = sandbox)))

    @Before
    fun onTheFirst() = open("a")

    @After
    fun signedOut() {
        PageShells.forget()
        AppState.apply(Event.Sandboxes(EventSandboxesInner(sandboxes = emptyList(), open = null)))
    }

    @Test
    fun onlyThePageOnTheOpenSandboxSaysWhatIsSoNow() {
        assertNull(PageShells.now)
        PageShells.heard("a", busy)
        assertEquals(busy, PageShells.now)
        open("b")
        assertNull(PageShells.now)
        assertNull(PageShells.phones)
        // The page follows, and what stays true of the one it left is the carried phone's page and whether alerts ring.
        PageShells.heard("b", PageShell())
        open("a")
        assertNull(PageShells.now)
        assertEquals(PageShell(phones = "/ext/phones", rings = false), PageShells.of("a"))
        assertEquals("/ext/phones", PageShells.phones)
    }

    @Test
    fun anAlertRingsUnlessTheReaderSaidNotOrAnOlderPageRingsItItself() {
        assertTrue(PageShells.rings(up = false))
        assertFalse(PageShells.rings(up = true))
        PageShells.heard("a", PageShell())
        assertTrue(PageShells.rings(up = true))
        PageShells.heard("a", busy)
        assertFalse(PageShells.rings(up = true))
        assertFalse(PageShells.rings(up = false))
    }

    @Test
    fun whatIsKeptReadsBackAndWordsThatAreNoneSayNothing() {
        assertEquals(busy, PageShells.read("""{"run":{"count":1,"tone":"danger"},"needs":[],"phones":"/ext/phones","asleep":["c"],"rings":false}"""))
        assertEquals(PageShell(), PageShells.read("[]"))
        assertEquals(PageShell(), PageShells.read("not json"))
    }

    @Test
    fun aBadgeWaitsForTheReaderUnlessItOnlyGoesOn() {
        assertTrue(TileBadge(2).owed)
        assertTrue(TileBadge(2, TileBadge.DANGER).owed)
        assertFalse(TileBadge(2, TileBadge.NEUTRAL).owed)
        val mark = Section.Glyph("M12 20V4")
        assertTrue(TileBadge(glyph = mark, tone = TileBadge.WARNING).owed)
        assertFalse(TileBadge(glyph = mark).owed)
        assertFalse(TileBadge.of(null).owed)
    }

    @Test
    fun aTileOfSeveralAddsWhatWaitsAndIsAsBadAsTheWorstOfIt() {
        assertEquals(TileBadge(5, TileBadge.DANGER), TileBadge.together(listOf(TileBadge(2), TileBadge(1, TileBadge.WARNING), TileBadge(2, TileBadge.DANGER), TileBadge(4, TileBadge.NEUTRAL))))
        assertEquals(TileBadge(3, TileBadge.WARNING), TileBadge.together(listOf(TileBadge(2), TileBadge(1, TileBadge.WARNING))))
        assertEquals(TileBadge(), TileBadge.together(listOf(TileBadge(), TileBadge(4, TileBadge.NEUTRAL))))
    }
}
