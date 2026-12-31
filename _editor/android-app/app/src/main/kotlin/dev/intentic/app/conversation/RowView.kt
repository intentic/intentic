package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Canvas
import android.graphics.CornerPathEffect
import android.graphics.Paint
import android.graphics.Path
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
import kotlin.math.min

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
    private val box = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = look.box }
    private val frame = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.cardLine
        style = Paint.Style.STROKE
        strokeWidth = look.dp(1f).toFloat()
    }
    private val wash = Paint(Paint.ANTI_ALIAS_FLAG)
    // A code block's hairline (the mock's `.code` border), drawn over its lines and its Copy.
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.wellEdge
        style = Paint.Style.STROKE
        strokeWidth = look.dp(1f).toFloat()
    }
    // The fade a code block's text goes out in before its Copy.
    private val fade = Paint(Paint.ANTI_ALIAS_FLAG)
    // The wash under a pressed line, and its outline.
    private val touch = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = look.inks.code
        pathEffect = CornerPathEffect(look.dp(4f).toFloat())
    }
    private val touched = Path()
    private val block = RectF()
    private val bounds = RectF()
    private val padding = look.dp(RowCache.BUBBLE_PADDING)
    private val paddingY = look.dp(RowCache.BUBBLE_PADDING_Y)
    private val boxPadding = look.dp(RowCache.BOX_PADDING)
    private val gap = look.dp(GAP)
    private val radius = look.dp(BUBBLE_RADIUS).toFloat()
    private val tight = look.dp(BUBBLE_TIGHT).toFloat()
    private val boxRadius = look.dp(BOX_RADIUS).toFloat()
    private val copySize = look.dp(COPY_SIZE)
    private val copyInset = look.dp(COPY_INSET)
    private val copyChip = look.dp(COPY_CHIP)
    private val fadeWidth = look.dp(FADE)
    /** How far in from a code block's right edge its text gives way to the Copy: the fade, then the chip and its inset. */
    private val copyRoom = fadeWidth + copyChip + copyInset
    private val wellRadius = look.dp(WELL_RADIUS).toFloat()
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
    private var touchRawY = 0f

    /** How far up the row has gone since the finger went down on it: an answer going on moves it under a finger that is still. */
    val gone: Int get() = (touchRawY - touchY).toInt() - IntArray(2).also(::getLocationOnScreen)[1]

    /** What a tap on one of the row's presses does: its `Spans.ACT_*` and the value it acts on. */
    var onPress: ((action: Int, value: Int) -> Unit)? = null

    // Which row this view shows (its adapter position), and how far each of its [Wide]s is scrolled.
    private var at = RecyclerView.NO_POSITION
    private var scrolls = IntArray(0)
    // The one under the finger, and the one being dragged or flung, by index; -1 for none.
    private var grabbed = -1
    private var dragging = -1
    private var flung = -1
    private var grabbedAt = 0
    private var longPressed = false
    // The press under the finger, by its place in the row's presses; -1 for none.
    private var pressed = -1
        set(value) {
            if (field != value) invalidate()
            field = value
        }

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
            val resized = field?.height != value?.height || field?.bubbleWidth != value?.bubbleWidth || field?.kind != value?.kind || field?.let(look::over) != value?.let(look::over)
            field = value
            pressed = -1
            val wides = value?.wides?.size ?: 0
            if (scrolls.size != wides) scrolls = scrolls.copyOf(wides)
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
            inBubble -> above() + text + 2 * paddingY + 2 * gap
            boxed -> over() + text + 2 * boxPadding + 2 * gap
            else -> over() + text + 2 * gap
        }
        setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), height)
    }

    // Where the text starts, and how wide its column is: what a [Wide] is clipped to and scrolls under.
    private fun left(row: Built): Int = when {
        inBubble -> width - paddingRight - row.bubbleWidth - padding
        boxed -> paddingLeft + boxPadding
        else -> paddingLeft
    }

    // The room its topic's line and its date take above the row.
    private fun over(): Int = row?.let(look::over) ?: 0

    // And what a prompt has over it.
    private fun above(): Int = over() + if (inBubble) look.dp(PROMPT_ROOM) else 0

    /** Where the row's text starts under its top. */
    fun top(): Int = above() + gap + if (inBubble) paddingY else if (boxed) boxPadding else 0

    private fun column(): Int = width - paddingLeft - paddingRight - if (boxed) 2 * boxPadding else 0

    // How far a [Wide] scrolls: until its widest line's end shows, clear of a code block's Copy.
    private fun farthest(wide: Wide): Int = (wide.inset + wide.width + (if (wide.code) copyRoom else 0) - column()).coerceAtLeast(0)

    override fun onDraw(canvas: Canvas) {
        val row = row ?: return
        if (row.kind == Spans.VIEW_HIDDEN) return
        look.drawOver(canvas, row, width, paddingLeft)
        val above = above() + gap
        if (inBubble) {
            val right = width - paddingRight
            bounds.set((right - row.bubbleWidth - 2 * padding).toFloat(), above.toFloat(), right.toFloat(), (height - gap).toFloat())
            canvas.drawRoundRect(bounds, radius, radius, bubble)
            // Tight at the corner toward the speaker's edge, as the web's bubble is: that corner drawn again over a
            // square of the round one, rather than a path made per draw. It reaches a tight radius past the round corner,
            // so its own lower corner falls on the straight edge and leaves no notch.
            bounds.set(bounds.right - radius, bounds.top, bounds.right, min(bounds.bottom, bounds.top + radius + tight))
            canvas.drawRoundRect(bounds, tight, tight, bubble)
        } else if (boxed) {
            val half = frame.strokeWidth / 2
            bounds.set(paddingLeft + half, above + half, width - paddingRight - half, height - gap - half)
            canvas.drawRoundRect(bounds, boxRadius, boxRadius, box)
            canvas.drawRoundRect(bounds, boxRadius, boxRadius, frame)
        }
        val left = left(row).toFloat()
        val top = top().toFloat()
        val column = column().toFloat()
        var index = 0
        while (index < row.pieces.size) {
            val piece = row.pieces[index]
            val wide = row.wides.getOrNull(piece.run)
            canvas.save()
            if (wide == null) {
                canvas.translate(left, top + piece.top)
                if (pressed >= 0) drawPressed(canvas, row, piece)
                piece.draw(canvas)
            } else {
                canvas.translate(left, top + wide.top - wide.pad)
                if (wide.settled && pressed < 0 && scrolls[piece.run] == 0) {
                    wide.drawing.draw(canvas, column.toInt(), blockHeight(wide)) { drawWide(it, row, wide, 0, column) }
                } else {
                    drawWide(canvas, row, wide, scrolls[piece.run], column)
                }
                index = wide.last
            }
            canvas.restore()
            index++
        }
    }

    private fun blockHeight(wide: Wide): Int = wide.bottom - wide.top + 2 * wide.pad

    // A code block, an output or a table, from its own top left corner, scrolled by [scroll] under its column.
    private fun drawWide(canvas: Canvas, row: Built, wide: Wide, scroll: Int, column: Float) {
        val height = blockHeight(wide).toFloat()
        canvas.save()
        // Scrolled under a clip from its indent, so a hung output's indent stays clear as it moves.
        canvas.clipRect(wide.indent.toFloat(), 0f, column, height)
        if (wide.code) {
            wash.color = wide.wash
            canvas.drawRoundRect(wide.indent.toFloat(), 0f, column, height, wellRadius, wellRadius, wash)
        }
        for (index in wide.first..wide.last) {
            val piece = row.pieces[index]
            canvas.save()
            canvas.translate((wide.inset - scroll).toFloat(), (wide.pad + piece.top - wide.top).toFloat())
            if (pressed >= 0) drawPressed(canvas, row, piece)
            piece.draw(canvas)
            canvas.restore()
        }
        canvas.restore()
        if (wide.code) {
            drawCopy(canvas, wide, column, height)
            val half = edge.strokeWidth / 2
            block.set(wide.indent + half, half, column - half, height - half)
            canvas.drawRoundRect(block, wellRadius - half, wellRadius - half, edge)
        }
    }

    // The wash under the press a finger is on, so a line of text answers the finger as a button does.
    private fun drawPressed(canvas: Canvas, row: Built, piece: Piece) {
        val start = maxOf(row.presses[3 * pressed], piece.start)
        val end = minOf(row.presses[3 * pressed + 1], piece.end)
        if (end <= start) return
        touched.rewind()
        piece.layout.getSelectionPath(start, end, touched)
        canvas.drawPath(touched, touch)
    }

    // A code block's Copy, as the approved mock's `.code`: the web's copy glyph in the block's top right corner, on the
    // block's own ground, its lines going out in a fade before it (the mock's mask) rather than running under it. The
    // fade runs the block's height, so no line is cut part way down a letter; a line longer than that scrolls clear. It
    // is rounded as the block is, so its solid end keeps the block's corners.
    private fun drawCopy(canvas: Canvas, wide: Wide, right: Float, height: Float) {
        val glyph = look.glyph(Glyphs.COPY) ?: return
        fade.shader = look.copyFade(wide.wash, fadeWidth)
        val from = right - copyRoom
        canvas.save()
        canvas.translate(from, 0f)
        canvas.drawRoundRect(0f, 0f, copyRoom.toFloat(), height, wellRadius, wellRadius, fade)
        canvas.restore()
        val x = (right - copyInset - (copyChip + copySize) / 2f).toInt()
        val y = (copyInset + (copyChip - copySize) / 2f).toInt()
        glyph.setBounds(x, y, x + copySize, y + copySize)
        glyph.setTint(look.inks.muted)
        glyph.draw(canvas)
    }

    override fun performLongClick(): Boolean {
        longPressed = true
        pressed = -1
        return super.performLongClick()
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent): Boolean {
        val row = row
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                touchX = event.x
                touchY = event.y
                touchRawY = event.rawY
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
                pressed = if (row == null) -1 else pressAt(row, event.x - left(row), event.y - top())
                return taken || grabbed >= 0 || (row?.presses?.isNotEmpty() == true)
            }
            MotionEvent.ACTION_MOVE -> {
                if (grabbed >= 0) velocity?.addMovement(event)
                val dx = event.x - touchX
                if (abs(dx) > slop || abs(event.y - touchY) > slop) pressed = -1
                if (dragging < 0 && grabbed >= 0 && abs(dx) > slop && abs(dx) > abs(event.y - touchY)) {
                    // Sideways over one: this row scrolls it, and the list and the long press stand aside.
                    dragging = grabbed
                    parent?.requestDisallowInterceptTouchEvent(true)
                    cancelLongPress()
                    val cancel = MotionEvent.obtain(event).apply { action = MotionEvent.ACTION_CANCEL }
                    super.onTouchEvent(cancel)
                    cancel.recycle()
                }
                if (dragging >= 0 && row != null) {
                    scrolls[dragging] = (grabbedAt - dx.toInt()).coerceIn(0, farthest(row.wides[dragging]))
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
        pressed = -1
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
        scroller.fling(scrolls[index], 0, -speed, 0, 0, farthest(row.wides[index]), 0, 0)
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

    // The [Wide] at the view's height [y] that has more than its column to show, or -1.
    private fun wideAt(row: Built, y: Float): Int {
        val local = y - top()
        return row.wides.indexOfFirst { local >= it.top - it.pad && local < it.bottom + it.pad && farthest(it) > 0 }
    }

    // A tap: a code block's Copy, else the press nearest the finger. Whether it did anything.
    private fun tap(row: Built, x: Float, y: Float): Boolean {
        val left = left(row)
        val top = top()
        val right = left + column()
        for (wide in row.wides) {
            val above = top + wide.top - wide.pad
            if (wide.code && x >= right - target && x <= right && y >= above - reach && y <= above + target) {
                copy(row, wide)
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
        for (piece in row.pieces) {
            if (y < piece.top || y >= piece.bottom) continue
            val layout = piece.layout
            val line = layout.getLineForVertical((y - piece.top).toInt())
            val along = x + if (piece.wide) scrolls[piece.run] - row.wides[piece.run].inset else 0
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

    private fun copy(row: Built, wide: Wide) {
        val code = row.words.substring(wide.start, wide.end).trimEnd('\n')
        val clipboard = context.getSystemService(ClipboardManager::class.java) ?: return
        clipboard.setPrimaryClip(ClipData.newPlainText(context.getString(R.string.ui_code_copy_code), code))
        // From Android 13 the system says what was copied itself.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) Toast.makeText(context, R.string.ui_action_copied, Toast.LENGTH_SHORT).show()
    }

    // Asked only when an accessibility service reads the row, so a row redrawn every frame of a stream costs nothing.
    override fun getContentDescription(): CharSequence? {
        val row = row?.takeIf { it.kind != Spans.VIEW_HIDDEN } ?: return null
        val words = spoken(row.words, 0, row.words.length)
        val over = listOfNotNull(look.topicOf(row), row.day)
        return if (over.isEmpty()) words else (over + words).joinToString(". ")
    }

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        val row = row ?: return
        if (row.kind == Spans.VIEW_HIDDEN) return
        // "Double-tap and hold to …" what the long press opens.
        info.addAction(AccessibilityAction(AccessibilityNodeInfo.ACTION_LONG_CLICK, context.getString(R.string.ui_action_more_actions)))
        for (press in 0 until row.presses.size / 3) {
            val label = spoken(row.words, row.presses[3 * press], row.presses[3 * press + 1])
            if (label.isNotEmpty()) info.addAction(AccessibilityAction(R.id.row_action + press, label))
        }
        val copyLabel = context.getString(R.string.ui_code_copy_code)
        for (index in row.wides.indices) {
            if (row.wides[index].code) info.addAction(AccessibilityAction(R.id.row_action + COPIES + index, copyLabel))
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
            n - COPIES in row.wides.indices && row.wides[n - COPIES].code -> {
                copy(row, row.wides[n - COPIES])
                true
            }
            else -> super.performAccessibilityAction(action, arguments)
        }
    }

    companion object {
        const val GAP = 6f
        /** What is over a prompt beside that: a turn starts there, and reads apart from the one above it. */
        const val PROMPT_ROOM = 12f
        const val BOX_RADIUS = 10f
        /** The reader's bubble: round on three corners, tight on the one toward their edge (the web's 1.125 and 0.375rem). */
        const val BUBBLE_RADIUS = 19.8f
        const val BUBBLE_TIGHT = 6.6f
        /** A code block's corners (the mock's `.code`, 12). */
        private const val WELL_RADIUS = 12f
        /** The mock's `.code .copy`: a 14dp glyph centred in a 28dp chip, 6 in from the block's corner. */
        private const val COPY_SIZE = 14f
        private const val COPY_CHIP = 28f
        private const val COPY_INSET = 6f
        /** How wide the fade before the chip is. */
        private const val FADE = 18f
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
