package dev.intentic.app

import android.app.Activity
import android.content.pm.ActivityInfo
import android.graphics.Rect
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.view.inspector.WindowInspector
import android.widget.EditText
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.recyclerview.widget.RecyclerView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import dev.intentic.app.conversation.AskCardView
import dev.intentic.app.conversation.AskDeck
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/**
 * A phone held sideways: Android would give the keyboard an editor of its own over the whole screen there. What is written
 * stays in its own box, over the keyboard, with the words just before it beside it.
 */
@RunWith(AndroidJUnit4::class)
class SidewaysTest {
    @Test
    fun aMessageIsWrittenUnderTheConversation() {
        val chat = preview("PreviewConversation").putExtra("rows", 40).putExtra("state", "idle")
        sideways(chat) { screen ->
            val box = onMain { screen.shown<EditText>() }
            typing(box)
            onMain {
                val list = screen.shown<RecyclerView>()
                val seen = Rect().also(list::getGlobalVisibleRect)
                assertTrue("a few lines of what was said before: ${seen.height()} px", seen.height() >= 3 * box.lineHeight)
                assertFalse("and those the last ones", list.canScrollVertically(1))
            }
        }
    }

    /** With a question waiting, the box answers that: its words are the ones that stay. */
    @Test
    fun aQuestionIsAnsweredInTheBoxUnderIt() {
        val chat = preview("PreviewConversation").putExtra("rows", 40).putExtra("state", "running").putExtra("asks", true)
        sideways(chat) { screen ->
            val box = onMain { screen.shown<EditText>() }
            typing(box)
            onMain {
                val card = screen.shown<AskCardView>()
                val seen = Rect()
                assertTrue("the card is in sight", card.getGlobalVisibleRect(seen))
                assertTrue("two lines of it: ${seen.height()} px", seen.height() >= 2 * box.lineHeight)
                assertEquals("each word and press in a place of its own", emptyList<String>(), overlaps(screen.shown<AskDeck>()))
            }
        }
    }

    @Test
    fun aNewAgentIsToldWhatToDoInItsSheet() =
        sideways(preview("PreviewBoard").putExtra("newagent", true)) { screen ->
            typing(onMain { screen.shown<EditText>() })
        }

    @Test
    fun theBoardIsSearchedOverItsCards() =
        sideways(preview("PreviewBoard").putExtra("link", "live")) { screen ->
            onMain { screen.shown<View> { it.contentDescription == context.getString(R.string.ui_search_bar_search) }.performClick() }
            settle()
            typing(onMain { screen.shown<EditText>() })
        }

    @Test
    fun aCardIsAnsweredInItsSheet() =
        sideways(preview("PreviewBoard").putExtra("link", "live")) { screen ->
            val own = "${context.getString(R.string.chat_chat_question_card_other)}…"
            onMain { screen.shown<TextView> { it.text.toString() == own }.performClick() }
            settle(2_000)
            // The sheet is a window of its own.
            typing(onMain { WindowInspector.getGlobalWindowViews().flatMap(::inSight).filterIsInstance<EditText>().first { it.isFocused } })
        }

    /** [preview] opened and turned on its side, and turned back once [read] is done. */
    private fun sideways(preview: android.content.Intent, read: (Activity) -> Unit) {
        ActivityScenario.launch<Activity>(preview).use {
            settle(2_500)
            val upright = front()
            onMain { upright.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE }
            settle(2_000)
            val screen = front()
            try {
                read(screen)
            } finally {
                onMain { screen.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_PORTRAIT }
                settle(1_000)
            }
        }
    }

    /** Puts the caret in [box] and brings the keyboard up: the box stays, whole and over it, and wide enough to write in. */
    private fun typing(box: EditText) {
        val keyboard = context.getSystemService(InputMethodManager::class.java)
        onMain {
            box.requestFocus()
            keyboard.showSoftInput(box, 0)
        }
        settle(2_000)
        val asked = EditorInfo().also { onMain { box.onCreateInputConnection(it) } }.imeOptions
        assertTrue("the keyboard is asked to leave the screen to the app", asked and EditorInfo.IME_FLAG_NO_EXTRACT_UI != 0)
        assertFalse("and does", keyboard.isFullscreenMode)
        onMain {
            val insets = checkNotNull(ViewCompat.getRootWindowInsets(box))
            assertTrue("the keyboard is up", insets.isVisible(WindowInsetsCompat.Type.ime()))
            val seen = Rect()
            assertTrue("the box is on screen", box.getGlobalVisibleRect(seen))
            assertEquals("all of it", box.height, seen.height())
            val on = IntArray(2).also(box.rootView::getLocationOnScreen)
            val top = on[1] + box.rootView.height - insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            val foot = IntArray(2).also(box::getLocationOnScreen)[1] + box.height
            assertTrue("over the keyboard: $foot, the keyboard from $top", foot <= top)
        }
    }
}
