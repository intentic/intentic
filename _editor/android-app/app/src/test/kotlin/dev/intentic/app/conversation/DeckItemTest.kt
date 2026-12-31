package dev.intentic.app.conversation

import dev.intentic.app.core.AskCard
import dev.intentic.app.core.AskElsewhere
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.LeftItem
import dev.intentic.app.core.LeftKind
import dev.intentic.app.core.LeftOver
import dev.intentic.app.state.Vocabulary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What waits on the person in one conversation, from wherever it came: one order and one count. */
class DeckItemTest {
    private val card = DeckItem.Ask(
        AskCard(index = 0u, card = CardRow(kind = CardRowKind.Permission, requestId = "r1", pending = true, questions = emptyList()), label = "", alwaysAsks = false),
        secrets = true,
    )
    private val need = DeckItem.Elsewhere(AskElsewhere(agent = "a1", need = "n1", title = "Approve the release"))
    private val chat = DeckItem.Elsewhere(AskElsewhere(agent = "b2", title = "Rename the billing module"))
    private val land = DeckItem.Land(files = 7, added = 64, removed = 12, separate = false, words = Vocabulary.DEVELOPER)

    private fun left(vararg kinds: LeftKind) =
        DeckItem.Left(LeftOver("run", kinds.mapIndexed { at, kind -> LeftItem("i$at", "", kind, secret = false, ends = false) }), secrets = true)

    @Test
    fun whatParksTheTurnComesFirstAndWhatHoldsNothingUpLast() {
        val asked = left(LeftKind.Secret, LeftKind.Offer)
        assertEquals(listOf(card, asked, need, chat, land), DeckItem.inOrder(listOf(card), asked, listOf(need, chat), land))
        val offers = left(LeftKind.Offer)
        assertEquals(listOf(need, land, offers), DeckItem.inOrder(emptyList(), offers, listOf(need), land))
    }

    @Test
    fun aCardAskedAboveTheLoadedRowsWaitsAsOneInThem() {
        val above = DeckItem.Elsewhere(AskElsewhere(agent = "a1", need = "r0", title = "Delete the old bucket", above = true))
        assertTrue(above.waits)
        assertEquals(listOf(above, card, need), DeckItem.inOrder(listOf(card), null, listOf(above, need), null))
        // Its rows came meanwhile, and it is drawn as itself.
        val came = DeckItem.Elsewhere(AskElsewhere(agent = "a1", need = "r1", above = true))
        assertEquals(listOf(card), DeckItem.inOrder(listOf(card), null, listOf(came), null))
    }

    @Test
    fun everyQuestionCountsAndNeitherAnOfferNorTheLandDoes() {
        val items = DeckItem.inOrder(listOf(card), left(LeftKind.YesNo, LeftKind.Errand, LeftKind.Offer, LeftKind.Offer), listOf(need), land)
        assertEquals(listOf(1 to 4, 2 to 4, 4 to 4, null), items.indices.map { DeckItem.place(items, it) })
    }

    @Test
    fun oneThingAloneHasNoPlace() {
        assertNull(DeckItem.place(listOf(need), 0))
        assertNull(DeckItem.place(listOf(card, land), 0))
        assertNull(DeckItem.place(listOf(left(LeftKind.Offer, LeftKind.Offer)), 0))
    }

    @Test
    fun onlyWhatTheTurnWaitsOnOpensTheDeck() {
        assertEquals(listOf(true, true, false, false, false), listOf(card, left(LeftKind.Open), need, land, left(LeftKind.Offer)).map { it.waits })
    }
}
