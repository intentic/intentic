package dev.intentic.app.usage

import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.PlanLimit
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.modelChoice
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AllowancesTest {
    private fun limit(id: String, used: Double, spent: Boolean = used >= 100, resetsAt: Double? = null, models: List<String> = emptyList()) =
        PlanLimit(id = id, used = used, spent = spent, resetsAt = resetsAt, models = models)

    private fun account(id: String, vararg limits: PlanLimit, state: AccountStanding = AccountStanding.Ready, until: Double? = null) =
        AccountUsage(id = id, state = state, until = until, limits = limits.toList())

    private fun provider(vararg accounts: AccountUsage, next: String? = null) = ProviderUsage(id = "claude", label = "Claude Code", next = next, accounts = accounts.toList())

    @Test
    fun aGaugeDrawsTheLimitsEveryModelSpends() {
        val week = limit("week", 38.0)
        val opus = limit("opus", 90.0, models = listOf("opus"))
        val session = limit("5h", 12.0)
        assertEquals(listOf(week, session), Allowances.lanes(account("a", week, opus, session)))
        // A plan that only meters its models by family has nothing else to draw.
        assertEquals(listOf(opus), Allowances.lanes(account("a", opus)))
        assertEquals(week, Allowances.tightest(account("a", week, opus, session)))
    }

    @Test
    fun aFamilyRunningLowDoesNotSpeakForTheOthers() {
        val gemini = limit("gemini", 20.0, models = listOf("gemini"))
        val claude = limit("claude", 93.0, models = listOf("claude"))
        val pools = account("a", gemini, claude)
        assertEquals(gemini, Allowances.tightest(pools))
        assertEquals(claude, Allowances.own(pools, modelChoice("claude-opus", "4.6")))
        assertNull(Allowances.own(pools, modelChoice("gemini-pro", "3.5")))
        // Beside a limit every model spends, a family's own is worth a word only where it leaves less.
        val opus = limit("opus", 61.0, models = listOf("opus"))
        assertEquals(opus, Allowances.own(account("b", limit("week", 38.0), opus), modelChoice("claude-opus", "5.6")))
        assertNull(Allowances.own(account("b", limit("week", 70.0), opus), modelChoice("claude-opus", "5.6")))
    }

    @Test
    fun aSpentLimitHasNothingLeftWhateverItsFigure() {
        assertEquals(0.0, Allowances.left(limit("week", 99.4, spent = true)), 0.0)
        // Its provider rounds, and it still serves.
        assertEquals(0.0, Allowances.left(limit("week", 100.0, spent = false)), 0.0)
        assertEquals(listOf(Level.PLENTY, Level.LOW, Level.EMPTY), listOf(40.0, 80.0, 95.0).map { Allowances.level(limit("week", it)) })
    }

    @Test
    fun theGaugeIsOfTheAccountAnAgentWouldRunOn() {
        val full = account("full", limit("week", 5.0))
        val worn = account("worn", limit("week", 70.0))
        val spent = account("spent", limit("week", 100.0), state = AccountStanding.Spent, until = 500.0)
        val sooner = account("sooner", limit("week", 100.0), state = AccountStanding.Spent, until = 200.0)
        val out = account("out", state = AccountStanding.SignIn)
        assertEquals("worn", Allowances.serving(provider(spent, full, worn, next = "worn"))?.id)
        assertEquals("full", Allowances.serving(provider(spent, worn, full))?.id)
        assertEquals("sooner", Allowances.serving(provider(out, spent, sooner))?.id)
    }

    @Test
    fun aProviderWithNothingToSayIsNotOnTheStrip() {
        val quiet = provider(account("a", state = AccountStanding.Unknown))
        val out = provider(account("a", state = AccountStanding.SignIn))
        assertEquals(listOf(out), Allowances.gauges(listOf(quiet, out)).map { it.provider })
    }

    @Test
    fun aModelIsOutOfReachWhileItsOwnLimitIsSpentOnEveryAccount() {
        val opus = modelChoice("claude-opus", "5.6")
        val sonnet = modelChoice("claude-sonnet", "5.6")
        val worn = account("a", limit("week", 40.0), limit("opus", 100.0, resetsAt = 900.0, models = listOf("Opus")))
        val spent = account("b", limit("week", 100.0), state = AccountStanding.Spent, until = 300.0)
        assertEquals(900.0, Allowances.back(worn, opus)!!, 0.0)
        assertNull(Allowances.back(worn, sonnet))
        assertEquals(300.0, Allowances.back(listOf(worn, spent), opus)!!, 0.0)
        assertNull(Allowances.back(listOf(worn, spent), sonnet))
        // "opus" is not a word of "opusculum", nor does nobody's reading keep a model back.
        assertNull(Allowances.back(worn, modelChoice("opusculum", "1")))
        assertNull(Allowances.back(emptyList(), opus))
    }

    @Test
    fun aModelOutOfReachIsListedUnderTheOnesThatRun() {
        val models = listOf(modelChoice("claude-opus", "5.5"), modelChoice("gemini-neon", "4"), modelChoice("gemini-helium", "4.1"), modelChoice("gemini-flash", "3.8"))
        val google = account("a", limit("claude", 100.0, models = listOf("claude")), limit("neon", 100.0, models = listOf("neon")), limit("flash", 10.0, models = listOf("helium", "flash")))
        assertEquals(listOf(models[2], models[3], models[0], models[1]), Allowances.readyFirst(listOf(google), models))
        assertEquals(models, Allowances.readyFirst(emptyList(), models))
    }
}
