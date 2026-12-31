package dev.intentic.app.conversation

import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.Typeface
import android.graphics.drawable.Drawable
import android.text.TextPaint
import android.text.TextUtils
import android.text.format.DateFormat
import android.util.TypedValue
import androidx.core.content.res.ResourcesCompat
import androidx.core.graphics.TypefaceCompat
import dev.intentic.app.R
import dev.intentic.app.core.Spans
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt

/**
 * What a row is drawn with: the theme's inks, the bundled faces at the web's transcript size (one
 * weight lighter by night, as Ui.Type has it), and one text paint per kind per thread, since a row laid out on a
 * worker must not share a paint with one the main thread is drawing.
 */
class RowLook(private val context: Context) {
    private val metrics = context.resources.displayMetrics
    val inks = Inks(
        content = context.getColor(R.color.content),
        muted = context.getColor(R.color.muted),
        subtle = context.getColor(R.color.subtle),
        accent = context.getColor(R.color.accent),
        link = context.getColor(R.color.link),
        danger = context.getColor(R.color.danger),
        success = context.getColor(R.color.success),
        warning = context.getColor(R.color.warning),
        inset = context.getColor(R.color.overlay),
        // The web's well (the mock's `--well`) under a code block, and the boring tier's wash under inline code (its
        // `code` background), per look.
        well = context.getColor(R.color.terminal),
        code = context.getColor(R.color.button_boring),
        keyword = context.getColor(R.color.syntax_keyword),
        string = context.getColor(R.color.syntax_string),
        function = context.getColor(R.color.syntax_function),
        number = context.getColor(R.color.syntax_number),
        comment = context.getColor(R.color.syntax_comment),
    )
    /** The hairline round a code block (the mock's `.code` border). */
    val wellEdge = context.getColor(R.color.line_subtle)
    /** The reader's own words' fill (the web's `--chat-prompt-fill`). */
    val bubble = context.getColor(R.color.bubble)
    /** A framed row's (a report's) fill and rule. */
    val box = context.getColor(R.color.card)
    val cardLine = context.getColor(R.color.line)
    private val night = context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val sans: Typeface = TypefaceCompat.create(context, ResourcesCompat.getFont(context, R.font.public_sans), if (night) 300 else 400, false)
    val mono: Typeface = requireNotNull(ResourcesCompat.getFont(context, R.font.jetbrains_mono))

