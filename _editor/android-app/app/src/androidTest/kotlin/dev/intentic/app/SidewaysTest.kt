package dev.intentic.app

import android.app.Activity
import android.content.Intent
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
import dev.intentic.app.board.AgentCard
import dev.intentic.app.conversation.AskCardView
import dev.intentic.app.conversation.AskDeck
import dev.intentic.app.conversation.ChatsSheet
import dev.intentic.app.conversation.PickSheet
import dev.intentic.app.state.AppState
import dev.intentic.app.ui.Ui
import dev.intentic.device.IntenticDevice
import dev.intentic.device.tools.InstalledApp
import dev.intentic.device.ui.AppPicker
import dev.intentic.device.ui.PairActivity
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import dev.intentic.device.ui.Ui as DeviceUi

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
            typing(windowed<EditText> { it.isFocused })
        }

    /** The rename's dialog, opened from a card's menu: its box and its Save both over the keyboard. */
    @Test
    fun anAgentIsRenamedInItsDialog() =
        sideways(preview("PreviewBoard").putExtra("link", "live")) { screen ->
            onMain { screen.shown<AgentCard>().getChildAt(0).performLongClick() }
            settle()
            press(AppState.snapshot.words.renameAgent)
            settle()
            typing(windowed<EditText>())
            over(windowed<TextView> { it.text.toString().equals(context.getString(R.string.ui_action_save), ignoreCase = true) })
        }

    /** A long list is narrowed in its sheet, and some of what is found is in sight. */
    @Test
    fun aListIsNarrowedInItsSheet() =
        sideways(preview("PreviewBoard").putExtra("link", "live")) { screen ->
            onMain {
                PickSheet(screen, Ui(screen), "Model").searchable("Search models").fill { sheet ->
                    (1..12).map { "Model $it" }.filter { it.lowercase().contains(sheet.query) }.forEach { sheet.row(it) {} }
                }.show()
            }
            settle()
            typing(windowed<EditText>())
            over(windowed<TextView> { it.text.toString() == "Model 1" })
        }

    @Test
    fun aChatIsSearchedInItsSheet() =
        sideways(preview("PreviewBoard").putExtra("link", "live")) { screen ->
            onMain { ChatsSheet(screen, null) {}.show(AppState.snapshot.board.orEmpty()) }
            settle()
            typing(windowed<EditText>())
            over(windowed<TextView> { it.text.toString() == context.getString(R.string.chat_words_new_agent) && it.rootView.findFocus() is EditText })
        }

    /** Both steps of signing in: the address and the code mailed to it, each with its press in reach. */
    @Test
    fun anAddressAndItsCodeAreTypedOnTheirScreen() =
        sideways(preview("PreviewFirst").putExtra("state", "signin")) { screen ->
            val address = onMain { screen.shown<EditText>() }
            typing(address)
            over(windowed<TextView> { it.text.toString() == context.getString(R.string.auth_email_sign_in_email_me_code) })
            onMain { address.setText("ada@example.com") }
            press(R.string.auth_email_sign_in_email_me_code)
            settle()
            typing(onMain { screen.shown<EditText>() })
            over(windowed<TextView> { it.text.toString() == context.getString(R.string.ui_action_sign_in) })
        }

    /** Agent on this phone: the code that pairs it. */
    @Test
    fun aPairingCodeIsPastedOnItsScreen() =
        sideways(Intent(context, PairActivity::class.java)) { screen -> typing(onMain { screen.shown<EditText>() }) }

    /** Agent on this phone: an app found by its name, with some of what is found in sight. */
    @Test
    fun anAppIsFoundInItsDialog() =
        sideways(IntenticDevice.settings(context)) { screen ->
            onMain { AppPicker.show(screen, DeviceUi(screen), (1..12).map { InstalledApp("com.example.app$it", "App $it") }) {} }
            settle()
            typing(windowed<EditText>())
            over(windowed<TextView> { it.text.toString() == "App 1" })
        }

    /** [preview] opened and turned on its side, and turned back once [read] is done. */
    private fun sideways(preview: Intent, read: (Activity) -> Unit) {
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

    /** The first [T] that is [among] those asked for in any window of this app, the newest first: a sheet or a dialog has one of its own. */
    private inline fun <reified T : View> windowed(crossinline among: (T) -> Boolean = { true }): T =
        onMain { checkNotNull(WindowInspector.getGlobalWindowViews().reversed().flatMap(::inSight).filterIsInstance<T>().firstOrNull { among(it) }) { "no ${T::class.simpleName} in any window" } }

    /** Presses what is called [name], or the row it is in. */
    private fun press(name: Int) {
        val words = windowed<TextView> { it.text.toString() == context.getString(name) }
        onMain { generateSequence<View>(words) { it.parent as? View }.first(View::isClickable).performClick() }
    }

    /** [view] is in sight, whole and over the keyboard. */
    private fun over(view: View) =
        onMain {
            val insets = checkNotNull(ViewCompat.getRootWindowInsets(view))
            val seen = Rect()
            assertTrue("$view is on screen", view.getGlobalVisibleRect(seen))
            assertEquals("all of it", view.height, seen.height())
            val on = IntArray(2).also(view.rootView::getLocationOnScreen)
            val top = on[1] + view.rootView.height - insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            val foot = IntArray(2).also(view::getLocationOnScreen)[1] + view.height
            assertTrue("over the keyboard: $foot, the keyboard from $top", foot <= top)
        }

    /** Puts the caret in [box] and brings the keyboard up: the box stays, whole and over it, and wide enough to write in. */
    private fun typing(box: EditText) {
        val keyboard = context.getSystemService(InputMethodManager::class.java)
        fun up() = onMain { checkNotNull(ViewCompat.getRootWindowInsets(box)).isVisible(WindowInsetsCompat.Type.ime()) }
        // A window that came up a moment ago is not listened to yet: asked again until the keyboard comes.
        var asks = 0
        do {
            onMain {
                box.requestFocus()
                keyboard.showSoftInput(box, 0)
            }
            settle(1_000)
        } while (!up() && ++asks < 8)
        assertTrue("the keyboard is up", up())
        settle(1_000)
        val asked = EditorInfo().also { onMain { box.onCreateInputConnection(it) } }.imeOptions
        assertTrue("the keyboard is asked to leave the screen to the app", asked and EditorInfo.IME_FLAG_NO_EXTRACT_UI != 0)
        assertFalse("and does", keyboard.isFullscreenMode)
        over(box)
        // One given less than it asks for keeps its place and cuts its words.
        onMain { assertTrue("as tall as it asks to be: ${box.height} px", box.height >= maxOf(box.minimumHeight, box.lineHeight)) }
    }
}
