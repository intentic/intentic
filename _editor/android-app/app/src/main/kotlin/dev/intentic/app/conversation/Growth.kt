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
