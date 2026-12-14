package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import android.os.Build
import android.os.Bundle
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.ViewConfiguration
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityNodeInfo.AccessibilityAction
import android.widget.OverScroller
import android.widget.Toast
import androidx.recyclerview.widget.RecyclerView
import dev.intentic.app.R
import dev.intentic.app.core.Spans
import kotlin.math.abs

/**
 * A transcript row: draws the pieces [RowCache] laid out, so measuring is reading their height and drawing is replaying
 * their lines. No TextView: no span watching, no editor, no second measure. A prompt sits in a bubble on the right, a
 * report or a subagent's news in a frame; a hidden row (drawn by another) takes no room at all.
 *
 * A tap on one of the row's presses does what it says ([onPress]); a code block, an output or a table scrolls sideways
 * under a finger and a code block has a Copy in its corner. Where the finger went down is kept, for the selectable
 * stand-in a long press swaps in. TalkBack hears the row as one stop, its presses and copies as its actions.
 */
@SuppressLint("ViewConstructor")
class RowView(context: Context, private val look: RowLook, private val bubbled: Boolean = true) : View(context) {
    private val bubble = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.bubble }
    private val frame = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.cardLine
        style = Paint.Style.STROKE
        strokeWidth = look.dp(1f).toFloat()
    }
    private val wash = Paint()
    private val bounds = RectF()
    private val padding = look.dp(RowCache.BUBBLE_PADDING)
    private val boxPadding = look.dp(RowCache.BOX_PADDING)
    private val gap = look.dp(GAP)
    private val radius = look.dp(14f).toFloat()
    private val boxRadius = look.dp(BOX_RADIUS).toFloat()
    private val copySize = look.dp(COPY_SIZE)
    private val copyInset = look.dp(COPY_INSET)
    private val target = look.dp(TARGET)
    private val reach = look.dp(REACH)
    private val configuration = ViewConfiguration.get(context)
    private val slop = configuration.scaledTouchSlop
    private val scroller = OverScroller(context)
    private var velocity: VelocityTracker? = null

    var touchX = 0f
        private set
    var touchY = 0f
        private set

    /** What a tap on one of the row's presses does: its `Spans.ACT_*` and the value it acts on. */
    var onPress: ((action: Int, value: Int) -> Unit)? = null

    // Which row this view shows (its adapter position), and how far each of its wide pieces is scrolled.
    private var at = RecyclerView.NO_POSITION
    private var scrolls = IntArray(0)
    // The wide piece under the finger, and the one being dragged or flung, by index; -1 for none.
    private var grabbed = -1
    private var dragging = -1
    private var flung = -1
    private var grabbedAt = 0
    private var longPressed = false

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_YES
        isFocusable = true
    }

    /** Shows [row] as the list's row [position]: a view moved to another row starts its blocks unscrolled. */
    fun show(row: Built, position: Int) {
        if (position != at) {
            at = position
            scrolls.fill(0)
            scroller.forceFinished(true)
            flung = -1
        }
        this.row = row
    }

    var row: Built? = null
        set(value) {
            val resized = field?.height != value?.height || field?.bubbleWidth != value?.bubbleWidth || field?.kind != value?.kind
            field = value
            val pieces = value?.pieces?.size ?: 0
            if (scrolls.size != pieces) scrolls = scrolls.copyOf(pieces)
            val hidden = value?.kind == Spans.VIEW_HIDDEN
            importantForAccessibility = if (hidden) IMPORTANT_FOR_ACCESSIBILITY_NO else IMPORTANT_FOR_ACCESSIBILITY_YES
            isFocusable = !hidden
            if (resized) requestLayout()
            invalidate()
        }

    private val inBubble: Boolean get() = bubbled && row?.kind == Spans.VIEW_USER
    private val boxed: Boolean get() = row?.kind == Spans.VIEW_BOX

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val row = row
        val text = row?.height ?: 0
        val height = when {
            row?.kind == Spans.VIEW_HIDDEN -> 0
            inBubble -> text + 2 * padding + 2 * gap
            boxed -> text + 2 * boxPadding + 2 * gap
            else -> text + 2 * gap
        }
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), height)
    }

    // Where the text starts, and how wide its column is: what a wide piece is clipped to and scrolls under.
    private fun left(row: Built): Int = when {
        inBubble -> width - paddingRight - row.bubbleWidth - padding
        boxed -> paddingLeft + boxPadding
        else -> paddingLeft
    }

    private fun top(): Int = gap + if (inBubble) padding else if (boxed) boxPadding else 0

    private fun column(): Int = width - paddingLeft - paddingRight - if (boxed) 2 * boxPadding else 0

    private fun farthest(piece: Piece): Int = (piece.inset + piece.layout.width - column()).coerceAtLeast(0)

    override fun onDraw(canvas: Canvas) {
        val row = row ?: return
        if (row.kind == Spans.VIEW_HIDDEN) return
        if (inBubble) {
            val right = width - paddingRight
            bounds.set((right - row.bubbleWidth - 2 * padding).toFloat(), gap.toFloat(), right.toFloat(), (height - gap).toFloat())
            canvas.drawRoundRect(bounds, radius, radius, bubble)
        } else if (boxed) {
            val half = frame.strokeWidth / 2
            bounds.set(paddingLeft + half, gap + half, width - paddingRight - half, height - gap - half)
            canvas.drawRoundRect(bounds, boxRadius, boxRadius, bubble)
            canvas.drawRoundRect(bounds, boxRadius, boxRadius, frame)
        }
        val left = left(row).toFloat()
        val top = top().toFloat()
        val column = column().toFloat()
        for (index in row.pieces.indices) {
            val piece = row.pieces[index]
            canvas.save()
            canvas.translate(left, top + piece.top)
            if (piece.wide) {
                // Scrolled under a clip from its indent, so a hung output's indent stays clear as it moves.
                canvas.clipRect(piece.indent.toFloat(), -piece.pad.toFloat(), column, (piece.layout.height + piece.pad).toFloat())
                if (piece.code) {
                    wash.color = piece.wash
                    canvas.drawRect(piece.indent.toFloat(), -piece.pad.toFloat(), column, (piece.layout.height + piece.pad).toFloat(), wash)
                }
                canvas.translate((piece.inset - scrolls[index]).toFloat(), 0f)
            }
            piece.layout.draw(canvas)
            canvas.restore()
            if (piece.code) drawCopy(canvas, left + column, top + piece.top - piece.pad)
        }
    }

    // A code block's Copy: the web's copy glyph on the row's own colour, in the block's top right corner.
    private fun drawCopy(canvas: Canvas, right: Float, top: Float) {
        val glyph = look.glyph(Glyphs.COPY) ?: return
        val chip = copySize + 2 * copyInset
        bounds.set(right - chip - copyInset, top + copyInset, right - copyInset, top + copyInset + chip)
        canvas.drawRoundRect(bounds, boxRadius / 2, boxRadius / 2, bubble)
        canvas.drawRoundRect(bounds, boxRadius / 2, boxRadius / 2, frame)
        val x = (bounds.left + copyInset).toInt()
        val y = (bounds.top + copyInset).toInt()
        glyph.setBounds(x, y, x + copySize, y + copySize)
        glyph.setTint(look.inks.muted)
        glyph.draw(canvas)
    }

    override fun performLongClick(): Boolean {
        longPressed = true
        return super.performLongClick()
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        val row = row
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                touchX = event.x
                touchY = event.y
                longPressed = false
                dragging = -1
                grabbed = if (row == null) -1 else wideAt(row, event.y)
                if (grabbed >= 0) {
                    scroller.forceFinished(true)
                    flung = -1
                    grabbedAt = scrolls[grabbed]
                    velocity = (velocity ?: VelocityTracker.obtain()).apply {
                        clear()
                        addMovement(event)
                    }
                }
                val taken = super.onTouchEvent(event)
                return taken || grabbed >= 0 || (row?.presses?.isNotEmpty() == true)
            }
            MotionEvent.ACTION_MOVE -> {
                if (grabbed >= 0) velocity?.addMovement(event)
                val dx = event.x - touchX
                if (dragging < 0 && grabbed >= 0 && abs(dx) > slop && abs(dx) > abs(event.y - touchY)) {
                    // Sideways over a wide piece: this row scrolls it, and the list and the long press stand aside.
                    dragging = grabbed
                    parent?.requestDisallowInterceptTouchEvent(true)
                    cancelLongPress()
                    val cancel = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
                    super.onTouchEvent(cancel)
                    cancel.recycle()
                }
                if (dragging >= 0 && row != null) {
                    scrolls[dragging] = (grabbedAt - dx.toInt()).coerceIn(0, farthest(row.pieces[dragging]))
                    invalidate()
                    return true
                }
            }
            MotionEvent.ACTION_UP -> {
                if (dragging >= 0 && row != null) {
                    fling(row, dragging)
                    letGo()
                    return true
                }
                val tapped = !longPressed && abs(event.x - touchX) < slop && abs(event.y - touchY) < slop &&
                    event.eventTime - event.downTime < ViewConfiguration.getLongPressTimeout()
                letGo()
                val taken = super.onTouchEvent(event)
                return (tapped && row != null && tap(row, event.x, event.y)) || taken
            }
            MotionEvent.ACTION_CANCEL -> letGo()
        }
        return super.onTouchEvent(event)
    }

    private fun letGo() {
        grabbed = -1
        dragging = -1
        velocity?.recycle()
        velocity = null
    }

    private fun fling(row: Built, index: Int) {
        val tracker = velocity ?: return
        tracker.computeCurrentVelocity(1000, configuration.scaledMaximumFlingVelocity.toFloat())
        val speed = tracker.xVelocity.toInt()
        if (abs(speed) < configuration.scaledMinimumFlingVelocity) return
        flung = index
        scroller.fling(scrolls[index], 0, -speed, 0, 0, farthest(row.pieces[index]), 0, 0)
        postInvalidateOnAnimation()
    }

    override fun computeScroll() {
        if (flung < 0 || flung >= scrolls.size) return
        if (scroller.computeScrollOffset()) {
            scrolls[flung] = scroller.currX
            postInvalidateOnAnimation()
        } else {
            flung = -1
        }
    }

    // The wide piece at the view's height [y] that has more than its column to show, or -1.
    private fun wideAt(row: Built, y: Float): Int {
        val local = y - top()
        for (index in row.pieces.indices) {
            val piece = row.pieces[index]
            if (piece.wide && local >= piece.top - piece.pad && local < piece.next && farthest(piece) > 0) return index
        }
        return -1
    }

    // A tap: a code block's Copy, else the press nearest the finger. Whether it did anything.
    private fun tap(row: Built, x: Float, y: Float): Boolean {
        val left = left(row)
        val top = top()
        val right = left + column()
        for (index in row.pieces.indices) {
            val piece = row.pieces[index]
            val pieceTop = top + piece.top - piece.pad
            if (piece.code && x >= right - target && x <= right && y >= pieceTop - reach && y <= pieceTop + target) {
                copy(row, piece)
                return true
            }
        }
        val press = pressAt(row, x - left, y - top)
        if (press < 0) return false
        playSoundEffect(android.view.SoundEffectConstants.CLICK)
        act(row.presses[3 * press + 2])
        return true
    }

    private fun act(arg: Int) {
        onPress?.invoke(arg ushr 16, arg and 0xFFFF)
    }

    /**
     * The press under text position ([x], [y]), else the nearest a little above or below it, so a one-line press takes
     * a finger's height of taps; the shortest where presses nest (a file's path inside its tool line). -1 for none.
     */
    private fun pressAt(row: Built, x: Float, y: Float): Int {
        if (row.presses.isEmpty()) return -1
        for (step in 0 until 5) {
            // 0, then half the reach above and below, then all of it.
            val shift = ((step + 1) / 2) * (reach / 2) * (if (step % 2 == 1) -1 else 1)
            val found = pressAtPoint(row, x, y + shift)
            if (found >= 0) return found
        }
        return -1
    }

    private fun pressAtPoint(row: Built, x: Float, y: Float): Int {
        for (index in row.pieces.indices) {
            val piece = row.pieces[index]
            if (y < piece.top || y >= piece.bottom) continue
            val layout = piece.layout
            val line = layout.getLineForVertical((y - piece.top).toInt())
            val along = x + if (piece.wide) scrolls[index] - piece.inset else 0
            if (along < 0 || along > layout.width) return -1
            val offset = layout.getOffsetForHorizontal(line, along)
            val lineStart = layout.getLineStart(line)
            var best = -1
            var shortest = Int.MAX_VALUE
            for (press in 0 until row.presses.size / 3) {
                val start = row.presses[3 * press]
                val end = row.presses[3 * press + 1]
                // The character the finger is on, or the one before it: a tap past a line's end belongs to its last.
                val on = offset in start until end || (offset - 1 >= lineStart && offset - 1 in start until end)
                if (on && end - start < shortest) {
                    best = press
                    shortest = end - start
                }
            }
            return best
        }
        return -1
    }

    private fun copy(row: Built, piece: Piece) {
        val code = row.text.subSequence(piece.start, piece.end).toString().trimEnd('\n')
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
        clipboard.setPrimaryClip(ClipData.newPlainText(context.getString(R.string.ui_code_copy_code), code))
        // From Android 13 the system says what was copied itself.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) Toast.makeText(context, R.string.ui_action_copied, Toast.LENGTH_SHORT).show()
    }

    // Asked only when an accessibility service reads the row, so a row redrawn every frame of a stream costs nothing.
    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        val row = row ?: return
        if (row.kind == Spans.VIEW_HIDDEN) return
        info.contentDescription = spoken(row.text, 0, row.text.length)
        for (press in 0 until row.presses.size / 3) {
            val label = spoken(row.text, row.presses[3 * press], row.presses[3 * press + 1])
            if (label.isNotEmpty()) info.addAction(AccessibilityAction(R.id.row_action + press, label))
        }
        val copyLabel = context.getString(R.string.ui_code_copy_code)
        for (index in row.pieces.indices) {
            if (row.pieces[index].code) info.addAction(AccessibilityAction(R.id.row_action + COPIES + index, copyLabel))
        }
    }

    override fun performAccessibilityAction(action: Int, arguments: Bundle?): Boolean {
        val row = row ?: return super.performAccessibilityAction(action, arguments)
        val n = action - R.id.row_action
        return when {
            n in 0 until row.presses.size / 3 -> {
                act(row.presses[3 * n + 2])
                true
            }
            n - COPIES in row.pieces.indices && row.pieces[n - COPIES].code -> {
                copy(row, row.pieces[n - COPIES])
                true
            }
            else -> super.performAccessibilityAction(action, arguments)
        }
    }

    companion object {
        const val GAP = 6f
        const val BOX_RADIUS = 10f
        private const val COPY_SIZE = 16f
        private const val COPY_INSET = 4f
        /** The smallest a tap target may be (Material's 48dp): a code block's Copy reaches this far from its corner. */
        private const val TARGET = 48f
        /** How far above or below a press a tap still reaches it. */
        private const val REACH = 14f
        /** Where a row's Copy actions start among its accessibility actions, after its presses. */
        private const val COPIES = 512

        /** What TalkBack says for `[start, end)` of a row: its words, without the characters glyphs stand on. */
        fun spoken(text: CharSequence, start: Int, end: Int): String {
            val said = StringBuilder(end - start)
            for (at in start until end) {
                val char = text[at]
                if (char == '\uFFFC') continue
                said.append(if (char == '\t') ' ' else char)
            }
            return said.toString().trim()
        }
    }
}
