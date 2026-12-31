package dev.intentic.app.conversation

import android.graphics.Rect
import android.view.View
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.intentic.app.context
import dev.intentic.app.core.AskCard
import dev.intentic.app.core.AskElsewhere
import dev.intentic.app.core.CardAnswer
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.CardRowKind
import dev.intentic.app.core.LeftAnswer
import dev.intentic.app.inSight
import dev.intentic.app.onMain
import dev.intentic.app.overlaps
import dev.intentic.app.ui.Ui
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** A card waiting on the person, in the room there is for it: its words never run under its answers. */
@RunWith(AndroidJUnit4::class)
class AskDeckTest {
    private val steps = (1..60).map { "$it. Step $it of a plan far longer than the screen." }

    @Test
    fun aLongPlanIsCutAtItsAnswers() =
        laid(width = 380, height = 700, low = false) { deck ->
            val words = deck.seen(steps.first())
            val approve = deck.seen("Approve")
            assertTrue("$words over $approve", words.bottom <= approve.top)
            assertEquals(emptyList<String>(), overlaps(deck))
        }

    /** A phone held sideways with its keyboard up: the answers beside the words, and the whole height for both. */
    @Test
    fun withNoHeightItsAnswersStandBesideItsWords() =
        laid(width = 680, height = 170, low = true) { deck ->
            val title = deck.seen("Add soft deletes")
            val words = deck.seen(steps.first())
            val approve = deck.seen("Approve")
            assertTrue("$title and $words end before $approve", maxOf(title.right, words.right) <= approve.left)
            assertTrue("a line under its title: $words", words.height() >= Ui.Type.BODY.sp)
            assertEquals(emptyList<String>(), overlaps(deck))
        }

    @Test
    fun givenTheHeightBackItStandsAsItDid() {
        fun places(deck: AskDeck) = inSight(deck).filterIsInstance<TextView>().map { it.text.toString() to Rect().also(it::getGlobalVisibleRect) }
        laid(width = 380, height = 700, low = false) { deck ->
            val before = places(deck)
            deck.low(true)
            deck.lay(680, 170)
            deck.low(false)
            deck.lay(380, 700)
            assertEquals(before, places(deck))
        }
    }

    private fun View.seen(starts: String): Rect {
        val view = inSight(this).filterIsInstance<TextView>().first { it.text.startsWith(starts) }
        return Rect().also { assertTrue("$starts is in sight", view.getGlobalVisibleRect(it)) }
    }

    private fun View.lay(width: Int, height: Int) {
        val density = resources.displayMetrics.density
        measure(View.MeasureSpec.makeMeasureSpec((width * density).toInt(), View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec((height * density).toInt(), View.MeasureSpec.AT_MOST))
        layout(0, 0, measuredWidth, measuredHeight)
    }

    private fun laid(width: Int, height: Int, low: Boolean, read: (AskDeck) -> Unit) =
        onMain {
            val deck = AskDeck(Ui(context), Nobody)
            deck.low(low)
            deck.items(listOf(DeckItem.Ask(plan(), secrets = false)))
            deck.lay(width, height)
            read(deck)
        }

    private fun plan() = AskCard(
        index = 0u,
        card = CardRow(kind = CardRowKind.Plan, requestId = "r1", pending = true, questions = emptyList()),
        label = "Add soft deletes",
        body = steps.joinToString("\n"),
        alwaysAsks = false,
    )

    private object Nobody : DeckHost {
        override fun answer(answer: CardAnswer, failed: (String?) -> Unit) = Unit
        override fun answerLeft(answers: List<LeftAnswer>, done: (failed: String?, sent: Boolean) -> Unit) = Unit
        override fun openPage(pageId: String) = Unit
        override fun openOnWeb() = Unit
        override fun openTerminal(requestId: String) = Unit
        override fun showAsk(requestId: String) = Unit
        override fun rowMenu(position: Int, text: CharSequence, select: () -> Unit) = Unit
        override fun notes() = ""
        override fun clearNotes() = Unit
        override fun showInChat(index: Int) = Unit
        override fun land() = Unit
        override fun requestLand() = Unit
        override fun review() = Unit
        override fun onTop(ask: AskCard?) = Unit
        override fun writeAnswer() = Unit
        override fun sendBox() = false
        override fun openWeb(route: String) = Unit
        override val owns = true
        override fun waitsUntil(): String? = null
        override val agent = "a1"
        override fun openAsk(ask: AskElsewhere) = Unit
    }
}
