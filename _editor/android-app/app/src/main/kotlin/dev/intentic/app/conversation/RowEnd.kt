package dev.intentic.app.conversation

/**
 * The presses the composer's row ends in, pure so their places are tested without a screen. The corner is always the
 * reader's words, dictated or sent, and Stop always has the place before it, so neither moves under a thumb that has
 * learned it: Send never gives the corner up to another press, and a turn can be stopped with words in the box. Words
 * that need not go yet have a press of their own before both, for as long as there are any.
 */
data class RowEnd(val drafts: Boolean, val stops: Boolean, val corner: Press) {
    enum class Press { DICTATE, SEND }

    companion object {
        /** [staged]: the box holds words or files; [running]: a turn is under way; [keeps]: what it holds can be kept as a draft. */
        fun of(staged: Boolean, running: Boolean, keeps: Boolean = true): RowEnd =
            RowEnd(drafts = staged && keeps, stops = running, corner = if (staged) Press.SEND else Press.DICTATE)
    }
}

/**
 * The presses of one place, whose action changes under the finger: the second tap of a quick double tap is the first
 * press said twice, never the action that took its place. (2026-12-25) Send empties the box, which puts dictation in its
 * corner, so a double tap on Send sent the message and opened Android's speech screen; one on Stop the same.
 */
internal class PlacePresses(private val within: Long) {
    private var last: Any? = null
    private var at = 0L

    /** Whether a press of [action] at [now] (uptime, ms) is one of its own. */
    fun takes(action: Any?, now: Long): Boolean {
        if (last != null && action != last && now - at < within) return false
        last = action
        at = now
        return true
    }
}
