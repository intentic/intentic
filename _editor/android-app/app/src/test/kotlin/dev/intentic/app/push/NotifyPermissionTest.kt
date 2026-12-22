package dev.intentic.app.push

import dev.intentic.app.boardCard
import dev.intentic.app.core.BoardAsk
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.SandboxAccess
import dev.intentic.app.core.SandboxAccessAssistantInner
import dev.intentic.app.core.Standing
import dev.intentic.app.push.NotifyPermission.Press
import dev.intentic.app.push.NotifyPermission.State
import dev.intentic.app.sandboxRow
import dev.intentic.app.state.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** This phone's Notifications row (on, off, blocked), what its press does, and when the leave is asked unprompted. */
class NotifyPermissionTest {
    private val tiramisu = 33

    @Test
    fun theRowSaysOnOffOrBlocked() {
        assertEquals(State.ON, NotifyPermission.decide(tiramisu, configured = true, enabled = true, granted = true, asked = true, rationale = false))
        // Never asked, or refused once: the press asks.
        assertEquals(State.OFF, NotifyPermission.decide(tiramisu, configured = true, enabled = false, granted = false, asked = false, rationale = false))
        assertEquals(State.OFF, NotifyPermission.decide(tiramisu, configured = true, enabled = false, granted = false, asked = true, rationale = true))
        // Refused for good: only Android's settings.
        val blocked = NotifyPermission.decide(tiramisu, configured = true, enabled = false, granted = false, asked = true, rationale = false)
        assertEquals(State.BLOCKED, blocked)
        assertEquals(Press.SETTINGS, NotifyPermission.pressFor(tiramisu, granted = false, state = blocked))
        assertEquals(Press.ASK, NotifyPermission.pressFor(tiramisu, granted = false, state = State.OFF))
        // Before Android 13, or with the leave given and the app's notifications turned off there: its settings.
        assertEquals(State.OFF, NotifyPermission.decide(31, configured = true, enabled = false, granted = true, asked = false, rationale = false))
        assertEquals(Press.SETTINGS, NotifyPermission.pressFor(31, granted = true, state = State.OFF))
        assertEquals(Press.SETTINGS, NotifyPermission.pressFor(tiramisu, granted = true, state = State.OFF))
    }

    @Test
    fun askedOnceAnAgentOfTheirsWaits() {
        val ask = BoardAsk(kind = CardRowKind.Question, requestId = "req_1", title = "Which checkout?", options = emptyList(), inline = false, steps = emptyList())
        val waiting = boardCard("a", lane = BoardLane.Attention).copy(ask = ask, standing = Standing.Question)
        assertTrue(NotifyPermission.waitsOnMe(listOf(waiting), "me@x.dev"))
        assertTrue(NotifyPermission.waitsOnMe(listOf(waiting.copy(owner = "Me@X.dev")), "me@x.dev"))
        assertFalse(NotifyPermission.waitsOnMe(listOf(waiting.copy(owner = "someone@x.dev")), "me@x.dev"))
        assertFalse(NotifyPermission.waitsOnMe(listOf(boardCard("b", lane = BoardLane.Attention)), "me@x.dev"))
        assertFalse(NotifyPermission.waitsOnMe(null, "me@x.dev"))
    }

    @Test
    fun askedOnceTheAssistantHasBeenSpokenTo() {
        fun on(opened: Boolean): Snapshot {
            val access = SandboxAccess.Assistant(SandboxAccessAssistantInner(conversation = "home-1", opened = opened))
            return Snapshot(sandboxes = listOf(sandboxRow("s1", "one", "guest", access = access)), open = "s1")
        }
        assertFalse(NotifyPermission.worthAsking(on(opened = false), "me@x.dev"))
        assertTrue(NotifyPermission.worthAsking(on(opened = true), "me@x.dev"))
        assertFalse(NotifyPermission.worthAsking(Snapshot(), "me@x.dev"))
    }
}
