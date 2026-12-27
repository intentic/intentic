package dev.intentic.app.conversation

import dev.intentic.app.core.Spans

/** The theme's colours a row's styles are drawn in, as ARGB. */
data class Inks(
    val content: Int,
    val muted: Int,
    val subtle: Int,
    val accent: Int,
    val link: Int,
    val danger: Int,
    val success: Int,
    val warning: Int = success,
    /** What a tool's output stands on. */
    val inset: Int = 0,
    /** What a code block stands on (the mock's `--well`), and inline code's wash (its `code` background). */
    val well: Int = inset,
    val code: Int = inset,
    /** A code token's colour per [Spans.SYNTAX] role, keyword to comment; the text's own ink for none. */
    val keyword: Int = content,
    val string: Int = content,
    val function: Int = content,
    val number: Int = content,
    val comment: Int = muted,
) {
    /** The ink a [Spans.TONE] names. */
    fun tone(tone: Int): Int =
        when (tone) {
            Spans.TONE_MUTED -> muted
            Spans.TONE_SUBTLE -> subtle
            Spans.TONE_ACCENT -> accent
            Spans.TONE_LINK -> link
            Spans.TONE_DANGER -> danger
            Spans.TONE_SUCCESS -> success
            Spans.TONE_WARNING -> warning
            else -> content
        }

    /** The colour a [Spans.SYNTAX] role names. */
    fun syntax(role: Int): Int =
        when (role) {
            Spans.SYNTAX_KEYWORD -> keyword
            Spans.SYNTAX_STRING -> string
            Spans.SYNTAX_FUNCTION -> function
            Spans.SYNTAX_NUMBER -> number
            Spans.SYNTAX_COMMENT -> comment
            else -> content
        }
}

/**
 * One style over `[start, end)` of a row's text: what the core's span kinds become, before any Android span exists. An
 * [Style.ICON]'s value is its glyph and its [ink] the colour it is drawn in; an [Style.INDENT]'s value is in sp, and a
 * [Style.HANG]'s is the span's own argument.
 */
data class Mark(val start: Int, val end: Int, val style: Style, val value: Int = 0, val scale: Float = 1f, val ink: Int = 0)

enum class Style { BOLD, ITALIC, MONO, BACKGROUND, BLOCK, INK, UNDERLINE, SCALE, STRIKE, QUOTE, ICON, INDENT, HANG, LINE, END }

/** How strongly a diff line's colour washes its background, out of 255. */
private const val DIFF_WASH = 0x2E

private val HEADING_SCALES = floatArrayOf(1f, 1.4f, 1.25f, 1.12f, 1.05f, 1f, 1f)
private const val CODE_SCALE = 0.88f
/** Inline code beside the words it stands in: the code face is the wider of the two. */
private const val INLINE_SCALE = 0.92f
private const val TOOL_SCALE = 0.9f

/**
 * The marks for a row's span quads, read from [from] in `spans` (Core.row puts the view kind first). Each quad is
 * `[start, end, kind, arg]` in UTF-16 offsets; one is clipped to [length] and dropped if empty, so a span that reached
 * past a text the core changed in between draws nothing rather than throwing. Kinds this app does not know are skipped, and
 * so is what ends at [over] or before it. Without [ground] a code block's is left out, for a view that lays its own.
 */
fun marksOf(spans: IntArray, from: Int, length: Int, inks: Inks, over: Int = 0, ground: Boolean = true): List<Mark> {
    val marks = ArrayList<Mark>(if (over == 0) (spans.size - from) / 2 else 16)
    var at = from
    while (at + 3 < spans.size) {
        val start = spans[at].coerceIn(0, length)
        val end = spans[at + 1].coerceIn(start, length)
        val arg = spans[at + 3]
        if (end > start && end > over) {
            add(marks, start, end, spans[at + 2], arg, inks, ground)
        }
        at += 4
    }
    return marks
}

private fun add(marks: MutableList<Mark>, start: Int, end: Int, kind: Int, arg: Int, inks: Inks, ground: Boolean) {
    fun mark(style: Style, value: Int = 0, scale: Float = 1f) = marks.add(Mark(start, end, style, value, scale))
    when (kind) {
        Spans.BOLD -> mark(Style.BOLD)
        Spans.ITALIC -> mark(Style.ITALIC)
        Spans.CODE -> {
            mark(Style.MONO)
            mark(Style.SCALE, scale = INLINE_SCALE)
            mark(Style.BACKGROUND, inks.code)
        }
        Spans.BLOCK -> {
            mark(Style.MONO)
            mark(Style.SCALE, scale = CODE_SCALE)
            if (ground) mark(Style.BLOCK, inks.well)
        }
        Spans.SYNTAX -> mark(Style.INK, inks.syntax(arg))
        Spans.LINK -> {
            mark(Style.INK, inks.link)
            mark(Style.UNDERLINE)
        }
        Spans.HEADING -> {
            mark(Style.SCALE, scale = HEADING_SCALES[arg.coerceIn(1, 6)])
            mark(Style.BOLD)
        }
        Spans.TABLE -> {
            mark(Style.MONO)
            mark(Style.SCALE, scale = CODE_SCALE)
        }
        // A running call in the accent, a finished one quiet, a failed one in danger.
        Spans.TOOL -> {
            mark(Style.INK, when (arg) { 0 -> inks.accent; 2 -> inks.danger; else -> inks.muted })
            mark(Style.SCALE, scale = TOOL_SCALE)
        }
        Spans.STRIKE -> mark(Style.STRIKE)
        Spans.QUOTE -> {
            mark(Style.QUOTE, inks.subtle)
            mark(Style.INK, inks.muted)
        }
        Spans.THINKING -> {
            mark(Style.INK, inks.muted)
            mark(Style.ITALIC)
        }
        // A checklist item: pending in the text's own ink, in progress in the accent, done quiet and struck.
        Spans.TODO -> when (arg) {
            1 -> mark(Style.INK, inks.accent)
            2 -> {
                mark(Style.INK, inks.muted)
                mark(Style.STRIKE)
            }
        }
        Spans.MUTED -> mark(Style.INK, inks.muted)
        Spans.TITLE -> mark(Style.BOLD)
        Spans.ICON -> marks.add(Mark(start, end, Style.ICON, arg and 0xFF, ink = inks.tone(arg shr 8)))
        Spans.TONE -> mark(Style.INK, inks.tone(arg))
        Spans.SIZE -> mark(Style.SCALE, scale = arg / 100f)
        Spans.MONO -> mark(Style.MONO)
        Spans.INDENT -> mark(Style.INDENT, arg)
        Spans.HANG -> mark(Style.HANG, arg)
        // An output reads as a code block does, on the inset, and is laid out unwrapped (RowCache).
        Spans.OUTPUT -> {
            mark(Style.MONO)
            mark(Style.SCALE, scale = CODE_SCALE)
            mark(Style.BLOCK, inks.inset)
        }
        Spans.DIFF -> mark(Style.LINE, ((if (arg == 1) inks.success else inks.danger) and 0xFFFFFF) or (DIFF_WASH shl 24))
        Spans.END -> mark(Style.END)
    }
}
