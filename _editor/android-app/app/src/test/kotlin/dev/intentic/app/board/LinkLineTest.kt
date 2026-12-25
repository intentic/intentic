package dev.intentic.app.board

import dev.intentic.app.core.LinkState
import dev.intentic.app.core.LinkStatePasskeyRequiredInner
import dev.intentic.app.core.LinkStateReconnectingInner
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class LinkLineTest {
    private var offline = false
    private val line = LinkLine { offline }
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
