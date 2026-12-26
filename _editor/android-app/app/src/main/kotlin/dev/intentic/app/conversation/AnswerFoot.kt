package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.view.View
import android.view.ViewGroup
import dev.intentic.app.ui.Ui
import kotlin.math.max

/**
 * A card's answers along its foot: against the far edge, the bright one last, with [near] (a way to the chat) at the near
 * edge of the same line. Where they do not fit one line, as with large type or a longer language, [near] takes a line of
 * its own over them, and answers still too wide for one break into more, so none is ever cut. A holder that leaves it the
 * width gets it as wide as its answers.
 */
@SuppressLint("ViewConstructor")
class AnswerFoot(ui: Ui, private val near: View?, private val answers: List<View>) : ViewGroup(ui.context) {
    private val gap = ui.dp(8)

    /** The answers with no [near] before them. */
    var bare: Boolean = false
        set(value) {
            field = value
            near?.visibility = if (value) GONE else VISIBLE
        }

    private val beside: View? get() = near?.takeIf { !bare }

    init {
        // The answers' plates throw a drop past their own bounds.
        clipChildren = false
        near?.let(::addView)
        answers.forEach(::addView)
    }

    // The answers by line, each line as many as fit [room].
    private fun lines(room: Int): List<List<View>> {
        val lines = ArrayList<ArrayList<View>>()
        var used = 0
        for (view in answers) {
            val wide = view.measuredWidth
            if (lines.isEmpty() || used + gap + wide > room) {
                lines.add(arrayListOf(view))
                used = wide
            } else {
                lines.last().add(view)
                used += gap + wide
            }
        }
        return lines
    }

    private fun wide(line: List<View>) = line.sumOf { it.measuredWidth } + gap * (line.size - 1)

    private fun apart(lines: List<List<View>>, room: Int) = beside?.let { lines.size > 1 || it.measuredWidth + gap + wide(lines.first()) > room } ?: false

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val room = MeasureSpec.getSize(widthMeasureSpec)
        val any = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
        val most = MeasureSpec.makeMeasureSpec(room, MeasureSpec.AT_MOST)
        for (index in 0 until childCount) {
            val child = getChildAt(index)
            child.measure(most, getChildMeasureSpec(any, 0, child.layoutParams.height))
        }
        val lines = lines(room)
        val rows = lines.sumOf { line -> line.maxOf { it.measuredHeight } }
        val near = beside
        val apart = apart(lines, room)
        val height = if (near != null && apart) near.measuredHeight + rows else max(rows, near?.measuredHeight ?: 0)
        val own = lines.maxOf(::wide) + if (near != null && !apart) near.measuredWidth + gap else 0
        setMeasuredDimension(if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.EXACTLY) room else own.coerceAtMost(room), height)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val lines = lines(width)
        val rtl = layoutDirection == View.LAYOUT_DIRECTION_RTL
        fun put(view: View, start: Int, y: Int) {
            val x = if (rtl) width - start - view.measuredWidth else start
            view.layout(x, y, x + view.measuredWidth, y + view.measuredHeight)
        }
        var y = 0
        beside?.let {
            val apart = apart(lines, width)
            put(it, 0, if (apart) 0 else (height - it.measuredHeight) / 2)
            if (apart) y = it.measuredHeight
        }
        for (line in lines) {
            var x = width - wide(line)
            line.forEach { view ->
                put(view, x, y)
                x += view.measuredWidth + gap
            }
            y += line.maxOf { it.measuredHeight }
        }
    }

    override fun generateDefaultLayoutParams(): LayoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT)
}
