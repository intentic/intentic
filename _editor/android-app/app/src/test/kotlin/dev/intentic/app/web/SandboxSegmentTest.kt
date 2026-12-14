package dev.intentic.app.web

import dev.intentic.app.sandboxRow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

// The same cases the shared sandbox-segment.test.ts pins for the web app, read here.
class SandboxSegmentTest {
    private val intentic = sandboxRow("cmtu1eqyv0001dawma7zi4n3i", "Intentic")
    private val api = sandboxRow("cmtu1f0aa0002dawmk82p1q7", "My API")
    private val listed = listOf(intentic, api)

    @Test
    fun nameAsWords() {
        assertEquals("my-api", sandboxSlug("My API"))
        assertEquals("cafe-unicode", sandboxSlug("  Café — Ünïcode!! "))
        assertEquals("the-quick-brown-fox-jumps-over-the-lazy", sandboxSlug("the quick brown fox jumps over the lazy dog and keeps on running"))
    }

    @Test
    fun readsTheKeyWhateverTheName() {
        assertEquals(intentic, sandboxOfSegment("intentic-zi4n3i", listed))
        assertEquals(intentic, sandboxOfSegment("old-name-zi4n3i", listed))
        assertEquals(intentic, sandboxOfSegment("zi4n3i", listed))
        assertEquals(api, sandboxOfSegment("my-api-82p1q7", listed))
    }

    @Test
    fun readsAWholeId() {
        assertEquals(intentic, sandboxOfSegment("cmtu1eqyv0001dawma7zi4n3i", listed))
        val odd = sandboxRow("e2e-sandbox", "E2E")
        assertEquals(odd, sandboxOfSegment("e2e-sandbox", listOf(odd)))
    }

    @Test
    fun theNameDecidesBetweenTwoThatEndAlike() {
        val twin = sandboxRow("cmtu9zzzz0009xxxxq7zi4n3i", "Twin")
        assertEquals(twin, sandboxOfSegment("twin-zi4n3i", listed + twin))
        assertNull(sandboxOfSegment("other-zi4n3i", listed + twin))
    }

    @Test
    fun namesNoneItCannotRead() {
        assertNull(sandboxOfSegment("intentic-n3i", listed))
        assertNull(sandboxOfSegment("intentic-abcdef", listed))
        assertNull(sandboxOfSegment("intentic-zi4n3i", emptyList()))
    }
}
