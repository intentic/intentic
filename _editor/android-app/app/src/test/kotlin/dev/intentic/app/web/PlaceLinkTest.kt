package dev.intentic.app.web

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/** The page a notification about no conversation opens, from the path the daemon wrote for it. */
class PlaceLinkTest {
    @Test
    fun aPageInItsFrameIsTheFormTheAppKeepsPlacesIn() {
        assertEquals("/devices", PlaceLink.pathOf("/s/acme-zi4n3i/devices"))
        assertEquals("/ext/asks?ask=need:n1", PlaceLink.pathOf("/s/acme-zi4n3i/ext/asks?ask=need:n1"))
        assertEquals("/phones/pixel%208", PlaceLink.pathOf("/s/acme-zi4n3i/phones/pixel%208"))
        // Named otherwise before frames, where `/settings` was the account's.
        assertEquals("/sandbox", PlaceLink.pathOf("/s/acme-zi4n3i/settings"))
        assertEquals("/sandbox/environment#sandbox-rebuild", PlaceLink.pathOf("/home/acme-zi4n3i/settings/environment#sandbox-rebuild"))
        assertEquals("/settings/notifications", PlaceLink.pathOf("/s/acme-zi4n3i/account/notifications"))
    }

    @Test
    fun aPageFromBeforeFramesIsItself() {
        assertEquals("/workspace", PlaceLink.pathOf("/workspace"))
        assertEquals("/ext/automations", PlaceLink.pathOf("/ext/automations"))
        assertEquals("/sandbox", PlaceLink.pathOf("/sandbox"))
    }

    @Test
    fun whatTheAppDrawsAndWhatIsNoPathOpenTheBoard() {
        assertNull(PlaceLink.pathOf(null))
        assertNull(PlaceLink.pathOf("/"))
        assertNull(PlaceLink.pathOf("/s/acme-zi4n3i"))
        assertNull(PlaceLink.pathOf("/s/acme-zi4n3i/agents"))
        assertNull(PlaceLink.pathOf("https://evil.example/devices"))
        assertNull(PlaceLink.pathOf("//evil.example/devices"))
        assertNull(PlaceLink.pathOf("@evil.example"))
    }
}
