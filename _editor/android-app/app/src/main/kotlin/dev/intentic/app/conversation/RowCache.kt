package dev.intentic.app.conversation

import android.annotation.SuppressLint
import android.graphics.Canvas
import android.graphics.RenderNode
import android.os.Build
import android.os.Process
import android.os.Trace
import android.text.Layout
import android.text.Spannable
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextDirectionHeuristics
import android.text.TextPaint
import android.text.style.LeadingMarginSpan
import android.text.style.TabStopSpan
import dev.intentic.app.core.CardRow
import dev.intentic.app.core.Spans
import dev.intentic.app.core.Wire
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicIntegerArray
import java.util.concurrent.atomic.AtomicReferenceArray
import kotlin.math.ceil

/** Where rows come from: the core's open conversation (Core.row and Core.card), by index. */
interface RowSource {
    fun row(index: Int, out: Array<String?>): IntArray?

    fun card(index: Int): String?

    fun pageId(index: Int): String?
}

/**
 * A run of a row's text laid out as one: most of a row is one piece wrapped at the list's width, but a code block, a
 * tool's output and a table are laid out unwrapped ([wide]). [start] and [end] are offsets into the row's text, which the
 * layout's own offsets are too. A row still being written is cut into more of them (see [Growth]), so that what it already
 * says is laid out and drawn once.
 */
class Piece(
    val layout: StaticLayout,
    val top: Int,
    val start: Int,
    val end: Int,
    /** Which of the row's [Wide]s it is of; -1 for wrapped words. */
    val run: Int = -1,
    /** Cut after a newline: the empty line a layout ends with there is the next piece's first, and is left to it. */
    val cut: Boolean = false,
) {
    private val height: Int = if (cut) layout.getLineTop(layout.lineCount - 1) else layout.height

    val bottom: Int get() = top + height

    val wide: Boolean get() = run >= 0

    /** Kept from the version of the row before this one: it will most likely be drawn again as it is. Main thread only. */
    var settled = false

    private val drawing = Kept(clipped = false)
    private val washes = Washes.of(layout, start, end)

    /** Draws the text where [canvas] stands; a [settled] piece's is recorded once and only placed from then on. */
    fun draw(canvas: Canvas) = if (settled) drawing.draw(canvas, layout.width, height, ::lines) else lines(canvas)

    private fun lines(canvas: Canvas) {
        washes?.draw(canvas)
        if (!cut) return layout.draw(canvas)
        // The empty line left to the next piece would draw a quote's bar a second time.
        canvas.save()
        canvas.clipRect(-layout.width, -height, 2 * layout.width, height)
        layout.draw(canvas)
        canvas.restore()
    }
}

/**
 * Whole lines of a row laid out unwrapped and scrolled sideways as one (RowView): a code block, a tool's output, a table.
 * They are the row's pieces [first] to [last], from [top] to [bottom] within it, the widest of them [width] across.
 */
class Wide(
    val first: Int,
    val last: Int,
    val start: Int,
    val end: Int,
    val top: Int,
    val bottom: Int,
    val width: Int,
    /** Where its lines start (a hung output's indent): it scrolls under a clip from there. */
    val indent: Int,
    /** A fenced code block: it has a Copy, and stands on its [wash] with room around its text, as on the web. */
    val code: Boolean,
    val wash: Int,
    /** Room above and below a code block's text, and before it. */
    val pad: Int,
    val inset: Int,
) {
    /** Kept whole from the version of the row before this one, as a piece is. Main thread only. */
    var settled = false

    /** Its drawing, with all that stands round its text, unscrolled. */
    val drawing = Kept(clipped = true)
}

/** Something drawn once and placed from then on. [clipped] when nothing of it lies outside its size. */
class Kept(private val clipped: Boolean) {
    private var node: RenderNode? = null

    /** Draws it where [canvas] stands, [lines] saying how; again each time where the canvas cannot keep it. */
    fun draw(canvas: Canvas, width: Int, height: Int, lines: (Canvas) -> Unit) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q || !canvas.isHardwareAccelerated) return lines(canvas)
        val kept = node ?: RenderNode("kept").also { node = it }
        if (!kept.hasDisplayList()) {
            // Words are unclipped, as text is without it: an italic's overhang draws past its line.
            kept.setClipToBounds(clipped)
            kept.setPosition(0, 0, width, height)
            try {
                lines(kept.beginRecording())
            } finally {
                kept.endRecording()
            }
        }
        canvas.drawRenderNode(kept)
    }
}

