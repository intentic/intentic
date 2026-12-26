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
            repeat(6) { onMain { list.scrollBy(0, -list.height / 2) } }
            settle(500)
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
