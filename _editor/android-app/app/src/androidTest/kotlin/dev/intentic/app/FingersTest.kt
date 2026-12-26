package dev.intentic.app

import android.accessibilityservice.AccessibilityService
import android.app.Activity
import android.content.Intent
import android.graphics.PointF
import android.graphics.Rect
import android.os.SystemClock
import android.text.Selection
import android.text.Spannable
import android.view.InputDevice
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.inspector.WindowInspector
import android.widget.EditText
import android.widget.TextView
import androidx.recyclerview.widget.RecyclerView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.runner.lifecycle.Stage
import dev.intentic.app.conversation.ConversationActivity
import dev.intentic.app.conversation.RowView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith

/** What a hurried or a second finger does: two at once, and one that taps twice. */
@RunWith(AndroidJUnit4::class)
class FingersTest {
    private val automation = InstrumentationRegistry.getInstrumentation().uiAutomation

    @Test
    fun twoCardsPressedAtOnceOpenOne() {
        ActivityScenario.launch<Activity>(preview("PreviewBoard").putExtra("link", "live")).use {
            // Past the fixture's second word, which moves the list by a line.
            settle(3_500)
            val board = front()
            val (one, other) = onMain { listOf("Pick the checkout flow", "Soft deletes").map { middle(board.named(it)) } }
            touch(listOf(one, other), listOf(one, other))
            settle()
            val opened = listOf(Stage.RESUMED, Stage.PAUSED, Stage.STOPPED, Stage.STARTED).flatMap(::activities).filterIsInstance<ConversationActivity>()
            assertEquals(1, opened.size)
        }
    }

    @Test
    fun aSecondTapOnSendTouchesNothingUnderTheSheet() {
        ActivityScenario.launch<Activity>(preview("PreviewBoard").putExtra("link", "live").putExtra("newagent", true).putExtra(Intent.EXTRA_TEXT, "Look at the tests")).use {
            settle(4_000)
            val board = front()
            onMain { if (inSight(board.window.decorView).filterIsInstance<EditText>().none { it.text.isNotEmpty() }) board.shown<EditText>().setText("Look at the tests") }
            settle(500)
            val send = onMain { middle(board.named(context.getString(R.string.ui_action_send))) }
            var pressed = 0
            onMain { board.shown<RecyclerView>().setOnTouchListener { _, _ -> pressed++; false } }
            touch(listOf(send), listOf(send))
            // As far apart as two taps still are one double tap to Android, and the sheet's own closing is over.
            Thread.sleep(ViewConfiguration.getDoubleTapTimeout().toLong())
            touch(listOf(send), listOf(send))
            settle()
            assertEquals(0, pressed)
            assertTrue(front() === board)
        }
    }

    @Test
    fun aSheetFollowsTheFingerDownAndGoes() {
        ActivityScenario.launch<Activity>(preview("PreviewBoard").putExtra("link", "live")).use {
            settle(3_500)
            val board = front()
            onMain { board.named("acme-shop").performClick() }
            settle(1_000)
            assertFalse("the sandboxes' sheet is up", onMain { board.hasWindowFocus() })
            val (across, tall) = onMain { board.window.decorView.run { width / 2f to height.toFloat() } }
            // By its head: a little, and it settles back; most of its height, and it goes.
            touch(listOf(PointF(across, tall * 0.78f)), listOf(PointF(across, tall * 0.8f)))
            settle(600)
            assertFalse("still up", onMain { board.hasWindowFocus() })
            touch(listOf(PointF(across, tall * 0.78f)), listOf(PointF(across, tall * 0.97f)))
            settle(800)
            assertTrue("pulled down, it is gone", onMain { board.hasWindowFocus() })
        }
    }

    @Test
    fun aPinchLeavesAConversationAsItWas() {
        ActivityScenario.launch<Activity>(preview("PreviewConversation").putExtra("rows", 60).putExtra("state", "idle")).use {
            settle(3_000)
            val chat = front()
            val list = onMain { Rect().apply(chat.shown<RecyclerView>()::getGlobalVisibleRect) }
            val x = list.exactCenterX()
            val near = listOf(PointF(x, list.exactCenterY() - 100), PointF(x, list.exactCenterY() + 100))
            val far = listOf(PointF(x, list.top + 200f), PointF(x, list.bottom - 200f))
            touch(near, far)
            touch(far, near)
            settle()
            assertTrue(front() === chat)
        }
    }

    @Test
    fun backEndsASelectionAndStaysInTheConversation() = selecting("idle")

    @Test
    fun backEndsASelectionWhileAnAnswerStreamsIn() = selecting("running")

    /** Reading higher up in an answer longer than the screen, while the rest of it is being written. */
    @Test
    fun whatIsReadStaysPutWhileTheAnswerGrows() {
        val chat = preview("PreviewConversation").putExtra("rows", 60).putExtra("state", "running").putExtra("stream", true).putExtra("prose", 30)
        ActivityScenario.launch<Activity>(chat).use {
            settle(4_500)
            val screen = front()
            val list = onMain { screen.shown<RecyclerView>() }
            val at = onMain { Rect().apply(list::getGlobalVisibleRect).let { PointF(it.exactCenterX(), it.exactCenterY()) } }
            touch(listOf(at), listOf(PointF(at.x, at.y + 300)))
            // Past the fling.
            settle(1_500)
            fun row() = onMain { list.getChildAt(list.childCount - 1).let { Triple(list.getChildAdapterPosition(it), it.top, it.height) } }
            val before = row()
            settle(2_000)
            val after = row()
            assertEquals("the same row", before.first, after.first)
            assertTrue("it goes on being written: ${before.third} to ${after.third}", after.third > before.third)
            assertEquals("its top, and with it every line on screen", before.second, after.second)
            // Done writing, the agent takes two steps, said over the answer in the same row, and the row is laid out whole.
            val read = onMain { list.lineAt(list.height / 2) }
            settle(6_000)
            assertEquals("the line read, and where", read, onMain { list.lineAt(list.height / 2) })
        }
    }