/** One row ready to draw: styled, broken into lines at the list's width, and its card's buttons' needs read. */
class Built(
    val version: Int,
    val kind: Int,
    /** What it says. */
    val words: String,
    styled: () -> Spannable,
    /** Top to bottom; none for a hidden row. */
    val pieces: Array<Piece>,
    val wides: Array<Wide>,
    val height: Int,
    val bubbleWidth: Int,
    val card: CardRow?,
    /** The page a page row or a page's card opens: what `/agents/<agent>/pages/<id>` names. */
    val pageId: String?,
    /** What a tap on the row can do: `[start, end, arg]` per press span, arg as [Spans.PRESS] has it. */
    val presses: IntArray,
    /** The date drawn above the row, where it opens on another day than the row before it. */
    val day: String? = null,
    /** Where a prompt's own words are in [words], without its files, notes and clock; null for any other row. */
    val said: IntRange? = null,
    /** The spans it was styled with, kept while it grows for its next version to compare with. */
    val spans: IntArray? = null,
    /** What stands over a card's or a page's frame: the steps that led to it. */
    val lead: Built? = null,
    /** It opens a new topic: a line stands above it, over its date. */
    val topic: Boolean = false,
    /** It is of a topic the conversation has left, so it is drawn faded. */
    val past: Boolean = false,
) {
    /** [words] with every style on them, for a view that lays them out itself: made when one first asks. */
    val text: Spannable by lazy(styled)

    /** How far down the line [y] into this text stands in [now], the row's next version; 0 where it stayed or is gone. */
    fun moved(y: Int, now: Built): Int {
        val index = pieces.indexOfLast { it.top <= y }
        if (index < 0 || now.pieces.getOrNull(index) === pieces[index]) return 0
        val line = lineAt(y)
        val to = Growth.whereTo(words, line, now.words) ?: return 0
        return (now.topOf(to) ?: return 0) - (topOf(line) ?: return 0)
    }

    /** The character that starts the line [y] into this text; -1 above its first. */
    fun lineAt(y: Int): Int = pieces.lastOrNull { it.top <= y }?.let { it.layout.getLineStart(it.layout.getLineForVertical(y - it.top)) } ?: -1

    /** How far into this text the line holding character [at] is; null where it has none. */
    fun topOf(at: Int): Int? = pieces.lastOrNull { it.start <= at }?.let { it.top + it.layout.getLineTop(it.layout.getLineForOffset(at)) }
}

/**
 * The conversation's laid-out rows, the spike's arm A: building a row (the core
 * renders it, Kotlin styles it, StaticLayout breaks its lines) runs on [WORKERS] background threads ahead of the
 * scroll, so binding is an array read. A row the core changed gets a new version and is rebuilt.
 *
 * The rows move: a page of older ones goes in at 0 and a sent row is replaced. Each such change swaps in a new set of
 * [Slots] (main thread only), and a worker stores what it built into the set it started from, so a layout made before
 * a move can never land at the wrong index: it lands in a set nobody reads any more.
 */
class RowCache(private val source: RowSource, private val look: RowLook, val width: Int) {
    private class Slots(val size: Int) {
        val built = AtomicReferenceArray<Built?>(size)
        val versions = AtomicIntegerArray(size)
        // The version queued for a worker, plus one; zero when none is.
        val queued = AtomicIntegerArray(size)
    }

    @Volatile private var slots = Slots(0)
    // The two kinds' line spacings, read once (RowLook.lineSpacing); a layout tells them apart by its paint.
    private val bodySpacing = look.lineSpacing(Spans.VIEW_ASSISTANT)
    private val noticeSpacing = look.lineSpacing(Spans.VIEW_NOTICE)
    private val workers: ExecutorService = Executors.newFixedThreadPool(WORKERS) { task ->
        Thread({
            Process.setThreadPriority(Process.THREAD_PRIORITY_BACKGROUND)
            task.run()
        }, "row-layout")
    }

    val size: Int get() = slots.size

