package dev.intentic.app.shell

import dev.intentic.app.core.SandboxAccess
import dev.intentic.app.core.SandboxAccessAssistantInner
import dev.intentic.app.core.SessionState
import dev.intentic.app.core.SessionStateSignedInInner
import dev.intentic.app.sandboxRow
import dev.intentic.app.state.Face
import dev.intentic.app.state.Snapshot
import org.junit.Assert.assertEquals
import org.junit.Test

class PinLaunchTest {
    private val last = sandboxRow("last", "Work")
    private val target = sandboxRow("sandbox012345", "Work", asleep = true)
    private val ready = Snapshot(
        session = SessionState.SignedIn(SessionStateSignedInInner("a@example.com")),
        sandboxes = listOf(last, target),
        open = last.id,
        listed = true,
    )

    @Test
    fun waitsForSignInAndSelectionThenSwitchesOnceEvenAsTheBoardArrives() {
        val launch = PinLaunch(target.id)
        assertEquals(PinLaunch.Step.WAIT, launch.step(Snapshot(session = SessionState.SignedOut)))
        assertEquals(PinLaunch.Step.WAIT, launch.step(ready.copy(listed = false)))
        assertEquals(PinLaunch.Step.WAIT, launch.step(ready.copy(open = null)))
        assertEquals(PinLaunch.Step.SWITCH, launch.step(ready))
        assertEquals(PinLaunch.Step.WAIT, launch.step(ready.copy(boards = mapOf(target.id to emptyList()))))
        assertEquals(PinLaunch.Step.SHOW, launch.step(ready.copy(open = target.id)))
    }

    @Test
    fun neverOpensByNameOrSuffixOrFallsBackToAnotherSandbox() {
        for (missing in listOf("Work", "012345", "work-012345", "removed")) {
            assertEquals(PinLaunch.Step.UNAVAILABLE, PinLaunch(missing).step(ready))
        }
        val launch = PinLaunch(target.id)
        assertEquals(PinLaunch.Step.UNAVAILABLE, launch.step(ready.copy(sandboxes = listOf(last))))
        assertEquals(PinLaunch.Step.UNAVAILABLE, launch.step(ready.copy(sandboxes = listOf(target.copy(unfinished = true)), open = null)))
        assertEquals(PinLaunch.Step.UNAVAILABLE, launch.step(ready.copy(sandboxes = emptyList(), open = null)))
    }

    @Test
    fun aPinToTheOpenSandboxStillGoesHomeEvenAfterARenameOrChangeInAccess() {
        val assistant = SandboxAccess.Assistant(SandboxAccessAssistantInner(conversation = "home", opened = true))
        val updated = target.copy(name = "New name", role = "guest", access = assistant)
        val state = ready.copy(open = target.id, sandboxes = listOf(last, updated))
        assertEquals(PinLaunch.Step.SHOW, PinLaunch(target.id).step(state))
        assertEquals(Face.ASSISTANT, state.face)
    }
}
