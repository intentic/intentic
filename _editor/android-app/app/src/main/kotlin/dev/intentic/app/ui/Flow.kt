package dev.intentic.app.ui

import android.annotation.SuppressLint
import android.view.View
import android.view.ViewGroup

/** Its children one after another, on as many lines as their words need; [end]: each line against the end of it. */
@SuppressLint("ViewConstructor")
class Flow(ui: Ui, views: List<View>, private val end: Boolean = false) : ViewGroup(ui.context) {
    private val gap = ui.dp(6)

    init {
        views.forEach(::addView)
    }

    private var wide = 0

    // Where each child stands in [room], in the middle of its line, and how tall they all are ([wide] as the widest line).
    private fun stand(room: Int, put: (View, Int, Int) -> Unit): Int {
        var x = 0
        var y = 0
        var tall = 0
        wide = 0
        val line = ArrayList<Pair<View, Int>>()
        fun fill() {
            wide = maxOf(wide, x - gap)
            val over = if (end) room - (x - gap) else 0
            line.forEach { (child, at) -> put(child, at + over, y + (tall - child.measuredHeight) / 2) }
            line.clear()
        }
        for (index in 0 until childCount) {
            val child = getChildAt(index)
            if (x > 0 && x + child.measuredWidth > room) {
                fill()
                x = 0
                y += tall
                tall = 0
            }
            line.add(child to x)
            x += child.measuredWidth + gap
            tall = maxOf(tall, child.measuredHeight)
        }
        fill()
        return y + tall
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        val room = MeasureSpec.getSize(widthMeasureSpec)
        val most = MeasureSpec.makeMeasureSpec(room, MeasureSpec.AT_MOST)
        for (index in 0 until childCount) getChildAt(index).measure(most, MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
        val tall = stand(room) { _, _, _ -> }
        setMeasuredDimension(if (MeasureSpec.getMode(widthMeasureSpec) == MeasureSpec.EXACTLY) room else wide, tall)
    }

    override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
        val rtl = layoutDirection == View.LAYOUT_DIRECTION_RTL
        stand(width) { child, x, y ->
            val from = if (rtl) width - x - child.measuredWidth else x
            child.layout(from, y, from + child.measuredWidth, y + child.measuredHeight)
        }
    }
}
