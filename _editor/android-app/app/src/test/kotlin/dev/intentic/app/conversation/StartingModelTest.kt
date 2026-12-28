package dev.intentic.app.conversation

import dev.intentic.app.modelChoice
import dev.intentic.app.modelProvider
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class StartingModelTest {
    private val opus = modelChoice("opus", "5.6")
    private val earlier = modelChoice("opus", "5.5", older = true)
    private val sonnet = modelChoice("sonnet", "5.6")
    // Anthropic lists its newest first, and a sandbox starts Claude on the first it lists.
    private val claude = modelProvider("claude", opus, sonnet, earlier, default = sonnet.id, ladder = listOf("low", "high", "max"))
    private val gpt = modelChoice("gpt", "6")
    private val codex = modelProvider("codex", gpt, ladder = listOf("low", "high"))
    private val all = listOf(claude, codex)

    private fun picked(provider: String, model: String?, family: String? = null, exact: Boolean = false, effort: String? = null) =
        KeptPick(provider = provider, effort = effort, models = mapOf(provider to KeptModel(model, family, exact)))

    @After
    fun forget() {
        Catalog.providers = emptyList()
    }

    @Test
    fun aNewAgentStartsOnWhatWasLastPicked() =
        assertEquals(Picks(provider = "claude", model = opus.id, effort = "max"), StartingModel.of(all, picked("claude", opus.id, "opus", effort = "max"), null, listOf(gpt.id)))

    @Test
    fun aPickHoldsToItsLineAsNewerReleasesComeOut() =
        assertEquals(opus.id, StartingModel.of(all, picked("claude", earlier.id, "opus"), null, emptyList())?.model)

    // Picked with a newer one listed over it: it was meant.
    @Test
    fun anOlderReleasePickedOnPurposeStays() =
        assertEquals(earlier.id, StartingModel.of(all, picked("claude", earlier.id, "opus", exact = true), null, emptyList())?.model)

    @Test
    fun aSandboxWithNoPickOfItsOwnStartsOnTheLastAnywhere() =
        assertEquals(Picks(provider = "codex", model = gpt.id, effort = "high"), StartingModel.of(all, null, picked("codex", gpt.id, "gpt", effort = "high"), listOf(opus.id)))

    // An account picked by hand paid for that one agent: the next is the sandbox's to place, as on the web.
    @Test
    fun anAccountIsNotKeptForTheNextAgent() {
        Catalog.providers = all
        val kept = KeptPick().with(Picks(provider = "claude", model = opus.id, account = "work"))
        assertEquals(Picks(provider = "claude", model = opus.id), StartingModel.of(all, kept, null, emptyList()))
    }

    // One kept by an app that did keep the account still says the model.
    @Test
    fun whatAnOlderAppKeptIsStillRead() {
        assertEquals(picked("claude", opus.id, "opus", effort = "max"), KeptPick.read(picked("claude", opus.id, "opus", effort = "max").write()))
        assertEquals(KeptPick(provider = "claude", effort = "max"), KeptPick.read("""{"provider":"claude","account":"work","effort":"max"}"""))
        assertNull(KeptPick.read("not ours"))
    }

    @Test
    fun withNothingEverPickedItIsWhatTheNewestAgentRuns() {
        assertEquals(Picks(provider = "claude", model = opus.id), StartingModel.of(all, null, null, listOf("gone", earlier.id, gpt.id)))
        // And with no agent either, the sandbox's own.
        assertNull(StartingModel.of(all, null, null, emptyList()))
    }

    @Test
    fun aProviderThatCannotRunHereIsNotStartedOn() {
        val signedOut = listOf(modelProvider("claude", opus, runnable = false), codex)
        assertEquals("codex", StartingModel.of(signedOut, picked("claude", opus.id, "opus"), null, listOf(gpt.id))?.provider)
    }

    @Test
    fun anEffortTheModelDoesNotTakeIsLeftOff() =
        assertNull(StartingModel.of(all, picked("codex", gpt.id, "gpt", effort = "max"), null, emptyList())?.effort)

    // A message can be sent before the list is read; it goes to what was picked all the same.
    @Test
    fun beforeTheListIsReadThePickIsTakenAtItsWord() {
        assertEquals(Picks(provider = "claude", model = opus.id), StartingModel.of(emptyList(), picked("claude", opus.id, "opus"), null, emptyList()))
        assertNull(StartingModel.of(emptyList(), null, picked("claude", opus.id, "opus"), listOf(opus.id)))
    }

    @Test
    fun everyProviderKeepsItsOwnPick() {
        Catalog.providers = all
        val first = KeptPick().with(Picks(provider = "claude", model = earlier.id, effort = "high"))
        assertEquals(KeptModel(earlier.id, "opus", exact = true), first.models["claude"])
        val second = first.with(Picks(provider = "codex", model = gpt.id))
        assertEquals("codex", second.provider)
        // Its effort is still the reader's, as they said nothing of it.
        assertEquals("high", second.effort)
        assertEquals(earlier.id, StartingModel.model(claude, second)?.id)
        // Never picked on, a provider starts where its sandbox does.
        assertEquals(sonnet.id, StartingModel.model(claude, KeptPick())?.id)
    }

    @Test
    fun autoIsKeptOverThePickItStandsInFor() {
        Catalog.providers = all
        val kept = KeptPick().with(Picks(provider = "claude", model = opus.id)).with(Picks(auto = true))
        assertEquals(Picks(provider = "claude", model = opus.id, auto = true), StartingModel.of(all, kept, null, emptyList()))
        // Naming a model ends it.
        assertEquals(false, kept.with(Picks(provider = "claude", model = opus.id)).auto)
        assertEquals(Picks(auto = true), StartingModel.of(all, KeptPick(auto = true), null, emptyList()))
    }
}
