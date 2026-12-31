package dev.intentic.app.conversation

import dev.intentic.app.core.Spans

/** What a row still being written keeps from one version to the next: offsets only, so it is tested without a phone. */
object Growth {
    /** A piece holds at least this many characters: short enough to lay out in a frame, long enough to be few. */
    const val PIECE = 160

    /**
     * How far two versions of a row read the same, by their texts and their span quads (Core.row's answers): up to the
     * first character that differs, or that a span covers in one of them alone. A span that goes on further than it did,
     * as the block of code being written does, leaves what it covered before as it was.
     */
    fun sameUntil(old: String, oldSpans: IntArray, new: String, newSpans: IntArray): Int {
        val shorter = minOf(old.length, new.length)
        var same = 0
        while (same < shorter && old[same] == new[same]) same++
        var at = next(oldSpans, FIRST)
        var to = next(newSpans, FIRST)
        while (at < oldSpans.size && to < newSpans.size && alike(oldSpans, at, newSpans, to) && oldSpans[at + 1] == newSpans[to + 1]) {
            at = next(oldSpans, at + QUAD)
            to = next(newSpans, to + QUAD)
        }
        same = minOf(same, alone(oldSpans, at, newSpans, to, same))
        return minOf(same, alone(newSpans, to, oldSpans, at, same))
    }

    // How far [spans] from [from] on change nothing that [others] from [with] on do not, [same] at most. What starts past
    // there is passed over unread, which leaves the few that differ.
    private fun alone(spans: IntArray, from: Int, others: IntArray, with: Int, same: Int): Int {
        var until = same
        var at = from
        while (at < spans.size) {
            if (spans[at] < until) {
                var twin = with
                while (twin < others.size && !alike(spans, at, others, twin)) twin = next(others, twin + QUAD)
                val end = if (twin < others.size) others[twin + 1] else spans[at]
                if (end != spans[at + 1]) until = minOf(until, spans[at + 1], end)
            }
            at = next(spans, at + QUAD)
        }
        return until
    }

    private fun alike(some: IntArray, at: Int, others: IntArray, to: Int): Boolean =
        some[at] == others[to] && some[at + 2] == others[to + 2] && some[at + 3] == others[to + 3]

    // The first quad at [from] or after that changes how the row looks; the array's size when there is none.
    private fun next(spans: IntArray, from: Int): Int {
        var at = from
        while (at + QUAD <= spans.size) {
            when (spans[at + 2]) {
                Spans.PRESS, Spans.DAY, Spans.SAID, Spans.TOPIC, Spans.PAST -> at += QUAD
                else -> return at
            }
        }
        return spans.size
    }

    /** Where a row's quads start among Core.row's ints, after its view kind, and how many ints each is. */
    private const val FIRST = 1
    private const val QUAD = 4

    /**
     * Where the words at [at] of a row's text went in its next version: the nearest place that reads on as they did.
     * Null where none does, or nothing is left to read there. Fewer words are looked for when the longer run is not found:
     * what an answer last said may read otherwise once it is whole.
     */
    fun whereTo(old: String, at: Int, new: String): Int? {
        for (length in RUNS) {
            val words = old.substring(at, minOf(at + length, old.length))
            if (words.isBlank()) return null
            val ahead = new.indexOf(words, at)
            val behind = new.lastIndexOf(words, at)
            if (ahead < 0 && behind < 0) continue
            return if (behind < 0 || ahead >= 0 && ahead - at <= at - behind) ahead else behind
        }
        return null
    }

    private val RUNS = intArrayOf(400, 80, 24)

    /**
     * Where a row of [length] characters is cut into pieces: `[start, end, run, open]` for each, top to bottom. [runs] are
     * the whole lines that are laid out unwrapped (`RowCache.wideRuns`), each a piece, or more for a code block of a row
     * that [grows]; `run` is the piece's own among them, -1 for the prose between. `open` is 1 for a piece cut after a
     * newline, whose empty last line is not its own.
     */
    fun cuts(text: CharSequence, runs: IntArray, grows: Boolean): IntArray {
        var cuts = IntArray(32)
        var count = 0
        fun add(start: Int, end: Int, run: Int, open: Boolean) {
            if (count + QUAD > cuts.size) cuts = cuts.copyOf(cuts.size * 2)
            cuts[count] = start
            cuts[count + 1] = end
            cuts[count + 2] = run
            cuts[count + 3] = if (open) 1 else 0
            count += QUAD
        }
        fun cut(from: Int, until: Int, run: Int, small: Boolean, open: Boolean = false) {
            var start = from
            while (small) {
                val end = cutAfter(text, start, until)
                if (end == until) break
                add(start, end, run, open = true)
                start = end
            }
            add(start, until, run, open)
        }
        var at = 0
        for (run in 0 until runs.size / QUAD) {
            val start = runs[run * QUAD]
            val end = runs[run * QUAD + 1]
            // The newline before a run and the one after it end the lines around it: no piece draws them. Nor an empty line
            // before it, which is the run's own room ([apart]).
            val apart = apart(text, start)
            if (start > (if (apart) at + 1 else at)) cut(at, start - 1, -1, grows, apart)
            cut(start, end, run, grows && runs[run * QUAD + 2] == 1)
            at = end + 1
        }
        if (at < text.length || count == 0) cut(at, text.length, -1, grows)
        return cuts.copyOf(count)
    }

    /** Whether an empty line parts the run that starts at [start] from the words over it. */
    fun apart(text: CharSequence, start: Int): Boolean = start > 1 && text[start - 1] == '\n' && text[start - 2] == '\n'

    /**
     * Where the lines `[start, end)` are cut first: after the first newline at least [PIECE] characters on, or [end].
     * Never at its end otherwise, so a cut made once stands however much is written after it.
     */
    fun cutAfter(text: CharSequence, start: Int, end: Int): Int {
        var at = start + PIECE
        while (at < end) {
            if (text[at - 1] == '\n') return at
            at++
        }
        return end
    }
}
