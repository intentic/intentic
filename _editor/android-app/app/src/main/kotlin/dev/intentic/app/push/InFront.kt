package dev.intentic.app.push

import android.content.Context
import dev.intentic.app.state.AppState

/**
 * The conversation on screen right now, if one is. News of a conversation (a turn that finished, what the assistant said,
 * a mention) is not shown over the conversation itself ([holds]), and opening it takes away what was shown for it: it is
 * all there. What waits on the person stays until it is answered ([Settle]).
 */
object InFront {
    @Volatile private var agent: String? = null

    /** [agent]'s conversation is on screen, in the open sandbox. */
    fun opened(context: Context, agent: String) {
        this.agent = agent
        val sandbox = AppState.snapshot.open ?: return
        val shade = Shade(context.applicationContext)
        // Off the main thread: it reads the system's list, and the conversation is just opening.
        Thread({ shade.read(agent, sandbox) }, "notices-read").start()
    }

    /** It left the screen: covered, closed, or the app put away. */
    fun left(agent: String) {
        if (this.agent == agent) this.agent = null
    }

    fun holds(notice: Notice): Boolean = !notice.waiting && notice.agent != null && notice.agent == agent && notice.sandbox == AppState.snapshot.open
}
