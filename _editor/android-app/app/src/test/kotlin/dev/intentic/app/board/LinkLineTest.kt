package dev.intentic.app.board

import dev.intentic.app.core.LinkState
import dev.intentic.app.core.LinkStatePasskeyRequiredInner
import dev.intentic.app.core.LinkStateReconnectingInner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkLineTest {
    private var offline = false
    private var now = 0L
    private val line = LinkLine({ now }) { offline }
    private val lost = LinkState.Reconnecting(LinkStateReconnectingInner(retryInMs = 1_000u))

    @Test
    fun aFallenLinkStaysReconnectingThroughEachTryUntilItIsUp() {
        assertEquals(LinkWord.CONNECTING, line.next("s1", LinkState.Connecting))
        assertNull(line.next("s1", LinkState.Live))
        assertEquals(LinkWord.RECONNECTING, line.next("s1", lost))
        assertEquals(LinkWord.RECONNECTING, line.next("s1", LinkState.Connecting))
        assertEquals(LinkWord.RECONNECTING, line.next("s1", lost))
        assertNull(line.next("s1", LinkState.Live))
        assertEquals(LinkWord.CONNECTING, line.next("s1", LinkState.Connecting))
    }

    // Before, a sandbox that never came back was "Reconnecting" for good, with nothing to press.
    @Test
    fun aSilenceIsCountedThroughEachTryAndOnlyInSightOfItsReader() {
        line.next("s1", LinkState.Connecting)
        assertNull(line.silence)
        line.next("s1", lost)
        now = 20_000
        line.next("s1", LinkState.Connecting)
        assertEquals(20_000L, line.silence)
        now = 500_000
        line.seen()
        assertEquals(0L, line.silence)
        now = 510_000
        assertEquals(10_000L, line.silence)
        offline = true
        line.next("s1", lost)
        assertNull(line.silence)
        offline = false
        line.next("s1", lost)
        line.next("s1", LinkState.Live)
        assertNull(line.silence)
    }

    @Test
    fun anotherSandboxStartsAfresh() {
        line.next("s1", lost)
        assertEquals(LinkWord.CONNECTING, line.next("s2", LinkState.Connecting))
        assertEquals(LinkWord.WAKING, line.next("s2", LinkState.Waking))
    }

    @Test
    fun aPhoneWithNoNetworkSaysSoAndNotThatItIsConnecting() {
        offline = true
        assertEquals(LinkWord.OFFLINE, line.next("s1", LinkState.Connecting))
        assertEquals(LinkWord.OFFLINE, line.next("s1", lost))
        offline = false
        assertEquals(LinkWord.RECONNECTING, line.next("s1", LinkState.Connecting))
        assertNull(line.next("s1", LinkState.Live))
    }

    @Test
    fun whatTheSandboxAsksForIsNoWait() {
        line.next("s1", lost)
        assertNull(line.next("s1", LinkState.PasskeyRequired(LinkStatePasskeyRequiredInner(enrolled = true))))
        assertNull(line.next("s1", LinkState.SignInRequired))
        assertNull(line.next("s1", null))
    }
}