    // The words of the line at [y] down the list, and that line's top on it.
    private fun RecyclerView.lineAt(y: Int): Pair<String, Int> {
        val view = (0 until childCount).map(::getChildAt).first { it.top <= y && it.bottom > y } as RowView
        val row = view.row!!
        val into = view.top + view.top()
        val piece = row.pieces.last { into + it.top <= y }
        val line = piece.layout.getLineForVertical(y - into - piece.top)
        return row.text.substring(piece.layout.getLineStart(line)).take(60) to into + piece.top + piece.layout.getLineTop(line)
    }

    // A row's words selected from its menu, the system's copy toolbar over them: Back puts that away, as in any text.
    private fun selecting(state: String) {
        val chat = preview("PreviewConversation").putExtra("rows", 60).putExtra("state", state).putExtra("stream", state == "running").putExtra("prose", 10)
        ActivityScenario.launch<Activity>(chat).use {
            settle(3_000)
            val screen = front()
            val list = onMain { screen.shown<RecyclerView>() }
            val at = onMain { Rect().apply(list::getGlobalVisibleRect).let { PointF(it.exactCenterX() / 2, it.exactCenterY()) } }
            touch(listOf(at), listOf(at), ViewConfiguration.getLongPressTimeout() + 300L)
            // Long enough for an answer to go on by some lines under the menu.
            settle(2_000)
            val pick = context.getString(R.string.chat_message_menu_select_text)
            onMain {
                val words = checkNotNull(WindowInspector.getGlobalWindowViews().flatMap(::inSight).firstOrNull { (it as? TextView)?.text?.toString() == pick }) { "no menu came up" }
                generateSequence<View>(words) { it.parent as? View }.first(View::isClickable).performClick()
            }
            settle(1_200)
            val text = onMain { inSight(list).filterIsInstance<TextView>().first { it.isTextSelectable } }
            assertTrue("a word is selected", onMain { text.selectionEnd > text.selectionStart })
            val line = onMain { text.layout.run { Rect().also { getLineBounds(getLineForOffset(text.selectionStart), it) } } }
            val top = onMain { IntArray(2).also(text::getLocationOnScreen)[1] + text.totalPaddingTop }
            assertTrue("it is the word under the finger, at ${at.y}, not at ${top + line.top}", at.y.toInt() in top + line.top..top + line.bottom)
            // Taken further with the handles, and kept while the answer goes on under it.
            onMain { Selection.setSelection(text.text as Spannable, 0, PICKED) }
            settle(1_500)
            assertEquals("the words picked", PICKED, onMain { text.takeIf(View::isAttachedToWindow)?.selectionEnd })
            ours()
            assertTrue("a phone's back is taken", automation.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK))
            settle(1_000)
            assertTrue("still in the conversation", front() === screen)
            assertEquals("the row is drawn again", 0, onMain { inSight(list).filterIsInstance<TextView>().count { it.isTextSelectable } })
        }
    }

    /** The press whose name starts with [words]. */
    private fun Activity.named(words: String): View = shown { it.isClickable && (it.contentDescription ?: "").startsWith(words) }

    private fun middle(view: View): PointF = Rect().apply(view::getGlobalVisibleRect).let { PointF(it.exactCenterX(), it.top + it.height() * 0.3f) }

    /** Fingers put down at [from] one after the other, moved to [to] over [ms], and lifted. */
    private fun touch(from: List<PointF>, to: List<PointF>, ms: Long = 120) {
        ours()
        val down = SystemClock.uptimeMillis()
        send(down, MotionEvent.ACTION_DOWN, from.take(1))
        if (from.size > 1) send(down, MotionEvent.ACTION_POINTER_DOWN or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), from)
        for (step in 1..STEPS) {
            Thread.sleep(ms / STEPS)
            if (from != to) send(down, MotionEvent.ACTION_MOVE, from.zip(to) { a, b -> PointF(a.x + (b.x - a.x) * step / STEPS, a.y + (b.y - a.y) * step / STEPS) })
        }
        if (from.size > 1) send(down, MotionEvent.ACTION_POINTER_UP or (1 shl MotionEvent.ACTION_POINTER_INDEX_SHIFT), to)
        send(down, MotionEvent.ACTION_UP, to.take(1))
    }

    private fun send(down: Long, action: Int, at: List<PointF>) {
        val fingers = Array(at.size) { MotionEvent.PointerProperties().apply { id = it; toolType = MotionEvent.TOOL_TYPE_FINGER } }
        val places = Array(at.size) { MotionEvent.PointerCoords().apply { x = at[it].x; y = at[it].y; pressure = 1f; size = 1f } }
        val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, at.size, fingers, places, 0, 0, 1f, 1f, 0, 0, InputDevice.SOURCE_TOUCHSCREEN, 0)
        automation.injectInputEvent(event, true)
        event.recycle()
    }

    private companion object {
        const val STEPS = 10
        const val PICKED = 30
    }
}
