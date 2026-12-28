package dev.intentic.app.conversation

import dev.intentic.app.boardCard
import dev.intentic.app.core.AccountChoice
import dev.intentic.app.core.AccountStanding
import dev.intentic.app.core.AccountUsage
import dev.intentic.app.core.CardPick
import dev.intentic.app.core.ProviderUsage
import dev.intentic.app.modelChoice
import dev.intentic.app.modelProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

/** What the composer and its picker say a conversation runs on, against the web's (`runServing.ts`) and the sandbox's own rule. */
class RunsTest {
    private val opus = modelChoice("opus", "5.6")
    private val sonnet = modelChoice("sonnet", "5.6")
    private val claude = modelProvider("claude", opus, sonnet, default = sonnet.id).copy(accounts = listOf(account("lab", signedOut = true), account("studio"), account("work")))
    private val gpt = modelChoice("gpt", "6")
    private val codex = modelProvider("codex", gpt)
    // The same model, paid by the key.
    private val key = modelProvider("endpoint/anthropic", opus, beside = "claude")

    // An agent at work on the account that was picked for it, or that the sandbox put it on.
    private val running = boardCard("a", working = true).copy(provider = "claude", model = opus.id, effort = "high", account = "work")

    private fun account(id: String, signedOut: Boolean = false) = AccountChoice(id, id, needsSignIn = signedOut)

    private fun usage(next: String?) =
        ProviderUsage("claude", "Claude", next, listOf("lab" to AccountStanding.SignIn, "studio" to AccountStanding.Ready, "work" to AccountStanding.Spent).map { (id, state) -> AccountUsage(id, state = state, limits = emptyList()) })

    @Before
    fun read() {
        Catalog.providers = listOf(claude, codex, key)
    }

    @After
    fun forget() {
        Catalog.providers = emptyList()
    }

    // It read "Any account" here, over the account the agent was running on.
    @Test
    fun aRunningAgentIsOnItsOwnAccount() {
        val runs = Runs.of(running)
        assertEquals("claude" to opus.id, Picks().goesOn(runs))
        assertEquals("work", Picks().paidBy(runs))
        // Spent as it is, and whatever the sandbox would pick for another.
        assertEquals(Serving("work", placed = false), Serving.of(claude, "work", said = "studio", usage("studio")))
    }

    @Test
    fun aPickHereStandsOverIt() {
        val runs = Runs.of(running)
        assertEquals("studio", Picks(provider = "claude", model = opus.id, account = "studio").paidBy(runs))
        // Another model of the same provider is no other account.
        val other = Picks(provider = "claude", model = sonnet.id)
        assertEquals("claude" to sonnet.id, other.goesOn(runs))
        assertEquals("work", other.paidBy(runs))
        // Another provider is, and starts on its own model.
        assertEquals("codex" to gpt.id, Picks(provider = "codex").goesOn(runs))
        assertNull(Picks(provider = "codex").paidBy(runs))
    }

    // Picked in a browser while a turn runs: the next message goes there, and the turn finishes where it is.
    @Test
    fun aPickMadeElsewhereIsWhereTheNextMessageGoes() {
        val moved = Runs.of(running.copy(picked = CardPick("claude", account = "studio")))
        assertEquals("claude" to opus.id, Picks().goesOn(moved))
        assertEquals("studio", Picks().paidBy(moved))
        assertEquals("high", moved.effort)
        val crossed = Runs.of(running.copy(picked = CardPick("codex", model = gpt.id)))
        assertEquals("codex" to gpt.id, Picks().goesOn(crossed))
        assertNull(Picks().paidBy(crossed))
        assertNull(crossed.effort)
        assertEquals(opus.id, crossed.turn)
        // Picked back here, it is on its own account again.
        assertEquals("work", Picks(provider = "claude", model = opus.id).paidBy(crossed))
    }

    // The key lists the sign-in's models too, and the first to list one is not the one it runs on.
    @Test
    fun aModelTwoProvidersListIsTheOneItRunsOn() {
        val runs = Runs.of(running.copy(provider = key.id, account = null))
        assertEquals(key.id to opus.id, Picks().goesOn(runs))
        assertNull(Picks().paidBy(runs))
    }

    @Test
    fun withNoAccountItIsTheOneTheSandboxWouldPlaceItOn() {
        assertNull(Picks().paidBy(Runs()))
        assertEquals(Serving("work", placed = true), Serving.of(claude, null, said = "work", usage("studio")))
        // Before it has answered, and where it does not: what it said of its accounts, else the first signed in.
        assertEquals(Serving("studio", placed = true), Serving.of(claude, null, said = null, usage("studio")))
        assertEquals(Serving("studio", placed = true), Serving.of(claude, null, said = null, usage = null))
    }

    // Its requests go over all its accounts, so none of them is the one it runs on.
    @Test
    fun aProviderTheSandboxBalancesIsOnNoneOfItsAccounts() = assertNull(Serving.of(codex, null, said = null, ProviderUsage("codex", "Codex", "team", listOf(AccountUsage("team", state = AccountStanding.Ready, limits = emptyList())))))

    @Test
    fun aNewConversationRunsOnNothingYet() {
        assertEquals(Runs(), Runs.of(null))
        assertEquals("claude" to sonnet.id, Picks().goesOn(Runs()))
    }
}
