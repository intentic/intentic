package dev.intentic.app.conversation

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Spannable
import android.text.SpannableString
import android.text.Spanned
import android.text.TextPaint
import android.text.style.BackgroundColorSpan
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineBackgroundSpan
import android.text.style.MetricAffectingSpan
import android.text.style.QuoteSpan
import android.text.style.RelativeSizeSpan
import android.text.style.ReplacementSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.UnderlineSpan

private const val FLAGS = Spanned.SPAN_EXCLUSIVE_EXCLUSIVE

/**
 * The bundled code face. TypefaceSpan takes a Typeface only from API 28, so this sets it on the paint itself, with
 * the ligatures off as the web has them (tokens.css): `=>` reads as two characters in code, not an arrow.
 */
private class MonoSpan(private val face: Typeface) : MetricAffectingSpan() {
    override fun updateMeasureState(paint: TextPaint) = mono(paint)

    override fun updateDrawState(paint: TextPaint) = mono(paint)

    private fun mono(paint: TextPaint) {
        paint.typeface = face
        paint.fontFeatureSettings = NO_LIGATURES
    }

    private companion object {
        const val NO_LIGATURES = "'liga' 0, 'calt' 0"
    }
}

/**
 * A fenced block's background, drawn across every line the block covers rather than only behind its glyphs; [inset]
 * pixels in from the left, where an output hung under its tool line starts.
 */
private class BlockBackground(private val color: Int, private val inset: Int = 0) : LineBackgroundSpan {
    override fun drawBackground(
        canvas: Canvas, paint: Paint, left: Int, right: Int, top: Int, baseline: Int, bottom: Int,
        text: CharSequence, start: Int, end: Int, lineNumber: Int,
    ) {
        val previous = paint.color
        paint.color = color
        canvas.drawRect((left + inset).toFloat(), top.toFloat(), right.toFloat(), bottom.toFloat(), paint)
        paint.color = previous
    }
}

/**
 * One of the web's glyphs (Glyphs.kt) drawn over the placeholder character the core put for it, about the size of the
 * text around it and centred on its middle, in the colour the core named. Measured anywhere; drawn on the main thread
 * only, which is where the shared drawables live ([RowLook.glyph]).
 */
class GlyphSpan(val glyph: Int, private val ink: Int, private val look: RowLook) : ReplacementSpan() {
    override fun getSize(paint: Paint, text: CharSequence?, start: Int, end: Int, fm: Paint.FontMetricsInt?): Int =
        (paint.textSize * GLYPH_EM).toInt()

    override fun draw(canvas: Canvas, text: CharSequence?, start: Int, end: Int, x: Float, top: Int, y: Int, bottom: Int, paint: Paint) {
        val drawable = look.glyph(glyph) ?: return
        val size = (paint.textSize * GLYPH_EM).toInt()
        // The middle of a lowercase letter: about a third of the text's size over its baseline.
        val middle = y - paint.textSize * 0.34f
        val left = x.toInt()
        val above = (middle - size / 2f).toInt()
        drawable.setBounds(left, above, left + size, above + size)
        drawable.setTint(ink)
        drawable.draw(canvas)
    }

    private companion object {
        const val GLYPH_EM = 0.92f
    }
}

/** A row's text with its marks as Android spans: what both the drawn row and its selectable stand-in show. */
fun styled(text: String, marks: List<Mark>, look: RowLook): Spannable {
    val styled = SpannableString(text)
    // How far in a block or a diff line starts: the indents over its first character, in pixels. A row has few indents
    // and may have hundreds of diff lines, so they are gathered once, and only for a row with a block or a diff.
    var indents: List<Mark>? = null
    fun inset(at: Int): Int {
        val over = indents ?: marks.filter { it.style == Style.INDENT }.also { indents = it }
        var inset = 0
        for (mark in over) if (at >= mark.start && at < mark.end) inset += look.dp(mark.value.toFloat())
        return inset
    }
    // A block's inset first, so a diff line's wash drawn after it shows over it.
    for (mark in marks) {
        if (mark.style == Style.BLOCK) styled.setSpan(BlockBackground(mark.value, inset(mark.start)), mark.start, mark.end, FLAGS)
    }
    for (mark in marks) {
        val span: Any = when (mark.style) {
            Style.BOLD -> StyleSpan(Typeface.BOLD)
            Style.ITALIC -> StyleSpan(Typeface.ITALIC)
            Style.MONO -> MonoSpan(look.mono)
            Style.BACKGROUND -> BackgroundColorSpan(mark.value)
            Style.BLOCK, Style.END -> continue
            Style.INK -> ForegroundColorSpan(mark.value)
            Style.UNDERLINE -> UnderlineSpan()
            Style.SCALE -> RelativeSizeSpan(mark.scale)
            Style.STRIKE -> StrikethroughSpan()
            Style.QUOTE -> QuoteSpan(mark.value)
            Style.ICON -> GlyphSpan(mark.value, mark.ink, look)
            Style.INDENT -> LeadingMarginSpan.Standard(look.dp(mark.value.toFloat()))
            Style.LINE -> BlockBackground(mark.value, inset(mark.start))
        }
        styled.setSpan(span, mark.start, mark.end, FLAGS)
    }
    return styled
}
