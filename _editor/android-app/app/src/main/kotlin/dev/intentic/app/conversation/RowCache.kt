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
 * tool's output and a table are pieces of their own, laid out unwrapped ([wide]) and scrolled sideways (RowView).
 * [start] and [end] are offsets into the row's text, which the layout's own offsets are too. A row still being written is
 * cut into more of them (see [Growth]), so that what it already says is laid out and drawn once.
 */
class Piece(
    val layout: StaticLayout,
    val top: Int,
    val start: Int,
    val end: Int,
    val wide: Boolean,
    /** A fenced code block: it has a Copy, and stands on its [wash] with room around its text, as on the web. */
    val code: Boolean,
    /** Where its lines start (a hung output's indent): a wide piece scrolls under a clip from there. */
    val indent: Int = 0,
    /** Room above and below a code block's text, and before it. */
    val pad: Int = 0,
    val inset: Int = 0,
    val wash: Int = 0,
    /** Cut after a newline: the empty line a layout ends with there is the next piece's first, and is left to it. */
    val cut: Boolean = false,
) {
    private val height: Int = if (cut) layout.getLineTop(layout.lineCount - 1) else layout.height

    val bottom: Int get() = top + height

    /** Where the next piece starts. */
    val next: Int get() = bottom + pad

    /** Kept from the version of the row before this one: it will most likely be drawn again as it is. Main thread only. */
    var settled = false

    private var drawing: RenderNode? = null

    /** Draws the text where [canvas] stands; a [settled] piece's is recorded once and only placed from then on. */
    fun draw(canvas: Canvas) {
        if (settled && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && canvas.isHardwareAccelerated) {
            val kept = drawing ?: RenderNode("piece").also { drawing = it }
            if (!kept.hasDisplayList()) {
                // Unclipped, as the text is without it: an italic's overhang draws past its line.
                kept.setClipToBounds(false)
                kept.setPosition(0, 0, layout.width, height)
                try {
                    lines(kept.beginRecording())
                } finally {
                    kept.endRecording()
                }
            }
            canvas.drawRenderNode(kept)
        } else {
            lines(canvas)
        }
    }

    private fun lines(canvas: Canvas) {
        if (!cut) return layout.draw(canvas)
        // The empty line left to the next piece would draw a quote's bar a second time.
        canvas.save()
        canvas.clipRect(-layout.width, -height, 2 * layout.width, height)
        layout.draw(canvas)
        canvas.restore()
    }
}

