package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.drawable.Drawable
import android.view.View
import dev.intentic.app.ui.Ui
import kotlin.math.ceil

/**
 * A pill drawn straight onto its canvas: an optional glyph, then runs of words each in its own ink, on [face], which
 * is [plate] dp tall in the middle of a 48dp target. The header's `+64 −12` and the list's "↓ 3 new". Its digits are
 * tabular, so new words of the same width only repaint it; it is laid out again only when its width changes.
 */
@SuppressLint("ViewConstructor")
class Pill(
    private val ui: Ui,
    face: Drawable,
    radius: Float,
    private val plate: Int,
    private val side: Int,
    private val glyph: Drawable? = null,
    private val glyphSize: Int = 0,
    /** Between the glyph and the words, and between two runs. */
    private val gap: Int = 6,
) : View(ui.context) {
    private val paint = ui.paint(Ui.Type.META.weighted(500), 0).apply { fontFeatureSettings = "'tnum' 1" }
    private var runs: List<Pair<String, Int>> = emptyList()
    private var widths = FloatArray(0)
    private var wide = 0

    init {
        background = ui.press(face, radius, insetY = (TARGET - plate) / 2)
        isClickable = true
        isFocusable = true
        glyph?.setBounds(0, 0, ui.dp(glyphSize), ui.dp(glyphSize))
    }

    /** The words, as runs of text and their ink (an ARGB colour). */
    fun say(runs: List<Pair<String, Int>>) {
        if (runs == this.runs) return
        this.runs = runs
        widths = FloatArray(runs.size) { paint.measureText(runs[it].first) }
        val width = measure()
        if (width != wide) {
            wide = width
            requestLayout()
        }
        invalidate()
    }

    private fun measure(): Int {
        var width = 2 * ui.dp(side) + ceil(widths.sum()).toInt() + ui.dp(gap) * (runs.size - 1).coerceAtLeast(0)
        if (glyph != null) width += ui.dp(glyphSize) + if (runs.isEmpty()) 0 else ui.dp(gap)
        return width
    }

    override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
        wide = measure()
        setMeasuredDimension(wide, ui.dp(TARGET))
    }

    override fun onDraw(canvas: Canvas) {
        var x = ui.dp(side).toFloat()
        glyph?.let {
            val size = ui.dp(glyphSize)
            canvas.save()
            canvas.translate(x, (height - size) / 2f)
            it.draw(canvas)
            canvas.restore()
            x += size + ui.dp(gap)
        }
        val baseline = height / 2f - (paint.descent() + paint.ascent()) / 2f
        runs.forEachIndexed { index, (text, ink) ->
            paint.color = ink
            canvas.drawText(text, x, baseline, paint)
            x += widths[index] + ui.dp(gap)
        }
    }

    private companion object {
        const val TARGET = 48
    }
}
