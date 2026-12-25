package dev.intentic.app.conversation

import dev.intentic.app.core.AgentMode
import dev.intentic.app.core.StartBranch
import org.junit.Assert.assertEquals
import org.junit.Test

class PicksTest {
    private val chosen = Picks(
        provider = "claude", model = "claude-opus-4-5", effort = "high", account = "work", mode = AgentMode.Plan, runner = "z440",
        actsAs = "sales", private = true, lands = true, fromBranch = StartBranch("root", "develop"), fromCopy = "a1",
    )

    // The next new agent is not private, or on another computer, because the last one was; the model stays, as on the web.
    @Test
    fun theNextAgentKeepsOnlyTheModel() {
        assertEquals(Picks(provider = "claude", model = "claude-opus-4-5", effort = "high", account = "work"), chosen.next())
    }

    // A private agent being written is still private after the screen is made again.
    @Test
    fun keptOverAScreenMadeAgain() {
        assertEquals(chosen, Picks.read(chosen.write()))
        assertEquals(Picks(), Picks.read(null))
        assertEquals(Picks(), Picks.read("not ours"))
    }

    @Test
    fun becomesAllOfAnother() = assertEquals(chosen, Picks().apply { become(chosen) })
}