    /** The newest layout this row has, current or not. */
    fun latest(index: Int): Built? = slots.let { if (index in 0 until it.size) it.built[index] else null }

    fun current(index: Int): Boolean = slots.let { index in 0 until it.size && it.built[index]?.version == it.versions[index] }

    /** The row's current layout, built on the caller's thread when no worker has made it yet. */
    fun get(index: Int): Built = latest(index)?.takeIf { current(index) } ?: build(index)

    /**
     * Builds the row on the caller's thread and keeps it. One that is [growing], as an answer being written does, keeps
     * what it has in common with its version before, so a long answer's next words cost what a short one's do.
     */
    fun build(index: Int, growing: Boolean = false): Built {
        Trace.beginSection("row.build")
        try {
            return make(index, growing)
        } finally {
            Trace.endSection()
        }
    }

    private fun make(index: Int, growing: Boolean): Built {
        val set = slots
        val version = if (index in 0 until set.size) set.versions[index] else -1
        val out = arrayOfNulls<String>(1)
        Trace.beginSection("row.core")
        val answer = try {
            source.row(index, out)
        } finally {
            Trace.endSection()
        }
        val whole = out[0].orEmpty()
        val led = answer?.let { spanOf(it, Spans.LEAD) }?.let { answer[it + 1].coerceIn(0, whole.length) } ?: 0
        val lead = if (led == 0 || answer == null) null else lead(whole.substring(0, led), part(answer, 0, led))
        val text = if (led == 0) whole else whole.substring(minOf(led + 1, whole.length))
        val spans = if (led == 0) answer else answer?.let { part(it, led + 1, whole.length) }
        // A row the core no longer has (a change the list has not been told yet) draws empty, at a version that is
        // never current, so the next bind asks again.
        val kind = spans?.firstOrNull() ?: Spans.VIEW_ASSISTANT
        val user = kind == Spans.VIEW_USER
        val grows = growing && !user && spans != null && index in 0 until set.size
        val available = (if (user) (width * USER_SHARE).toInt() - 2 * look.dp(BUBBLE_PADDING) else width - 2 * inset(kind)).coerceAtLeast(1)
        val paint = look.paintFor(kind)
        val before = if (grows) set.built[index]?.takeIf { it.kind == kind && it.spans != null } else null
        var laid = if (kind == Spans.VIEW_HIDDEN) NOTHING else lay(text, spans, kind, paint, available, grows, before)
        var widest = 0f
        if (user) {
            // Without a line's trailing newline, which getLineWidth counts as wide as a space: the bubble stood wider than
            // its words by it, and the selectable stand-in, given that width, broke its lines elsewhere.
            var fromRight = false
            for (piece in laid.pieces) for (line in 0 until piece.layout.lineCount) {
                widest = maxOf(widest, piece.layout.getLineMax(line))
                fromRight = fromRight || piece.layout.getParagraphDirection(line) == Layout.DIR_RIGHT_TO_LEFT
            }
            // Words read from the right end at their layout's right edge, which is the bubble's only once the two are as
            // wide. (2026-12-25) Laid out for the widest bubble, a short message in Arabic or Hebrew stood outside its
            // own, its first letters off the screen. No line is wider than this, so each breaks where it did.
            val narrow = ceil(widest).toInt().coerceAtLeast(1)
            if (fromRight && narrow < available) laid = lay(text, spans, kind, paint, narrow, grows = false, before = null)
        }
        val card = if (kind == Spans.VIEW_CARD) source.card(index)?.let(Wire::decodeCard) else null
        val page = if (kind == Spans.VIEW_PAGE) source.pageId(index) else card?.pageId
        val presses = if (spans == null) NO_PRESSES else pressesOf(spans, text.length)
        // The first row's date is news only when it is not today's; between two rows it always is.
        val opens = spans?.let { spanOf(it, Spans.DAY) }?.let { spans[it + 3] }?.takeIf { index > 0 || it != look.today() }
        val said = spans?.let { spanOf(it, Spans.SAID) }?.let { spans[it].coerceIn(0, text.length) until spans[it + 1].coerceIn(0, text.length) }
        val row = Built(
            if (spans == null) -1 else version, kind, text, laid.text?.let { { it } } ?: { whole(text, spans, kind, available) }, laid.pieces, laid.wides, laid.height,
            ceil(widest).toInt(), card, page, presses, opens?.let(look::dayName), said, if (grows) spans else null, lead,
            topic = answer != null && spanOf(answer, Spans.TOPIC) != null, past = answer != null && spanOf(answer, Spans.PAST) != null,
        )
        if (spans != null && index in 0 until set.size && (set.built[index]?.version ?: -1) <= version) {
            set.built.set(index, row)
        }
        return row
    }

