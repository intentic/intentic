package dev.intentic.app

import android.app.Activity
import android.view.View
import android.widget.EditText
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** The foot of the root screens as a reader uses it: the line a new agent is asked for in, and the tabs that take turns with it. */
@RunWith(AndroidJUnit4::class)
class FootLineTest {
    private val newAgent = context.getString(R.string.chat_words_new_agent)
    private val asks = "$newAgent, ${context.getString(R.string.chat_words_new_agent_ask)}"
    private val tabs = context.getString(R.string.shell_mobile_rail_show_tabs)

    private fun board(look: (Activity) -> Unit) {
        ActivityScenario.launch<Activity>(preview("PreviewBoard").putExtra("link", "live")).use {
            settle(3_500)
            look(front())
        }
    }

    /** Whether something so named comes to be on screen: what folds and closes takes a moment, more of one on a busy machine. */
    private fun Activity.has(said: String): Boolean = comes { inSight(window.decorView).any { it.contentDescription == said } }

    private fun Activity.names(): String = onMain { inSight(window.decorView).mapNotNull { it.contentDescription } }.joinToString(" | ")

    private fun comes(there: () -> Boolean): Boolean {
        repeat(50) {
            if (onMain(there)) return true
            Thread.sleep(200)
        }
        return false
    }

    private fun Activity.press(said: String) {
        onMain { shown<View> { it.contentDescription == said }.performClick() }
        settle()
    }

    private fun Activity.back() {
        onMain { (this as androidx.activity.ComponentActivity).onBackPressedDispatcher.onBackPressed() }
        settle()
    }

    @Test
    fun whatIsWrittenAndNotSentIsReadInTheLine() = board { board ->
        board.press(asks)
        val box = onMain { board.shown<EditText>() }
        assertTrue("the caret is in the box", comes { box.isFocused })
        onMain { box.setText("Look at the tests\nand mend them") }
        board.back()
        assertTrue("the sheet is gone", comes { inSight(board.window.decorView).none { it is EditText } })
        assertTrue(board.names(), board.has("$newAgent, Look at the tests and mend them"))
        // And it is there to go on with.
        board.press("$newAgent, Look at the tests and mend them")
        assertEquals("Look at the tests\nand mend them", onMain { box.text.toString() })
        onMain { box.setText("") }
        board.back()
        assertTrue(board.names(), board.has(asks))
    }

    @Test
    fun theTabsOpenOverTheLineAndBackFoldsThem() = board { board ->
        board.press(tabs)
        assertTrue("the line gave its place", comes { inSight(board.window.decorView).none { it.contentDescription == asks } })
        assertTrue("a plus stands for it", board.has(newAgent))
        board.back()
        assertTrue(board.names(), board.has(asks))
        assertTrue("the board is still in front", front() === board)
    }

    @Test
    fun aNewAgentIsAskedForOnEveryTab() = board { board ->
        board.press(tabs)
        onMain { board.shown<View> { it.contentDescription?.startsWith(context.getString(R.string.browsers_browsers_more)) == true && it.isClickable }.performClick() }
        settle()
        board.press(newAgent)
        assertTrue(comes { board.shown<EditText>().isFocused })
        board.back()
        assertTrue("back on the plus it came from", board.has(newAgent))
    }
}
