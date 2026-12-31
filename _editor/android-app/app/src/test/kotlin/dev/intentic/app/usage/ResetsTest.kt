package dev.intentic.app.usage

import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.PlanLimit
import dev.intentic.app.modelChoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ResetsTest {
    private val minute = 60_000L
    private val hour = 60 * minute
    private val now = 1_000 * hour
    private val opus = modelChoice("claude-opus", "5.6")

    private fun limit(id: String, used: Double, resetsAt: Long?, models: List<String> = emptyList()) =
        PlanLimit(id = id, used = used, spent = used >= 100, resetsAt = resetsAt?.toDouble(), models = models)

    private fun account(vararg limits: PlanLimit, state: AccountStanding = AccountStanding.Ready, until: Long? = null) =
        AccountUsage(id = "a", state = state, until = until?.toDouble(), limits = limits.toList())

    @Test
    fun aMessageWaitsOnlyForAnAllowanceSomebodySaidIsBack() {
        assertNull(Resets.awaited(account(limit("5h", 60.0, now + 2 * hour)), opus, now))
        // A minute after it: at the instant itself the provider may still refuse.
        assertEquals(now + 2 * hour + minute, Resets.awaited(account(limit("5h", 100.0, now + 2 * hour)), opus, now))
        assertEquals(now + 3 * hour + minute, Resets.awaited(account(state = AccountStanding.Spent, until = now + 3 * hour), opus, now))
        assertNull(Resets.awaited(account(state = AccountStanding.Spent), opus, now))
        assertNull(Resets.awaited(account(state = AccountStanding.Spent, until = now - minute), opus, now))
        assertNull(Resets.awaited(account(state = AccountStanding.SignIn, until = now + hour), opus, now))
        // Another family's allowance is not the one it spends.
        assertNull(Resets.awaited(account(limit("sonnet", 100.0, now + hour, listOf("sonnet"))), opus, now))
    }

    @Test
    fun aResetIsATimeOnEitherSideOfIt() {
        val session = limit("5h", 60.0, now + 3 * hour)
        val week = limit("week", 20.0, now + 50 * hour)
        val untouched = limit("opus", 0.0, now + 9 * hour, listOf("opus"))
        assertEquals(
            listOf(
                Reset(session, now + 2 * hour + minute, now + 3 * hour + minute, awaited = false),
                Reset(week, now + 49 * hour + minute, now + 50 * hour + minute, awaited = false),
            ),
            Resets.of(account(week, session, untouched), opus, now),
        )
        // Within the hour there is no hour before it.
        assertEquals(null, Resets.of(account(limit("5h", 60.0, now + 20 * minute)), opus, now).single().before)
    }

    @Test
    fun aSpentAllowanceIsWaitedForBeforeAnyOther() {
        val session = limit("5h", 100.0, now + 3 * hour)
        val week = limit("week", 80.0, now + 3 * hour + 30 * minute)
        assertEquals(
            listOf(
                Reset(session, null, now + 3 * hour + minute, awaited = true),
                // An hour before the week's reset the session is still spent.
                Reset(week, null, now + 3 * hour + 31 * minute, awaited = false),
            ),
            Resets.of(account(week, session), opus, now),
        )
        // Nothing published but the refusal's own word.
        assertEquals(listOf(Reset(null, null, now + 4 * hour + minute, awaited = true)), Resets.of(account(state = AccountStanding.Spent, until = now + 4 * hour), opus, now))
    }
}
