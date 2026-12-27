package dev.intentic.app.conversation

import android.graphics.Canvas
import android.graphics.Paint
import android.text.Layout
import android.text.Spanned
import android.text.style.RelativeSizeSpan

/** Marks inline code, whose ground [Washes] draws: rounded and as high as its letters, where Android's own background span is a
 * square as high as the line. */
class CodeWash(val color: Int)

/** The grounds of a layout's inline code, worked out once: a rounded box for each line a piece of code is on. */
class Washes private constructor(private val boxes: FloatArray, private val colors: IntArray, private val radius: Float) {
    /** Draws them where [canvas] stands, before the text over them. */
    fun draw(canvas: Canvas) {
        for (box in colors.indices) {
            PAINT.color = colors[box]
            canvas.drawRoundRect(boxes[4 * box], boxes[4 * box + 1], boxes[4 * box + 2], boxes[4 * box + 3], radius, radius, PAINT)
        }
    }

    companion object {
        // How far a ground reaches past its letters, in parts of their size: over the baseline, under it, and at either end.
        private const val OVER = 0.98f
        private const val UNDER = 0.32f
        private const val ENDS = 0.14f
        private const val RADIUS = 0.3f
        // Main thread only, as drawing is.
        private val PAINT = Paint(Paint.ANTI_ALIAS_FLAG)

        /** Those of `[start, end)` of [layout]'s text; null for none. */
        fun of(layout: Layout, start: Int, end: Int): Washes? {
            val text = layout.text as? Spanned ?: return null
            val codes = text.getSpans(start, end, CodeWash::class.java)
            if (codes.isEmpty()) return null
            val boxes = ArrayList<Float>(4 * codes.size)
            val colors = ArrayList<Int>(codes.size)
            for (code in codes) {
                val from = maxOf(text.getSpanStart(code), start)
                val until = minOf(text.getSpanEnd(code), end)
                val size = text.getSpans(from, from + 1, RelativeSizeSpan::class.java).fold(layout.paint.textSize) { size, span -> size * span.sizeChange }
                for (line in layout.getLineForOffset(from)..layout.getLineForOffset(until - 1)) {
                    val left = maxOf(from, layout.getLineStart(line))
                    val right = minOf(until, layout.getLineVisibleEnd(line))
                    if (right <= left) continue
                    val one = layout.getPrimaryHorizontal(left)
                    // The place after a line's last letter is the next line's first.
                    val other = if (right < layout.getLineEnd(line)) layout.getPrimaryHorizontal(right) else if (layout.getParagraphDirection(line) > 0) layout.getLineRight(line) else layout.getLineLeft(line)
                    val base = layout.getLineBaseline(line)
                    boxes += listOf(minOf(one, other) - ENDS * size, base - OVER * size, maxOf(one, other) + ENDS * size, base + UNDER * size)
                    colors += code.color
                }
            }
            return Washes(boxes.toFloatArray(), colors.toIntArray(), RADIUS * layout.paint.textSize)
        }
    }
}