    // What stands over a card's frame, laid as words of the column.
    private fun lead(text: String, spans: IntArray): Built {
        val kind = Spans.VIEW_ASSISTANT
        val laid = lay(text, spans, kind, look.paintFor(kind), width, grows = false, before = null)
        return Built(0, kind, text, { whole(text, spans, kind, width) }, laid.pieces, laid.wides, laid.height, 0, null, null, pressesOf(spans, text.length))
    }

    // The ints of Core.row's answer for `[from, until)` of its text alone, counted from there.
    private fun part(answer: IntArray, from: Int, until: Int): IntArray {
        val part = IntArray(answer.size)
        part[0] = answer[0]
        var into = 1
        for (at in 1..answer.size - 4 step 4) {
            val start = maxOf(answer[at], from)
            val end = minOf(answer[at + 1], until)
            if (end <= start) continue
            part[into] = start - from
            part[into + 1] = end - from
            part[into + 2] = answer[at + 2]
            part[into + 3] = answer[at + 3]
            into += 4
        }
        return part.copyOf(into)
    }

    /** A row's lines: its pieces, the ones scrolled sideways, how high they stand together, and their [text] where that has every style. */
    private class Laid(val pieces: Array<Piece>, val wides: Array<Wide>, val height: Int, val text: Spannable?)

    /**
     * The row's pieces: the text wrapped at [available], except the lines a code block, an output or a table covers, which
     * are laid out at their widest instead ([Wide]). Without such spans, or for a prompt, the row is one piece. One that
     * [grows] is also cut between its lines (Growth.cuts), and takes from the version [before] it the pieces that read
     * the same in both: only what follows them is styled and laid out.
     */
    private fun lay(text: String, spans: IntArray?, kind: Int, paint: TextPaint, available: Int, grows: Boolean, before: Built?): Laid {
        val runs = if (spans == null || kind == Spans.VIEW_USER) NO_PRESSES else wideRuns(text, spans) ?: NO_PRESSES
        val cuts = Growth.cuts(text, runs, grows)
        val pieces = arrayOfNulls<Piece>(cuts.size / CUT)
        val kept = if (before == null || spans == null) 0 else keep(before, cuts, runs, Growth.sameUntil(before.words, before.spans ?: NO_PRESSES, text, spans), pieces)
        val styled = styledFrom(if (kept < pieces.size) cuts[CUT * kept] else text.length, text, spans, kind, paint, available)
        val spacing = if (kind == Spans.VIEW_NOTICE) noticeSpacing else bodySpacing
        val wides = ArrayList<Wide>(runs.size / RUN)
        var top = 0
        var first = 0
        while (first < pieces.size) {
            val run = cuts[CUT * first + 2]
            var last = first
            while (last + 1 < pieces.size && run >= 0 && cuts[CUT * (last + 1) + 2] == run) last++
            val code = run >= 0 && runs[RUN * run + 2] == 1
            val pad = if (code) look.dp(CODE_PAD) else 0
            val inset = if (code) look.dp(CODE_INSET) else 0
            val start = cuts[CUT * first]
            // The empty line before a run ends the words over it, whose layout would stand it as high as a whole one.
            if (run >= 0 && Growth.apart(text, start)) top += look.dp(RUN_ROOM)
            top += pad
            // Its first line's styles are there only where that line is laid out anew.
            val was = before?.wides?.getOrNull(run)?.takeIf { first < kept }
            val indent = if (run < 0) 0 else was?.indent ?: indentAt(styled, start)
            val from = top
            var widest = 0
            for (at in first..last) {
                val begin = cuts[CUT * at]
                val end = cuts[CUT * at + 1]
                val across = { if (run < 0) available else maxOf(available - inset, ceil(Layout.getDesiredWidth(styled, begin, end, paint)).toInt() + indent + look.dp(WIDE_END)) }
                val piece = pieces[at] ?: Piece(layout(styled, begin, end, paint, across(), spacing, run >= 0), top, begin, end, run, cut = cuts[CUT * at + 3] == 1)
                pieces[at] = piece
                widest = maxOf(widest, piece.layout.width)
                top = piece.bottom
            }
            if (run >= 0) {
                val end = runs[RUN * run + 1]
                val whole = was?.takeIf { last < kept && it.last == last && it.end == end }?.also { it.settled = true }
                wides.add(whole ?: Wide(first, last, start, end, from, top, widest, indent, code, runs[RUN * run + 3], pad, inset))
            }
            top += pad
            first = last + 1
        }
        return Laid(pieces.requireNoNulls(), wides.toTypedArray(), top, styled.takeIf { kept == 0 && wides.none(Wide::code) })
    }

