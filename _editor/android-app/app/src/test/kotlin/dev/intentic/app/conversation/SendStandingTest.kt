package dev.intentic.app.conversation

import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.ModelProvider
import dev.intentic.app.core.StartPlace
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SendStandingTest {
    private val now = 1_000_000_000L
    private val claude = ModelProvider(id = "claude", label = "Claude Code", runnable = true, models = emptyList(), accounts = emptyList(), loops = emptyList())

    private fun of(state: AccountStanding, until: Long? = null, offer: ModelProvider? = claude) =
        SendStanding.of(offer, AccountUsage(id = "a", state = state, until = until?.toDouble(), limits = emptyList()), null, now)

    @Test
    fun onlyWhatKeepsAMessageFromGoingIsInItsWay() {
        assertNull(of(AccountStanding.Ready))
        assertNull(of(AccountStanding.Unknown))
        assertNull(SendStanding.of(claude, null, null, now))
        assertEquals(SendStanding.Unconnected("Claude Code"), SendStanding.of(claude.copy(runnable = false), null, null, now))
        assertEquals(SendStanding.Blocked(AccountStanding.SignIn), of(AccountStanding.SignIn))
    }

    @Test
    fun aSpentAllowanceIsWaitedForWhereSomebodySaidUntilWhen() {
        assertEquals(SendStanding.Spent(now + 120_000), of(AccountStanding.Spent, until = now + 60_000))
        assertEquals(SendStanding.Blocked(AccountStanding.Spent), of(AccountStanding.Spent))
        // Past the time it gave, the reading is what is old.
        assertNull(of(AccountStanding.Spent, until = now - 1))
        assertEquals(SendStanding.Blocked(AccountStanding.Waiting), of(AccountStanding.Waiting))
    }

    private val z440 = StartPlace(runner = "z440", name = "Workshop", byItself = false)

    @Test
    fun anotherComputerIsOfferedUntilTheReaderSaysWhere() {
        val picks = Picks()
        val room = RoomElsewhere(picks)
        assertNull(room.offer)
        room.heard(z440)
        assertEquals(SendStanding.Busy("Workshop", moved = false), room.offer)
        assertNull(picks.runner)
        room.press()
        assertEquals("z440", picks.runner)
        assertNull(room.offer)
        // Said for this agent; the next is asked for itself.
        room.put(null)
        room.heard(z440)
        assertNull(room.offer)
        room.over()
        room.heard(z440)
        assertEquals(SendStanding.Busy("Workshop", moved = false), room.offer)
    }

    @Test
    fun oneTheSandboxMovesFollowsItUntilItIsKeptHere() {
        val picks = Picks()
        val room = RoomElsewhere(picks)
        room.heard(z440.copy(byItself = true))
        assertEquals("z440", picks.runner)
        assertEquals(SendStanding.Busy("Workshop", moved = true), room.offer)
        // This computer has room again.
        room.heard(null)
        assertNull(picks.runner)
        assertNull(room.offer)
        room.heard(z440.copy(byItself = true))
        room.press()
        assertNull(picks.runner)
        room.heard(z440.copy(byItself = true))
        assertNull(picks.runner)
    }

    @Test
    fun whereTheReaderPutItAlreadyStands() {
        val picks = Picks(runner = "omen")
        val room = RoomElsewhere(picks)
        room.heard(z440.copy(byItself = true))
        assertEquals("omen", picks.runner)
        assertNull(room.offer)
    }
}
