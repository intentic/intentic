package dev.intentic.app.conversation

import dev.intentic.app.core.CheckKind
import dev.intentic.app.core.StartBranch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PicksTest {
    private val chosen = Picks(
        provider = "claude", model = "claude-opus-4-5", effort = "high", account = "work", runner = "z440",
        actsAs = "sales", private = true, lands = true, fromBranch = StartBranch("root", "develop"), fromCopy = "a1", fresh = Fresh("a1", CheckKind.Test),
        loop = "opencode", thinking = false, fast = true,
    )

    // The next new agent is not private, on another computer or on one account, because the last one was; the model stays, as on the web.
    @Test
    fun theNextAgentKeepsOnlyTheModelAndHowItRuns() {
        assertEquals(Picks(provider = "claude", model = "claude-opus-4-5", effort = "high", loop = "opencode", thinking = false), chosen.next())
    }

    // A private agent being written is still private after the screen is made again.
    @Test
    fun keptOverAScreenMadeAgain() {
        assertEquals(chosen, Picks.read(chosen.write()))
        assertEquals(Picks(), Picks.read(null))
        assertEquals(Picks(), Picks.read("not ours"))
    }

    // "Off" cleared the choice in a sandbox that lands by itself too, and the work a person had held landed.
    @Test
    fun workIsHeldWhereTheSandboxLandsItAndLandsWhereItHoldsIt() {
        val lands = Landing(byDefault = true)
        val holds = Landing(byDefault = false)
        val picks = Picks()
        // Nothing picked: the sandbox's own answer is shown, and none is sent.
        assertEquals(true, picks.landsIn(lands))
        assertEquals(false, picks.landsIn(holds))
        assertNull(picks.options(emptyList(), opening = true).lands)

        picks.land(false, lands, fork = false)
        assertEquals(false, picks.landsIn(lands))
        assertEquals(false, picks.options(emptyList(), opening = true).lands)
        // Back to the sandbox's own: the conversation follows it again.
        picks.land(true, lands, fork = false)
        assertNull(picks.options(emptyList(), opening = true).lands)

        picks.land(true, holds, fork = false)
        assertEquals(true, picks.options(emptyList(), opening = true).lands)
        picks.land(false, holds, fork = false)
        assertNull(picks.options(emptyList(), opening = true).lands)
    }

    // One that says nothing takes the hold on what it was cut from.
    @Test
    fun aForkAlwaysSaysWhetherItsWorkLands() {
        val lands = Landing(byDefault = true)
        val picks = Picks(lands = false)
        picks.land(true, lands, fork = true)
        assertEquals(true, picks.options(emptyList(), opening = true).lands)
        picks.land(false, lands, fork = true)
        assertEquals(false, picks.options(emptyList(), opening = true).lands)
    }

    @Test
    fun becomesAllOfAnother() = assertEquals(chosen, Picks().apply { become(chosen) })
}
