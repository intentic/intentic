package dev.intentic.app.conversation

/**
 * The two presses the composer's row ends in, pure so their places are tested without a screen. The corner is always the
 * reader's words, dictated or sent, and Stop always has the place before it, so neither moves under a thumb that has
 * learned it: Send never gives the corner up to another press, and a turn can be stopped with a draft in the box.
 */
data class RowEnd(val beside: Press?, val corner: Press) {
    enum class Press { DICTATE, SEND, STOP }

    companion object {
        /** [staged]: the box holds words or files; [running]: a turn is under way. */
        fun of(staged: Boolean, running: Boolean): RowEnd =
            RowEnd(
                beside = if (running) Press.STOP else Press.DICTATE.takeIf { staged },
                corner = if (staged) Press.SEND else Press.DICTATE,
            )
    }
}
