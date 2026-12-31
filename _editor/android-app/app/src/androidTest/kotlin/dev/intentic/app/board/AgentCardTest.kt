package dev.intentic.app.board

import android.view.View
import android.view.View.MeasureSpec
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.intentic.app.context
import dev.intentic.app.core.BoardCard
import dev.intentic.app.core.BoardLane
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.Ring
import dev.intentic.app.core.RingSeal
import dev.intentic.app.core.Standing
import dev.intentic.app.inSight
import dev.intentic.app.onMain
import dev.intentic.app.ui.Ui
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** A board card is a line tall unless it has more to say than its title, and the agents it started are its ring's count. */
@RunWith(AndroidJUnit4::class)
class AgentCardTest {
    private val trays = ArrayList<String>()
    private val acts = object : CardActs {
        override val canShip = true

        override fun open(card: BoardCard) = Unit

        override fun menu(card: BoardCard) = Unit

        override fun land(card: BoardCard) = Unit

        override fun react(card: BoardCard, emoji: String, on: Boolean) = Unit

        override fun tray(host: String, finished: Boolean) {
            trays += host
        }

        override fun answer(card: BoardCard, request: String, answer: CardAnswer, said: Int) = Unit

        override fun sheet(card: BoardCard, ownWords: Boolean) = Unit

        override fun review(card: BoardCard) = Unit

        override fun carryOn(card: BoardCard) = Unit

        override fun sendBooked(card: BoardCard) = Unit

        override fun pressFace(face: PageFace, press: PagePress, row: PageRow?) = Unit

        override fun openFace(face: PageFace, row: PageRow) = Unit
    }

    private fun card(id: String, title: String, lane: BoardLane = BoardLane.Active) = BoardCard(
        id = id, title = title, lane = lane, status = "idle", working = false, unread = false, updatedAt = NOW, familyCalls = 0u, failureOwn = false,
        ring = Ring(segments = 1u, filled = 0u, active = 0u, asking = false, seal = RingSeal.Open), answeredAt = NOW, calls = false,
        archived = false, canArchive = false, clearable = false, familyGoing = false, watching = false, reactions = emptyList(),
    )

    private val host = card("p", "Bridge the conversation rows").copy(working = true, startedAt = NOW - 65_000, activity = "Bash cat /tmp/out")
    private val riders = listOf(
        card("c1", "Write the row tests").copy(host = "p", working = true, startedAt = NOW - 5_000),
        card("c2", "Read the old rows", BoardLane.Finished).copy(host = "p"),
    )

    private fun shown(cards: List<BoardCard>, trays: TrayState = TrayState()): AgentCard = onMain {
        AgentCard(Ui(context), acts, AgeText(context)).apply {
            bind(boardRows(cards, trays = trays).filterIsInstance<BoardRow.Card>().first(), NOW.toLong())
            measure(MeasureSpec.makeMeasureSpec(dp(360), MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
            layout(0, 0, measuredWidth, measuredHeight)
        }
    }

    private fun dp(value: Int) = Ui(context).dp(value)

    private fun words(card: View) = inSight(card).filterIsInstance<TextView>().map { it.text.toString() }

    private fun ring(card: View) = inSight(card).filterIsInstance<RingView>().first()

    @Test
    fun aRunningCardIsItsTitleAndItsClockOnOneLine() {
        val card = shown(listOf(host))
        assertEquals(listOf("Bridge the conversation rows", AgeText(context).elapsed(65, most = 1)), words(card))
        assertEquals(dp(48), card.height)
        assertFalse("a ring that counts nobody took the card's press", ring(card).isClickable)
    }

    @Test
    fun theAgentsItStartedAreTheRingsCountUntilItIsPressed() {
        val shut = shown(listOf(host) + riders)
        assertEquals(dp(48), shut.height)
        assertEquals(2, words(shut).size)
        val ring = ring(shut)
        assertEquals(dp(48) to dp(48), ring.width to ring.height)
        assertTrue(ring.contentDescription.contains("2"))
        onMain { ring.performClick() }
        assertEquals(listOf("p"), trays)

        val open = words(shown(listOf(host) + riders, TrayState(open = setOf("p"))))
        assertTrue("Write the row tests" in open)
        assertFalse("a finished agent is behind its own press while another works", "Read the old rows" in open)
        // With nobody left at work they are all it has to show.
        assertTrue("Read the old rows" in words(shown(listOf(host, riders[1]), TrayState(open = setOf("p")))))
    }

    @Test
    fun anAgentThatAsksTheReaderStandsUnderAShutTray() {
        val asking = card("c3", "Run the migration", BoardLane.Attention).copy(host = "p", calls = true, standing = Standing.Permission)
        assertTrue("Run the migration" in words(shown(listOf(host, asking) + riders)))
    }

    private companion object {
        const val NOW = 1_800_000_000_000.0
    }
}
