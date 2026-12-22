package dev.intentic.app.push

import android.content.Context
import dev.intentic.app.state.AppState

/**
 * The conversation on screen right now, if one is. What an assistant says is not shown over the conversation it was
 * just said in ([holds]), and opening that one takes away what was shown for it. Only the assistant's: a notification
 * about any other agent says something its conversation does not (its work is ready, it waits on somebody).
 */
object InFront {
    @Volatile private var agent: String? = null

    /** [agent]'s conversation is on screen, in the open sandbox. */
    fun opened(context: Context, agent: String) {
        this.agent = agent
        if (!agent.startsWith(Notice.HOME)) return
        val sandbox = AppState.snapshot.open ?: return
        Shade(context.applicationContext).cancel(Notice.assistantKey(agent, sandbox), sandbox)
    }

    /** It left the screen: covered, closed, or the app put away. */
    fun left(agent: String) {
        if (this.agent == agent) this.agent = null
    }

    fun holds(notice: Notice): Boolean = notice.assistant && notice.agent == agent && notice.sandbox == AppState.snapshot.open
}
