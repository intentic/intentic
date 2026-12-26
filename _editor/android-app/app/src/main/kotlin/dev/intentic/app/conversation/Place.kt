package dev.intentic.app.conversation

import android.os.Bundle

/**
 * Where in a conversation its reader is: the line at the top of the screen. Kept while Android has the app closed, or makes
 * its screen anew, and gone back to once the rows are there again. (2026-12-26) A conversation left half read came back at
 * its end.
 */
data class Place(
    /** The row the line is in, by where it stands in the whole conversation (Event.Rows' `first`, and the row's index after it). */
    val row: Int,
    /** The character of the row's words the line starts at; -1 where the row is not words, and its own top is meant. */
    val at: Int,
    /** How far under the list's top that line is, as if the row's words started at the row's top. */
    val down: Int,
) {
    /**
     * Where the row is among [count] rows of which the first is the conversation's [first]; [OLDER] while it is in a page
     * above them, and [GONE] when it is in none.
     */
    fun among(first: Int, count: Int, more: Boolean): Int =
        when {
            row < first -> if (more) OLDER else GONE
            row - first < count -> row - first
            else -> GONE
        }

    fun save(state: Bundle) = state.putIntArray(KEY, intArrayOf(row, at, down))

    companion object {
        const val OLDER = -1
        const val GONE = -2
        private const val KEY = "place"

        fun of(state: Bundle?): Place? = state?.getIntArray(KEY)?.takeIf { it.size == 3 }?.let { (row, at, down) -> Place(row, at, down) }
    }
}