    /**
     * Puts into [pieces] those of the row's version [before] that still stand, over the text that reads the [same] in both,
     * from its first on; how many. A piece's place follows from those above it, so none stands after one that does not.
     */
    private fun keep(before: Built, cuts: IntArray, runs: IntArray, same: Int, pieces: Array<Piece?>): Int {
        for (at in pieces.indices) {
            val piece = before.pieces.getOrNull(at) ?: return at
            val end = cuts[CUT * at + 1]
            val run = cuts[CUT * at + 2]
            val wide = before.wides.getOrNull(run)
            val stands = piece.start == cuts[CUT * at] && piece.end == end && piece.run == run && piece.cut == (cuts[CUT * at + 3] == 1) &&
                (run < 0 || wide != null && wide.code == (runs[RUN * run + 2] == 1) && wide.wash == runs[RUN * run + 3]) &&
                // A piece not cut after its newline ends before one, which has to be there still.
                (if (piece.cut) end <= same else end < same)
            if (!stands) return at
            pieces[at] = piece.also { it.settled = true }
        }
        return pieces.size
    }

    // The row's text with the styles that touch what is from [from] on, as the row draws it: a code block's ground is its own (RowView).
    private fun styledFrom(from: Int, text: String, spans: IntArray?, kind: Int, paint: TextPaint, available: Int): Spannable {
        val marks = if (spans == null) emptyList() else marksOf(spans, 1, text.length, look.inks, over = from, ground = kind == Spans.VIEW_USER)
        return styled(text, marks, look, paint).also { pushEnds(it, marks, paint, available) }
    }

    private fun whole(text: String, spans: IntArray?, kind: Int, available: Int): Spannable {
        val marks = if (spans == null) emptyList() else marksOf(spans, 1, text.length, look.inks)
        val paint = look.paintFor(kind)
        return styled(text, marks, look, paint).also { pushEnds(it, marks, paint, available) }
    }

    /**
     * The whole lines the row's unwrapped spans cover, `[start, end, code, wash]` per run in order: `end` before the
     * newline that ends its last line, `code` 1 for a fenced block, whose background `wash` is. Runs that touch are
     * merged; null when there are none.
     */
    private fun wideRuns(text: CharSequence, spans: IntArray): IntArray? {
        var runs: IntArray? = null
        var count = 0
        var at = 1
        while (at + 3 < spans.size) {
            val kind = spans[at + 2]
            val start = spans[at].coerceIn(0, text.length)
            val end = spans[at + 1].coerceIn(start, text.length)
            if ((kind == Spans.BLOCK || kind == Spans.OUTPUT || kind == Spans.TABLE) && end > start) {
                var held = runs ?: IntArray(RUN * 4)
                if (count + RUN > held.size) held = held.copyOf(held.size * 2)
                runs = held
                // Kept sorted by start as it goes: the core writes them in order, so this rarely moves anything.
                var into = count
                while (into > 0 && held[into - RUN] > start) {
                    held.copyInto(held, into, into - RUN, into)
                    into -= RUN
                }
                held[into] = lineStart(text, start)
                held[into + 1] = lineEnd(text, if (text[end - 1] == '\n') end - 1 else end)
                held[into + 2] = if (kind == Spans.BLOCK) 1 else 0
                held[into + 3] = if (kind == Spans.BLOCK) look.inks.well else 0
                count += RUN
            }
            at += 4
        }
        val held = runs ?: return null
        var merged = 0
        for (run in 0 until count step RUN) {
            if (merged > 0 && held[run] <= held[merged - 3] + 1) {
                held[merged - 3] = maxOf(held[merged - 3], held[run + 1])
                if (held[run + 2] == 1) {
                    held[merged - 2] = 1
                    held[merged - 1] = held[run + 3]
                }
            } else {
                held.copyInto(held, merged, run, run + RUN)
                merged += RUN
            }
        }
        return held.copyOf(merged)
    }

