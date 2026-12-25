package dev.intentic.app.shell

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SectionsTest {
    private val asks = Section("/ext/asks", "Asks", count = 2, says = "2 to answer")
    private val inbox = Section("/ext/inbox", "Inbox")

    @After
    fun signedOut() = Sections.forget()

    // A count is the page's word while it looks: once it stands on another sandbox, the places stay and the counts go.
    @Test
    fun aSandboxThePageLeftKeepsItsPlacesWithoutTheirCounts() {
        Sections.heard("a", listOf(asks, inbox))
        assertEquals(listOf(asks, inbox), Sections.of("a"))
        assertEquals("a", Sections.spoken)
        Sections.heard("b", listOf(inbox))
        assertEquals(listOf(asks.door, inbox), Sections.of("a"))
        assertEquals(listOf(inbox), Sections.of("b"))
        assertEquals("b", Sections.spoken)
    }

    @Test
    fun aWatcherHearsWhatChangedAndNothingSaidAgain() {
        var heard = 0
        val stop = Sections.observe { heard++ }
        Sections.heard("a", listOf(asks))
        Sections.heard("a", listOf(asks))
        assertEquals(1, heard)
        Sections.heard("a", listOf(asks.copy(count = 3)))
        assertEquals(2, heard)
        stop()
        Sections.heard("a", emptyList())
        assertEquals(2, heard)
    }

    @Test
    fun signingOutForgetsEverySandbox() {
        Sections.heard("a", listOf(asks))
        Sections.forget()
        assertEquals(emptyList<Section>(), Sections.of("a"))
        assertNull(Sections.spoken)
    }

    @Test
    fun wordsThatAreNoListOfPlacesAreNone() {
        assertEquals(emptyList<Section>(), Sections.read("null"))
        assertEquals(emptyList<Section>(), Sections.read("""{"path":"/ext/asks"}"""))
        assertEquals(emptyList<Section>(), Sections.read("""[{"label":"no page"}]"""))
    }
}
