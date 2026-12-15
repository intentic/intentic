package dev.intentic.app.conversation

/**
 * Whether the conversation's list follows its bottom. Only the reader stops it: a scroll their finger started (a drag,
 * and the fling it let go into) moving toward older rows. Anything else that moves the list leaves it following: the
 * keyboard opening or closing, a rotation, a row growing as a turn streams, the dock or the deck changing height. Any
 * scroll that reaches the bottom, the reader's or the "↓ new" pill's, starts it again.
 */
class Follow {
    /** The list is at its bottom, and stays there as rows come. */
    var following = true
        private set

    // The scroll under way is the reader's: from the drag that started it until the list comes to rest.
    private var reader = false

    /** The reader's finger started moving the list. */
    fun dragged() {
        reader = true
    }

    /** The list came to rest. */
    fun settled() {
        reader = false
    }

    /** The list moved by [dy] (toward newer rows when positive; 0 for a layout), [bottom] when nothing is below. Whether [following] changed. */
    fun scrolled(dy: Int, bottom: Boolean): Boolean {
        val next = when {
            bottom -> true
            reader && dy < 0 -> false
            else -> following
        }
        if (next == following) return false
        following = next
        return true
    }

    /**
     * The reader went somewhere in the conversation themselves (opened a row, went to a prompt or a card's row): not
     * following until a scroll reaches the bottom again. Whether it was following.
     */
    fun leave(): Boolean {
        if (!following) return false
        following = false
        return true
    }

    /** Following again whatever was scrolled: the conversation was drawn anew. */
    fun reset() {
        following = true
    }

    /** Following, yet something other than the reader left the list short of its bottom: it is to be put back there. */
    fun strayed(bottom: Boolean): Boolean = following && !bottom && !reader
}
