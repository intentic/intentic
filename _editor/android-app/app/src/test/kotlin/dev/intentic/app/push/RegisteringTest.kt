package dev.intentic.app.push

import dev.intentic.app.core.Event
import dev.intentic.app.core.EventSandboxesInner
import dev.intentic.app.core.EventSessionInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.push.Registering.Target
import dev.intentic.app.sandboxRow
import dev.intentic.app.state.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** When this phone is registered for notifications, and whose it no longer shows. */
class RegisteringTest {
    private val out = Snapshot().with(Event.Session(EventSessionInner(SessionState.SignedOut)))

    private fun signedIn(vararg sandboxes: String, unread: Boolean = false) = out
        .with(Event.Session(EventSessionInner(SessionState.SignedIn(SessionStateSignedInInner("a@example.com")))))
        .with(Event.Sandboxes(EventSandboxesInner(sandboxes = sandboxes.map { sandboxRow(it, it) }, unread = unread)))

    @Test
    fun registeredOnceForATokenAndItsSandboxes() {
        val registering = Registering()
        assertNull(registering.due(null, signedIn("s1"), now = 0))
        assertNull(registering.due("t1", out, now = 0))
        assertNull(registering.due("t1", signedIn(), now = 0))
        assertEquals(Target("t1", setOf("s1")), registering.due("t1", signedIn("s1"), now = 0))
        assertNull(registering.due("t1", signedIn("s1"), now = 1))
        assertEquals(Target("t1", setOf("s1", "s2")), registering.due("t1", signedIn("s1", "s2"), now = 2))
        assertEquals(Target("t2", setOf("s1", "s2")), registering.due("t2", signedIn("s1", "s2"), now = 3))
    }

    @Test
    fun aRefusalIsAskedAgainAMinuteOn() {
        val registering = Registering()
        val target = registering.due("t1", signedIn("s1"), now = 0)!!
        registering.failed(target, now = 10)
        assertNull(registering.due("t1", signedIn("s1"), now = Registering.RETRY_MS))
        assertEquals(target, registering.due("t1", signedIn("s1"), now = 10 + Registering.RETRY_MS))
    }

    /** A sign-out takes the phone off the relay, and this process goes on. */
    @Test
    fun theSameAccountSignedInAgainIsRegisteredAgain() {
        val registering = Registering()
        val target = registering.due("t1", signedIn("s1"), now = 0)!!
        assertNull(registering.due("t1", out, now = 1))
        // The ended session's own answer, come late.
        registering.failed(target, now = 2)
        assertEquals(target, registering.due("t1", signedIn("s1"), now = 3))
    }

    @Test
    fun aMessageWithNoWordsIsShownOnlyToTheAccountWhoseSandboxSentIt() {
        assertTrue(NotifyService.notTheirs(out, "s1"))
        assertTrue(NotifyService.notTheirs(signedIn("s2"), "s1"))
        assertFalse(NotifyService.notTheirs(signedIn("s1", "s2"), "s1"))
        // A message that names no sandbox, and a list that could not be read, say nothing about whose it is.
        assertFalse(NotifyService.notTheirs(signedIn("s2"), ""))
        assertFalse(NotifyService.notTheirs(signedIn(unread = true), "s1"))
        assertFalse(NotifyService.notTheirs(Snapshot(), "s1"))
    }
}