    private fun lineStart(text: CharSequence, at: Int): Int {
        var start = at
        while (start > 0 && text[start - 1] != '\n') start--
        return start
    }

    private fun lineEnd(text: CharSequence, at: Int): Int {
        var end = at
        while (end < text.length && text[end] != '\n') end++
        return end
    }

    // How far in the lines at [at] start: the indent a hung output or diff sits at.
    private fun indentAt(text: Spannable, at: Int, first: Boolean = true): Int =
        if (at >= text.length) 0 else text.getSpans(at, at + 1, LeadingMarginSpan::class.java).sumOf { it.getLeadingMargin(first) }

    /**
     * A tool's "3 matches", a receipt's "3 events": what follows the tab before an end span goes to the line's far edge,
     * by a tab stop set where the rest of that line ends flush right. A line too full for it keeps the tab's own width.
     */
    private fun pushEnds(text: Spannable, marks: List<Mark>, paint: TextPaint, available: Int) {
        for (mark in marks) {
            if (mark.style != Style.END) continue
            val start = lineStart(text, mark.start)
            val end = lineEnd(text, mark.start)
            val tail = widthOf(text, mark.start, end, paint)
            // Words that do not fit beside it wrap, and it stands on the last line of them.
            val wraps = start < mark.start - 1 && indentAt(text, start) + widthOf(text, start, mark.start - 1, paint) + tail + look.dp(END_ROOM) > available
            val stop = available - indentAt(text, start, first = !wraps) - tail - 1
            if (stop > 0) text.setSpan(TabStopSpan.Standard(stop), start, end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }

    // Layout's break strategy constants are LineBreaker's under other names (API 29); lint reads them as wrong. Code, an
    // output and a table ([wide]) read from the left whatever is in them, as on the web: a line of Arabic or Hebrew in one
    // would else stand at the far end of its widest line, off the screen until it is scrolled there.
    @SuppressLint("WrongConstant")
    private fun layout(text: CharSequence, start: Int, end: Int, paint: TextPaint, width: Int, spacing: Float, wide: Boolean = false): StaticLayout =
        StaticLayout.Builder.obtain(text, start, end, paint, width.coerceAtLeast(1))
            .setTextDirection(if (wide) TextDirectionHeuristics.LTR else TextDirectionHeuristics.FIRSTSTRONG_LTR)
            .setLineSpacing(0f, spacing)
            .setIncludePad(false)
            .setBreakStrategy(Layout.BREAK_STRATEGY_SIMPLE)
            .setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE)
            .build()

    // Where the row's one span of [kind] starts among its ints; null when it has none.
    private fun spanOf(spans: IntArray, kind: Int): Int? = (1..spans.size - 4 step 4).firstOrNull { spans[it + 2] == kind }

    private fun pressesOf(spans: IntArray, length: Int): IntArray {
        var count = 0
        var at = 1
        while (at + 3 < spans.size) {
            if (spans[at + 2] == Spans.PRESS) count++
            at += 4
        }
        if (count == 0) return NO_PRESSES
        val presses = IntArray(3 * count)
        var into = 0
        at = 1
        while (at + 3 < spans.size) {
            if (spans[at + 2] == Spans.PRESS) {
                presses[into] = spans[at].coerceIn(0, length)
                presses[into + 1] = spans[at + 1].coerceIn(0, length)
                presses[into + 2] = spans[at + 3]
                into += 3
            }
            at += 4
        }
        return presses
    }

    /** Queues the rows of `[from, until)` that are not current on the workers. */
    fun buildAhead(from: Int, until: Int) {
        val set = slots
        for (index in from.coerceAtLeast(0) until until.coerceAtMost(set.size)) {
            val version = set.versions[index]
            if (set.built[index]?.version == version || set.queued.getAndSet(index, version + 1) == version + 1) {
                continue
            }
            workers.execute {
                try {
                    if (slots === set && set.versions[index] == version) build(index)
                } finally {
                    set.queued.compareAndSet(index, version + 1, 0)
                }
            }
        }
    }

    /**
     * Builds what `[from, until)` lacks on every worker at once and waits: the rows a first frame shows. Rows a worker
     * already made (see [prepare]) are not made twice.
     */
    fun buildNow(from: Int, until: Int) {
        (from.coerceAtLeast(0) until until.coerceAtMost(size)).filterNot(::current).map { index -> workers.submit { build(index) } }.forEach { it.get() }
    }

    /**
     * A fresh cache's first [count] rows, as the core's first Rows event says them, on the core's event thread before
     * the main thread is free: the slots are made and the last screen of rows queued on the workers, so the list finds
     * them laid out when it is told. Only before anything is shown: a cache that holds rows is the main thread's.
     */
    fun prepare(count: Int, screen: Int) {
        if (slots.size != 0) return
        reset(count)
        preparedFor = count
        buildAhead(count - screen, count)
    }

    @Volatile private var preparedFor = -1

    /** Whether [prepare] made this cache's rows for a first [count]: then the list's own reset to it would undo them. */
    fun prepared(count: Int): Boolean = (preparedFor == count && slots.size == count).also { preparedFor = -1 }

    // Structural changes, main thread only, in the terms Event.Rows says them.

    fun reset(count: Int) {
        slots = Slots(count)
    }

    fun inserted(at: Int, count: Int) = move(slots.size + count) { old, index -> if (index < at) index else if (index >= at + count) index - count else -1 }

    fun removed(at: Int, count: Int) = move(slots.size - count) { _, index -> if (index < at) index else index + count }

    fun changed(at: Int, count: Int) {
        val set = slots
        for (index in at until (at + count).coerceAtMost(set.size)) set.versions.incrementAndGet(index)
    }

    // A new set of `size` slots, slot i holding what the old set held at `from(old, i)` (none for -1).
    private inline fun move(size: Int, from: (Slots, Int) -> Int) {
        val old = slots
        val next = Slots(size.coerceAtLeast(0))
        for (index in 0 until next.size) {
            val source = from(old, index)
            if (source in 0 until old.size) {
                next.built.set(index, old.built[source])
                next.versions.set(index, old.versions[source])
            }
        }
        slots = next
    }

    fun close() {
        workers.shutdownNow()
    }

    companion object {
        const val WORKERS = 3
        const val USER_SHARE = 0.82f
        /** Round the reader's words in their bubble: the web's `px-3.5 py-2` at phone width (the mock's 14 by 9). */
        const val BUBBLE_PADDING = 14f
        const val BUBBLE_PADDING_Y = 9f
        const val CARD_PADDING = 14f
        /** Inside a framed row (a report, a subagent's news): the web's `p-3`. */
        const val BOX_PADDING = 12f
        /** Room after a wide piece's longest line, so scrolled to its end the last character is off the edge. */
        private const val WIDE_END = 12f
        /** Around a code block's text: the approved mock's `.code pre` padding, 10 by 12. */
        private const val CODE_PAD = 10f
        /** Between words and a code block, an output or a table an empty line parts from them. */
        private const val RUN_ROOM = 9f
        /** The least there is between a line's words and what stands at its far edge. */
        private const val END_ROOM = 8f
        private const val CODE_INSET = 12f
        /** A wide run's ints: start, end, code, wash. */
        private const val RUN = 4
        /** A cut's ints (Growth.cuts): start, end, run, open. */
        private const val CUT = 4
        private val NOTHING = Laid(emptyArray(), emptyArray(), 0, null)
        private val NO_PRESSES = IntArray(0)
    }

    private fun inset(kind: Int): Int =
        when (kind) {
            Spans.VIEW_CARD, Spans.VIEW_PAGE -> look.dp(CARD_PADDING)
            Spans.VIEW_BOX -> look.dp(BOX_PADDING)
            else -> 0
        }
}
