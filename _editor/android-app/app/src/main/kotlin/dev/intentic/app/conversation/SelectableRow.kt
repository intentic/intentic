package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.os.SystemClock
import android.util.TypedValue
import android.view.ActionMode
import android.view.Gravity
import android.view.InputDevice
import android.view.Menu
import android.view.MenuItem
import android.view.MotionEvent
import android.widget.FrameLayout
import android.widget.TextView
import dev.intentic.app.core.Spans

/**
 * The stand-in a long press swaps in for a drawn row: a selectable TextView over the same styled text, laid out the
 * same, with the word under the finger already selected and the system's copy toolbar up. When that toolbar goes away
 * the row goes back to being drawn ([done]).
 */
@SuppressLint("ViewConstructor")
class SelectableRow(context: Context, private val look: RowLook, private val done: () -> Unit) : FrameLayout(context) {
    private val text = Words(context).apply {
        setTextIsSelectable(true)
        typeface = look.sans
        // Broken into lines as RowCache breaks the drawn row, so the stand-in is the same height and the word under
        // the finger is the same word.
        breakStrategy = android.text.Layout.BREAK_STRATEGY_SIMPLE
        hyphenationFrequency = android.text.Layout.HYPHENATION_FREQUENCY_NONE
        // A TextView makes a line with a fallback font's glyph (a bullet, a glyph's placeholder) taller; StaticLayout,
        // which drew the row, does not by default.
        if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.P) isFallbackLineSpacing = false
        includeFontPadding = false
        customSelectionActionModeCallback = object : ActionMode.Callback {
            override fun onCreateActionMode(mode: ActionMode, menu: Menu) = true

            override fun onPrepareActionMode(mode: ActionMode, menu: Menu) = false

            override fun onActionItemClicked(mode: ActionMode, item: MenuItem) = false

            override fun onDestroyActionMode(mode: ActionMode) {
                post { done() }
            }
        }
    }

    /** The words, on the grounds the drawn row has under its inline code. */
    private class Words(context: Context) : TextView(context) {
        override fun onDraw(canvas: Canvas) {
            layout?.let {
                canvas.save()
                canvas.translate(totalPaddingLeft.toFloat(), totalPaddingTop.toFloat())
                Washes.of(it, 0, it.text.length)?.draw(canvas)
                canvas.restore()
            }
            super.onDraw(canvas)
        }
    }

    // The drawn row, whose topic's line and date stand above it here too, and how far in it starts.
    private var row: Built? = null
    private var side = 0

    init {
        addView(text)
        setWillNotDraw(false)
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        row?.let { look.drawOver(canvas, it, width, side) }
    }

    fun bind(row: Built, sideways: Int, x: Float, y: Float) {
        val user = row.kind == Spans.VIEW_USER
        val boxed = row.kind == Spans.VIEW_BOX
        val gap = look.dp(RowView.GAP)
        this.row = row
        side = sideways
        // Framed and padded as the drawn row is, so the rows around it keep their places.
        val pad = if (user) look.dp(RowCache.BUBBLE_PADDING) else if (boxed) look.dp(RowCache.BOX_PADDING) else 0
        val padY = if (user) look.dp(RowCache.BUBBLE_PADDING_Y) else pad
        text.text = row.text
        text.setTextSize(TypedValue.COMPLEX_UNIT_PX, look.paintFor(row.kind).textSize)
        text.setTextColor(look.paintFor(row.kind).color)
        text.setLineSpacing(0f, look.lineSpacing(row.kind))
        text.setPadding(pad, padY, pad, padY)
        text.background = if (user || boxed) android.graphics.drawable.GradientDrawable().apply {
            setColor(if (user) look.bubble else look.box)
            if (user) {
                val round = look.dp(RowView.BUBBLE_RADIUS).toFloat()
                val tight = look.dp(RowView.BUBBLE_TIGHT).toFloat()
                cornerRadii = floatArrayOf(round, round, tight, tight, round, round, round, round)
            } else {
                cornerRadius = look.dp(RowView.BOX_RADIUS).toFloat()
            }
            if (boxed) setStroke(look.dp(1f), look.cardLine)
        } else null
        text.layoutParams = LayoutParams(if (user) LayoutParams.WRAP_CONTENT else LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT).apply {
            gravity = if (user) Gravity.END else Gravity.START
            setMargins(sideways, gap + look.over(row) + (if (user) look.dp(RowView.PROMPT_ROOM) else 0), sideways, gap)
        }
        // A wrapped TextView takes all of its maximum width, so the bubble's is its widest line's: the drawn row's
        // lines all fit that, and each broke because the next word did not fit a wider one, so they break the same.
        if (user) text.maxWidth = row.bubbleWidth + 2 * pad
        // Once laid out, the long press the drawn row took is played again on the text, so the word under the finger
        // is the one selected, as in any text view.
        post { pressAt(x - text.left, y - text.top) }
    }

    private fun pressAt(x: Float, y: Float) {
        val now = SystemClock.uptimeMillis()
        // A finger's, said so: for a press of no source newer Androids show neither the handles nor the copy toolbar, as for
        // a mouse. (2026-12-25, Android 17) The word was marked and could not be copied, and Back left the conversation.
        fun press(action: Int) = MotionEvent.obtain(now, SystemClock.uptimeMillis(), action, x, y, 0).apply { source = InputDevice.SOURCE_TOUCHSCREEN }
        val down = press(MotionEvent.ACTION_DOWN)
        text.onTouchEvent(down)
        text.performLongClick(x, y)
        // Lifted where it went down: the editor puts up the copy toolbar when the long press ends.
        val up = press(MotionEvent.ACTION_UP)
        text.onTouchEvent(up)
        down.recycle()
        up.recycle()
    }
}