    fun dp(value: Float): Int = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, metrics).roundToInt()

    fun sp(value: Float): Float = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, value, metrics)

    private fun paint(size: Float, ink: Int, face: Typeface = sans) = ThreadLocal.withInitial {
        TextPaint(TextPaint.ANTI_ALIAS_FLAG).apply {
            typeface = face
            textSize = sp(size)
            color = ink
        }
    }

    private val body = paint(BODY, inks.content)
    private val notice = paint(BODY, inks.muted)

    fun paintFor(kind: Int): TextPaint = (if (kind == Spans.VIEW_NOTICE) notice else body).get()!!

    /**
     * The line spacing that sets a kind's lines [LINE] of its size apart, given as the
     * multiple of the face's own line height that StaticLayout (and the selectable stand-in) takes. A multiple, so a
     * heading's bigger line keeps the same proportion, as a CSS line-height number does.
     */
    fun lineSpacing(kind: Int): Float {
        val paint = paintFor(kind)
        val metrics = paint.fontMetrics
        return LINE * paint.textSize / (metrics.descent - metrics.ascent)
    }

    /** The date between two days' rows: a step smaller than the words, in the quiet ink, centred over the row it opens. */
    private val dated = paint(DATE, inks.subtle)
    private val locale = context.resources.configuration.locales[0]
    // The weekday tells last week's from today's at a glance; the year only where it is another.
    private val dayPattern = DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "EEEdMMM"), locale)
    private val yearPattern = DateTimeFormatter.ofPattern(DateFormat.getBestDateTimePattern(locale, "EEEdMMMy"), locale)

    /** The height a row's date takes above it. */
    private val dayHeight: Int = heightOf(dated) + dp(DAY_ROOM)

    /** The line over a new topic: the reader's place, in the link's ink; one of a topic since left, as quiet as a date. */
    private val topic = paint(DATE, inks.link, TypefaceCompat.create(context, ResourcesCompat.getFont(context, R.font.public_sans), if (night) 500 else 600, false))
    private val topicHeight: Int = heightOf(topic) + dp(TOPIC_ROOM)
    private val rule = Paint().apply { strokeWidth = dp(1f).toFloat() }

    private fun heightOf(paint: ThreadLocal<TextPaint>): Int = paint.get()!!.fontMetrics.let { (it.descent - it.ascent).roundToInt() }

    fun today(): Int = LocalDate.now().toEpochDay().toInt()

    /** Day [day] from the epoch, as a date: never "Today", which a list left open overnight would go on saying. */
    fun dayName(day: Int): String {
        val date = LocalDate.ofEpochDay(day.toLong())
        return date.format(if (date.year == LocalDate.now().year) dayPattern else yearPattern)
    }

    /** What the line over [row] says, where it opens a topic. */
    fun topicOf(row: Built): String? = if (row.topic) context.getString(if (row.past) R.string.chat_session_memory_new_topic else R.string.chat_chat_topic_line_past_above) else null

    /** The height what stands over [row] takes: the line of the topic it opens, then its date. */
    fun over(row: Built): Int = (if (row.topic) topicHeight else 0) + (if (row.day == null) 0 else dayHeight)

    /** Draws those over [row], [width] wide with [side] free at either end: main thread only. */
    fun drawOver(canvas: Canvas, row: Built, width: Int, side: Int) {
        val said = topicOf(row)
        if (said != null) drawTopic(canvas, said, row.past, width, side)
        val day = row.day ?: return
        val paint = dated.get()!!
        canvas.drawText(day, (width - paint.measureText(day)) / 2, over(row) - dp(DAY_ROOM) / 2f - paint.fontMetrics.descent, paint)
    }

    // The words in the middle of a hairline (the web's `Divider`).
    private fun drawTopic(canvas: Canvas, said: String, past: Boolean, width: Int, side: Int) {
        val paint = (if (past) dated else topic).get()!!
        val words = TextUtils.ellipsize(said, paint, (width - 2 * side).toFloat(), TextUtils.TruncateAt.END).toString()
        val wide = paint.measureText(words)
        val start = (width - wide) / 2
        val foot = topicHeight - dp(DAY_ROOM) / 2f
        canvas.drawText(words, start, foot - paint.fontMetrics.descent, paint)
        rule.color = if (past) cardLine else (inks.accent and 0x00FFFFFF) or RULE
        val gap = dp(RULE_GAP)
        val middle = foot - heightOf(if (past) dated else topic) / 2f
        if (start - gap <= side) return
        canvas.drawLine(side.toFloat(), middle, start - gap, middle, rule)
        canvas.drawLine(start + wide + gap, middle, (width - side).toFloat(), middle, rule)
    }

    // One drawable per glyph, made the first time a row draws it and tinted as each draws it: main thread only.
    private val glyphs = arrayOfNulls<Drawable>(GLYPHS)

    /** The glyph a [Spans.ICON] names (Glyphs.kt), for drawing on the main thread; null for one this app lacks. */
    fun glyph(id: Int): Drawable? {
        if (id !in 1 until GLYPHS) return null
        glyphs[id]?.let { return it }
        val drawable = Glyphs.drawable(id).takeIf { it != 0 } ?: return null
        return context.getDrawable(drawable)?.mutate()?.also { glyphs[id] = it }
    }

    // The fade a code block's lines go out in before its Copy, one per block colour, shared by every row: main thread only.
    private var fadeWash = 0
    private var fade: Shader? = null

    /** A code block's fade, [width] wide from its block's clear [wash] to the wash itself, for drawing on the main thread. */
    fun copyFade(wash: Int, width: Int): Shader {
        fade?.takeIf { fadeWash == wash }?.let { return it }
        fadeWash = wash
        return LinearGradient(0f, 0f, width.toFloat(), 0f, wash and 0x00FFFFFF, wash, Shader.TileMode.CLAMP).also { fade = it }
    }

    private companion object {
        /** An icon span's glyph is its argument's low byte. */
        const val GLYPHS = 256
        /** The transcript's words and its dates, in sp, and its line height: a phone is read at arm's length, so its words are a
         * little bigger than the web's on lines as far apart. */
        const val BODY = 14f
        const val DATE = 12.2f
        const val LINE = 1.54f
        /** Above and below a row's date. */
        const val DAY_ROOM = 16f
        /** The same of a topic's line, with more over it than under: it belongs to what it opens. */
        const val TOPIC_ROOM = 28f
        /** Between a topic's words and the rule either side of them, and that rule's share of its ink. */
        const val RULE_GAP = 12f
        const val RULE = 0x66 shl 24
    }
}
