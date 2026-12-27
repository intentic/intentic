package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.Rect
import android.graphics.drawable.Drawable
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.widget.LinearLayout
import dev.intentic.app.R
import dev.intentic.app.ui.Ui
import kotlin.math.ceil

/**
 * The model the next message goes to: its provider's mark in the link's ink (the web's ProviderLogo), and beside it the
 * model's name as far as the row has room for one ([ToolRow]). The mark never moves, so with no room for the name it is
 * the press it always was.
 */
@SuppressLint("ViewConstructor")
class ModelPress(private val ui: Ui, private val reach: Rect, private val base: Int) : View(ui.context) {
    private val paint = ui.paint(Ui.Type.ITEM, ui.color(R.color.content))
    private var mark: Drawable? = null
    private var shown = 0
    private var name = ""
    private var given = 0
    private var fitted: CharSequence = ""

    init {
        background = ui.press(null, RADIUS, reach)
        isClickable = true
        isFocusable = true
    }

    fun show(mark: Int, name: String) {
        if (mark != shown) {
            shown = mark
            this.mark = ui.icon(mark, R.color.link)
            invalidate()
        }
        if (name != this.name) {
            this.name = name
            requestLayout()
            invalidate()
        }
    }

    /** What the whole name takes past the mark's own press. */
    private val wanted: Int get() = if (name.isEmpty()) 0 else ceil(paint.measureText(name)).toInt() + ui.dp(TAIL)

    /** Takes what it can use of [room] px for its name, told as the row is measured; how much that was. */
    fun give(room: Int): Int {
        val takes = wanted
        val next = if (takes <= room) takes else if (room >= ui.dp(LEAST)) room else 0
        if (next != given) {
            given = next
            forceLayout()
        }
        fitted = if (next == 0) "" else TextUtils.ellipsize(name, paint, (next - ui.dp(TAIL)).toFloat() + 1, TextUtils.TruncateAt.END)
        return next
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) =
        setMeasuredDimension(reach.left + base + given + reach.right, reach.top + ui.dp(HEIGHT) + reach.bottom)

    override fun onDraw(canvas: Canvas) {
        val glyph = ui.dp(GLYPH)
        val left = reach.left + (base - glyph) / 2
        val middle = reach.top + (height - reach.top - reach.bottom) / 2
        mark?.let {
            it.setBounds(left, middle - glyph / 2, left + glyph, middle + glyph / 2)
            it.draw(canvas)
        }
        if (fitted.isNotEmpty()) canvas.drawText(fitted, 0, fitted.length, (left + glyph + ui.dp(GAP)).toFloat(), middle - (paint.ascent() + paint.descent()) / 2, paint)
    }

    private companion object {
        const val RADIUS = 13f
        const val HEIGHT = 42
        const val GLYPH = 20
        const val GAP = 7
        /** Past the name to the press's edge, with the room the mark's own press already has after it taken off. */
        const val TAIL = 4
        /** A name cut shorter than this names nothing. */
        const val LEAST = 56
    }
}

/**
 * The composer's row of presses. All but two keep their width whatever the row holds; [draft], where there is something
 * to keep, comes before the model's name, and the name takes what is left. Neither ever pushes the row's end off it: More
 * holds the draft too, and the mark alone still opens the picker.
 */
@SuppressLint("ViewConstructor")
class ToolRow(ui: Ui, private val model: ModelPress?, private val draft: View, private val choices: View?, presses: List<View>) : LinearLayout(ui.context) {
    /** Whether there is something to keep as a draft. */
    var drafts = false
        set(value) {
            if (field == value) return
            field = value
            requestLayout()
        }

    /** On one line with the words, which want the room more than a name does. */
    var low = false

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        draft.visibility = GONE
        presses.forEach(::addView)
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val any = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        var room = if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.UNSPECIFIED) Int.MAX_VALUE else MeasureSpec.getSize(widthMeasureSpec)
        room -= paddingLeft + paddingRight
        model?.give(0)
        for (at in 0 until childCount) {
            val child = getChildAt(at)
            if (child === draft || child.visibility == GONE) continue
            val lp = child.layoutParams as LayoutParams
            // The choices' own room is what is left over; what stands in it is counted as it is.
            room -= (if (lp.weight > 0) choices?.let { width(it, any) } ?: 0 else width(child, any)) + lp.leftMargin + lp.rightMargin
        }
        draft.measure(any, any)
        val margins = (draft.layoutParams as LayoutParams).let { it.leftMargin + it.rightMargin }
        val keeps = drafts && draft.measuredWidth + margins <= room
        if (keeps) room -= draft.measuredWidth + margins
        val wanted = if (keeps) VISIBLE else GONE
        if (draft.visibility != wanted) draft.visibility = wanted
        if (!low) model?.give(room.coerceAtLeast(0))
        super.onMeasure(widthMeasureSpec, heightMeasureSpec)
    }

    private fun width(child: View, any: Int): Int {
        val fixed = child.layoutParams?.width ?: 0
        if (fixed > 0) return fixed
        child.measure(any, any)
        return child.measuredWidth
    }
}
