package dev.intentic.app.call

import dev.intentic.app.web.PlaceLink
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** A call as the relay's message says it, how long it rings here, and where Answer leads. */
class RingTest {
    private val message = mapOf(
        "kind" to "notify", "tag" to "call-c1", "sandbox" to "sbx", "url" to "/s/acme-1a2b/messages/anna?call=c1",
        "requireInteraction" to "true", "call" to "c1", "callVideo" to "true", "callUntil" to "1045000",
    )
    private val ring = Ring("c1", video = true, until = 1_045_000, tag = "call-c1", sandbox = "sbx", url = "/s/acme-1a2b/messages/anna?call=c1")

    @Test
    fun aMessageWithACallInItRings() {
        assertEquals(ring, Ring.of(message))
        assertEquals(ring.copy(video = false), Ring.of(message - "callVideo"))
    }

    @Test
    fun theMessageThatEndsItAndEveryOtherDoNot() {
        assertNull(Ring.of(message - "call"))
        assertNull(Ring.of(message - "callUntil"))
        assertNull(Ring.of(message + ("callUntil" to "soon")))
        assertNull(Ring.of(message - "url"))
    }

    @Test
    fun itRingsUntilItsSandboxSaysSo() {
        assertEquals(45_000, ring.left(now = 1_000_000, sent = 1_000_000))
        assertEquals(30_000, ring.left(now = 1_015_000, sent = 1_000_000))
    }

    @Test
    fun aPhonesOwnClockNeitherSilencesItNorKeepsItRinging() {
        // Ten minutes ahead: the call would be long over by it.
        assertEquals(45_000, ring.left(now = 1_600_000, sent = 1_000_000))
        // Ten minutes behind.
        assertEquals(Ring.LONGEST, ring.left(now = 400_000, sent = 1_000_000))
        // Sent as it was already over.
        assertEquals(0, ring.left(now = 1_600_000, sent = 1_046_000))
    }

    @Test
    fun answerOpensTheCallsPageAndSaysSo() {
        assertEquals("/s/acme-1a2b/messages/anna?call=c1&answer=1", ring.answering)
        assertEquals("/messages/anna?call=c1&answer=1", PlaceLink.pathOf(ring.answering))
        assertEquals("/messages/anna?answer=1#last", ring.copy(url = "/messages/anna#last").answering)
    }
}
