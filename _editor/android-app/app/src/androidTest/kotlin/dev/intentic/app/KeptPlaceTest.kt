package dev.intentic.app

import android.app.Activity
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Rect
import android.view.View
import android.widget.EditText
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.recyclerview.widget.LinearLayoutManager
import androidx.recyclerview.widget.RecyclerView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.intentic.app.conversation.PinnedPrompt
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** What stays where it was, or clear of the phone's own bars, through what a phone does to a screen. */
@RunWith(AndroidJUnit4::class)
class KeptPlaceTest {
    private val RecyclerView.first: Int get() = (layoutManager as LinearLayoutManager).findFirstVisibleItemPosition()

    @Test
    fun theBoardIsAtItsTopOnceASearchIsClosed() {
        ActivityScenario.launch<Activity>(preview("PreviewBoard").putExtra("link", "live")).use {
            settle()
            val board = front()
            val search = context.getString(R.string.ui_search_bar_search)
            onMain { board.shown<View> { it.contentDescription == search }.performClick() }
            onMain { board.shown<EditText>().setText("polish plurals") }
            settle()
            onMain { board.shown<View> { it.contentDescription == context.getString(R.string.ui_action_close) }.performClick() }
            settle()
            assertEquals(0, onMain { board.shown<RecyclerView>().first })
        }
    }

    @Test
    fun aConversationTurnedKeepsItsPlaceAndItsWords() {
        ActivityScenario.launch<Activity>(preview("PreviewConversation").putExtra("rows", 200).putExtra("state", "idle")).use {
            settle(3_000)
            val chat = front()
            val list = onMain { chat.shown<RecyclerView>() }
            repeat(6) { onMain { list.drag(list.height / 2) } }
            settle(2_000)
            val place = onMain { (list.layoutManager as LinearLayoutManager).findLastCompletelyVisibleItemPosition() }
            for (way in listOf(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE, ActivityInfo.SCREEN_ORIENTATION_PORTRAIT)) {
                onMain { chat.requestedOrientation = way }
                settle(2_000)
                assertSame(chat, front())
            }
            assertEquals(Configuration.ORIENTATION_PORTRAIT, chat.resources.configuration.orientation)
            val now = onMain { (list.layoutManager as LinearLayoutManager).findLastCompletelyVisibleItemPosition() }
            assertTrue("read at $place, back at $now", now in place - 3..place + 3)
        }
    }

    /** As when Android closed the app meanwhile, or the look changed: the screen is made anew from what it kept. */
    @Test
    fun aConversationMadeAnewOpensWhereItWasRead() = madeAnew(up = 6)

    @Test
    fun aConversationMadeAnewAtItsEndOpensAtItsEnd() = madeAnew(up = 0)

    private fun madeAnew(up: Int) {
        ActivityScenario.launch<Activity>(preview("PreviewConversation").putExtra("rows", 200).putExtra("state", "idle")).use { scenario ->
            settle(3_000)
            val read = front()
            val before = onMain { read.shown<RecyclerView>() }
            repeat(up) { onMain { before.drag(before.height / 2) } }
            settle(2_000)
            fun RecyclerView.place() = getChildAt(0).let { Triple(getChildAdapterPosition(it), it.top, canScrollVertically(1)) }
            fun Activity.asked() = shown<PinnedPrompt>().contentDescription
            val was = onMain { before.place() }
            val question = onMain { read.asked() }
            assertEquals("up the conversation", up > 0, was.third)
            scenario.recreate()
            settle(3_000)
            val anew = front()
            val after = onMain { anew.shown<RecyclerView>() }
            assertTrue("a list of its own", after !== before)
            assertEquals("the row at the top, how far down it stands, and whether more is below", was, onMain { after.place() })
            assertEquals("the question pinned over the answer being read", question, onMain { anew.asked() })
            if (up > 0) return
            // Read off the rows once more, as any scroll does: the one pinned on opening was already that of the turn in sight.
            onMain { after.drag(after.height / 4) }
            onMain { after.drag(-after.height / 2) }
            settle(1_000)
            assertEquals(was, onMain { after.place() })
            assertEquals(question, onMain { anew.asked() })
        }
    }

    /** On its side the phone has its cutout and its buttons beside the board and More: nothing to press lies under either. */
    @Test
    fun aScreenOnItsSideStandsClearOfTheBars() {
        ActivityScenario.launch<Activity>(preview("PreviewBoard").putExtra("link", "live")).use {
            settle()
            val upright = front()
            onMain { upright.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
            settle(2_000)
            val board = front()
            onMain { board.standsClear() }
            onMain { board.shown<View> { it.isClickable && it.contentDescription?.startsWith(context.getString(R.string.browsers_browsers_more)) == true }.performClick() }
            settle(500)
            onMain { board.standsClear() }
            onMain { board.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
            settle()
        }
    }

    private fun Activity.standsClear() {
        val root = window.decorView
        val bars = checkNotNull(ViewCompat.getRootWindowInsets(root)).getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
        assertTrue("no bar stands beside a screen on its side here", bars.left + bars.right > 0)
        val clear = bars.left..root.width - bars.right
        val under = inSight(root).filter { it.isClickable }.filter { Rect().apply(it::getGlobalVisibleRect).run { left !in clear || right !in clear } }
        assertEquals(emptyList<String>(), under.map { "${it.javaClass.simpleName} ${it.contentDescription ?: (it as? TextView)?.text}" })
    }
}
