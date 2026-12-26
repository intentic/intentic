package dev.intentic.app.conversation

/** What a row still being written keeps from one version to the next: offsets only, so it is tested without a phone. */
object Growth {
    /** A piece holds at least this many characters: short enough to lay out in a frame, long enough to be few. */
    const val PIECE = 160

    /**
     * How far two versions of a row read the same: every character before it, and every mark that touches one of them.
     * The marks are compared in the order they came in; from the first that differs on, each may have moved.
     */
    fun sameUntil(old: String, oldMarks: List<Mark>, new: String, newMarks: List<Mark>): Int {
        val shorter = minOf(old.length, new.length)
        var same = 0
        while (same < shorter && old[same] == new[same]) same++
        var at = 0
        while (at < oldMarks.size && at < newMarks.size && oldMarks[at] == newMarks[at]) at++
        for (index in at until oldMarks.size) same = minOf(same, oldMarks[index].start)
        for (index in at until newMarks.size) same = minOf(same, newMarks[index].start)
        return same
    }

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
     * Where the prose `[start, end)` is cut first: after the first newline at least [PIECE] characters on, or [end].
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
