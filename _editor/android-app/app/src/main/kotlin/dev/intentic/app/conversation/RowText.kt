package dev.intentic.app.conversation

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Spannable
import android.text.SpannableString
import android.text.Spanned
import android.text.Layout
import android.text.TextPaint
import android.text.style.ForegroundColorSpan
import android.text.style.LeadingMarginSpan
import android.text.style.LineBackgroundSpan
import android.text.style.LineHeightSpan
import android.text.style.MetricAffectingSpan
import android.text.style.RelativeSizeSpan
import android.text.style.ReplacementSpan
import android.text.style.ScaleXSpan
import android.text.style.StrikethroughSpan
import android.text.style.StyleSpan
import android.text.style.TabStopSpan
import android.text.style.UnderlineSpan
import kotlin.math.ceil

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

/** What someone else said: a rule down its side, and room between it and the words. */
private class Quote(private val ink: Int, private val rule: Int, private val room: Int) : LeadingMarginSpan {
    override fun getLeadingMargin(first: Boolean): Int = rule + room

    override fun drawLeadingMargin(
        canvas: Canvas, paint: Paint, x: Int, dir: Int, top: Int, baseline: Int, bottom: Int,
        text: CharSequence, start: Int, end: Int, first: Boolean, layout: Layout?,
    ) {
        val (ink, style) = paint.color to paint.style
        paint.color = this.ink
        paint.style = Paint.Style.FILL
        canvas.drawRect(x.toFloat(), top.toFloat(), (x + dir * rule).toFloat(), bottom.toFloat(), paint)
        paint.color = ink
        paint.style = style
    }
}

/** A line hung under its mark (`Spans.HANG`), in pixels: its first line [first] in, those it wraps to [rest], and [above] over it. */
private class Hang(private val first: Int, private val rest: Int, private val above: Int) : LeadingMarginSpan, LineHeightSpan {
    override fun getLeadingMargin(first: Boolean): Int = if (first) this.first else rest

    override fun drawLeadingMargin(
        canvas: Canvas, paint: Paint, x: Int, dir: Int, top: Int, baseline: Int, bottom: Int,
        text: CharSequence, start: Int, end: Int, first: Boolean, layout: Layout?,
    ) = Unit

    // Its first line's height with [above] on it: a layout goes on from there with the lines under it, which take it off again.
    private var raised = 0

    override fun chooseHeight(text: CharSequence, start: Int, end: Int, spanstartv: Int, lineHeight: Int, fm: Paint.FontMetricsInt) {
        if (above == 0) return
        val by = if (start == (text as Spanned).getSpanStart(this)) -above else if (fm.ascent == raised) above else return
        fm.ascent += by
        fm.top += by
        if (by < 0) raised = fm.ascent
    }
}

/** How wide `[start, end)` of a line is, whatever its paragraph is set in by. */
fun widthOf(text: Spanned, start: Int, end: Int, paint: TextPaint): Int {
    // getDesiredWidth counts the margins of the paragraph it measures in.
    val margins = text.getSpans(start, end, LeadingMarginSpan::class.java).sumOf { it.getLeadingMargin(true) }
    return ceil(Layout.getDesiredWidth(text, start, end, paint)).toInt() - margins
}

// Hangs a line: where its mark's width puts its words, and a tab stop there for a mark in a column.
private fun hang(text: SpannableString, mark: Mark, look: RowLook, paint: TextPaint) {
    fun sp(shift: Int) = look.sp((mark.value ushr shift and 0xFF).toFloat()).toInt()
    val lead = sp(0)
    val column = sp(8)
    val marks = mark.value ushr 24 and 0xFF
    val tab = if (column == 0) -1 else text.indexOf('\t', mark.start).takeIf { it < mark.end } ?: -1
    val span = when {
        tab >= 0 -> {
            // As a list's markers stand on the web: their right ends in line, close to the words.
            val first = maxOf(lead, lead + column - look.sp(MARK_ROOM).toInt() - widthOf(text, mark.start, tab, paint))
            text.setSpan(TabStopSpan.Standard(lead + column - first), mark.start, mark.end, FLAGS)
            Hang(first, lead + column, sp(16))
        }
        marks > 0 -> Hang(lead, lead + widthOf(text, mark.start, minOf(mark.start + marks, mark.end), paint), sp(16))
        else -> Hang(lead + column, lead + column, sp(16))
    }
    text.setSpan(span, mark.start, mark.end, FLAGS)
}

private const val MARK_ROOM = 6f
private const val CODE_SPACE = 1.6f

/** A quote's rule and the room after it, in dp. */
private const val QUOTE_RULE = 2f
private const val QUOTE_ROOM = 12f

/** A row's text with its marks as Android spans, measured with its [paint]: what both the drawn row and its selectable stand-in show. */
fun styled(text: String, marks: List<Mark>, look: RowLook, paint: TextPaint): Spannable {
    val styled = SpannableString(text)
    // How far in a block or a diff line starts: the indents over its first character, in pixels. A row has few indents
    // and may have hundreds of diff lines, so they are gathered once, and only for a row with a block or a diff.
    var indents: List<Mark>? = null
    fun inset(at: Int): Int {
        val over = indents ?: marks.filter { it.style == Style.INDENT }.also { indents = it }
        var inset = 0
        for (mark in over) if (at >= mark.start && at < mark.end) inset += look.sp(mark.value.toFloat()).toInt()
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
            Style.BACKGROUND -> CodeWash(mark.value)
            Style.BLOCK, Style.END, Style.HANG -> continue
            Style.INK -> ForegroundColorSpan(mark.value)
            Style.UNDERLINE -> UnderlineSpan()
            Style.SCALE -> RelativeSizeSpan(mark.scale)
            Style.STRIKE -> StrikethroughSpan()
            Style.QUOTE -> Quote(mark.value, look.dp(QUOTE_RULE), look.dp(QUOTE_ROOM))
            Style.ICON -> GlyphSpan(mark.value, mark.ink, look)
            Style.INDENT -> LeadingMarginSpan.Standard(look.sp(mark.value.toFloat()).toInt())
            Style.LINE -> BlockBackground(mark.value, inset(mark.start))
        }
        styled.setSpan(span, mark.start, mark.end, FLAGS)
        // The spaces beside inline code, which its ground would take up.
        if (mark.style == Style.BACKGROUND) for (at in intArrayOf(mark.start - 1, mark.end)) {
            if (at in text.indices && text[at] == ' ') styled.setSpan(ScaleXSpan(CODE_SPACE), at, at + 1, FLAGS)
        }
    }
    // Last, as a line hangs by how wide its mark is drawn.
    for (mark in marks) if (mark.style == Style.HANG) hang(styled, mark, look, paint)
    return styled
}