/** One row ready to draw: styled, broken into lines at the list's width, and its card's buttons' needs read. */
class Built(
    val version: Int,
    val kind: Int,
    val text: Spannable,
    /** Top to bottom; none for a hidden row. */
    val pieces: Array<Piece>,
    val height: Int,
    val bubbleWidth: Int,
    val card: CardRow?,
    /** The page a page row or a page's card opens: what `/agents/<agent>/pages/<id>` names. */
    val pageId: String?,
    /** What a tap on the row can do: `[start, end, arg]` per press span, arg as [Spans.PRESS] has it. */
    val presses: IntArray,
    /** The date drawn above the row, where it opens on another day than the row before it. */
    val day: String? = null,
    /** Where a prompt's own words are in [text], without its files, notes and clock; null for any other row. */
    val said: IntRange? = null,
    /** What it was styled with, kept while it grows for its next version to compare with. */
    val marks: List<Mark>? = null,
) {
    /** How far down the line [y] into this text stands in [now], the row's next version; 0 where it stayed or is gone. */
    fun moved(y: Int, now: Built): Int {
        val index = pieces.indexOfLast { it.top <= y }
        val piece = pieces.getOrNull(index) ?: return 0
        if (now.pieces.getOrNull(index) === piece) return 0
        val line = piece.layout.getLineForVertical(y - piece.top)
        val to = Growth.whereTo(text.toString(), piece.layout.getLineStart(line), now.text.toString()) ?: return 0
        val into = now.pieces.lastOrNull { it.start <= to } ?: return 0
        return into.top + into.layout.getLineTop(into.layout.getLineForOffset(to)) - (piece.top + piece.layout.getLineTop(line))
    }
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
        val spans = try {
            source.row(index, out)
        } finally {
            Trace.endSection()
        }
        val text = out[0].orEmpty()
        // A row the core no longer has (a change the list has not been told yet) draws empty, at a version that is
        // never current, so the next bind asks again.
        val kind = spans?.firstOrNull() ?: Spans.VIEW_ASSISTANT
        val marks = if (spans == null) emptyList() else marksOf(spans, 1, text.length, look.inks)
        val styled = styled(text, marks, look)
        val user = kind == Spans.VIEW_USER
        val grows = growing && !user && spans != null && index in 0 until set.size
        val available = (if (user) (width * USER_SHARE).toInt() - 2 * look.dp(BUBBLE_PADDING) else width - 2 * inset(kind)).coerceAtLeast(1)
        val paint = look.paintFor(kind)
        var pieces = if (kind == Spans.VIEW_HIDDEN) NO_PIECES else {
            if (spans != null) pushEnds(styled, marks, paint, available)
            val before = if (grows) set.built[index]?.takeIf { it.kind == kind && it.marks != null } else null
            val kept = before?.let { Kept(it.pieces, Growth.sameUntil(it.text.toString(), it.marks.orEmpty(), text, marks)) }
            lay(styled, if (spans == null || user) null else spans, paint, available, if (kind == Spans.VIEW_NOTICE) noticeSpacing else bodySpacing, grows, kept)
        }
        var widest = 0f
        if (user) {
            // Without a line's trailing newline, which getLineWidth counts as wide as a space: the bubble stood wider than
            // its words by it, and the selectable stand-in, given that width, broke its lines elsewhere.
            var fromRight = false
            for (piece in pieces) for (line in 0 until piece.layout.lineCount) {
                widest = maxOf(widest, piece.layout.getLineMax(line))
                fromRight = fromRight || piece.layout.getParagraphDirection(line) == Layout.DIR_RIGHT_TO_LEFT
            }
            // Words read from the right end at their layout's right edge, which is the bubble's only once the two are as
            // wide. (2026-12-25) Laid out for the widest bubble, a short message in Arabic or Hebrew stood outside its
            // own, its first letters off the screen. No line is wider than this, so each breaks where it did.
            val narrow = ceil(widest).toInt().coerceAtLeast(1)
            if (fromRight && narrow < available) pieces = lay(styled, null, paint, narrow, bodySpacing, grows = false, kept = null)
        }
        val card = if (kind == Spans.VIEW_CARD) source.card(index)?.let(Wire::decodeCard) else null
        val page = if (kind == Spans.VIEW_PAGE) source.pageId(index) else card?.pageId
        val height = pieces.lastOrNull()?.next ?: 0
        val presses = if (spans == null) NO_PRESSES else pressesOf(spans, text.length)
        // The first row's date is news only when it is not today's; between two rows it always is.
        val opens = spans?.let { spanOf(it, Spans.DAY) }?.let { spans[it + 3] }?.takeIf { index > 0 || it != look.today() }
        val said = spans?.let { spanOf(it, Spans.SAID) }?.let { spans[it].coerceIn(0, text.length) until spans[it + 1].coerceIn(0, text.length) }
        val row = Built(if (spans == null) -1 else version, kind, styled, pieces, height, ceil(widest).toInt(), card, page, presses, opens?.let(look::dayName), said, if (grows) marks else null)
        if (spans != null && index in 0 until set.size && (set.built[index]?.version ?: -1) <= version) {
            set.built.set(index, row)
        }
        return row
    }

    /**
     * The row's pieces: the text wrapped at [available], except the lines a code block, an output or a table covers,
     * each run of which is laid out at its widest line instead. Without such spans (or for a prompt, [spans] null) the
     * row is one piece, as before. One that [grows] is also cut between its paragraphs, and takes the pieces its next
     * version leaves as they were from [kept].
     */
    private fun lay(text: Spannable, spans: IntArray?, paint: TextPaint, available: Int, spacing: Float, grows: Boolean, kept: Kept?): Array<Piece> {
        val wide = if (spans == null) null else wideRuns(text, spans)
        if (wide == null && !grows) return arrayOf(Piece(layout(text, 0, text.length, paint, available, spacing), 0, 0, text.length, wide = false, code = false))
        val runs = wide ?: NO_PRESSES
        val pieces = ArrayList<Piece>(runs.size / 2 + 1)
        var at = 0
        var top = 0
        fun add(start: Int, end: Int, isWide: Boolean, code: Boolean = false, wash: Int = 0, cut: Boolean = false) {
            val pad = if (code) look.dp(CODE_PAD) else 0
            kept?.piece(pieces.size, start, end, isWide, code, wash, cut, top + pad)?.let {
                it.settled = true
                top = it.next
                pieces.add(it)
                return
            }
            val inset = if (code) look.dp(CODE_INSET) else 0
            val indent = if (isWide) indentAt(text, start) else 0
            val width = if (!isWide) available else maxOf(available - inset, ceil(Layout.getDesiredWidth(text, start, end, paint)).toInt() + indent + look.dp(WIDE_END))
            val piece = Piece(layout(text, start, end, paint, width, spacing, isWide), top + pad, start, end, isWide, code, indent, pad, inset, wash, cut)
            top = piece.next
            pieces.add(piece)
        }
        fun prose(from: Int, until: Int) {
            var start = from
            while (grows) {
                val end = Growth.cutAfter(text, start, until)
                if (end == until) break
                add(start, end, isWide = false, cut = true)
                start = end
            }
            add(start, until, isWide = false)
        }
        var run = 0
        while (run < runs.size) {
            val start = runs[run]
            val end = runs[run + 1]
            // The newline before a run and the one after it end the lines around it: no piece draws them.
            if (start > at) prose(at, start - 1)
            add(start, end, isWide = true, code = runs[run + 2] == 1, wash = runs[run + 3])
            at = end + 1
            run += 4
        }
        if (at < text.length || pieces.isEmpty()) prose(at, text.length)
        return pieces.toTypedArray()
    }

    /** The pieces of a row's version before, of which those over text that reads the [same] up to there still stand. */
    private class Kept(private val pieces: Array<Piece>, private val same: Int) {
        fun piece(at: Int, start: Int, end: Int, wide: Boolean, code: Boolean, wash: Int, cut: Boolean, top: Int): Piece? =
            pieces.getOrNull(at)?.takeIf {
                it.start == start && it.end == end && it.wide == wide && it.code == code && it.wash == wash && it.cut == cut && it.top == top &&
                    // A piece not cut after its newline ends before one, which has to be there still.
                    (if (cut) end <= same else end < same)
            }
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
    private fun indentAt(text: Spannable, at: Int): Int =
        if (at >= text.length) 0 else text.getSpans(at, at + 1, LeadingMarginSpan::class.java).sumOf { it.getLeadingMargin(true) }

    /**
     * A tool's "3 matches", a receipt's "3 events": what follows the tab before an end span goes to the line's far edge,
     * by a tab stop set where the rest of that line ends flush right. A line too full for it keeps the tab's own width.
     */
    private fun pushEnds(text: Spannable, marks: List<Mark>, paint: TextPaint, available: Int) {
        for (mark in marks) {
            if (mark.style != Style.END) continue
            val start = lineStart(text, mark.start)
            val end = lineEnd(text, mark.start)
            val tail = Layout.getDesiredWidth(text, mark.start, end, paint)
            val stop = (available - indentAt(text, start) - ceil(tail).toInt() - 1)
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
        private const val CODE_INSET = 12f
        /** A wide run's ints: start, end, code, wash. */
        private const val RUN = 4
        private val NO_PIECES = emptyArray<Piece>()
        private val NO_PRESSES = IntArray(0)
    }

    private fun inset(kind: Int): Int =
        when (kind) {
            Spans.VIEW_CARD, Spans.VIEW_PAGE -> look.dp(CARD_PADDING)
            Spans.VIEW_BOX -> look.dp(BOX_PADDING)
            else -> 0
        }
}
